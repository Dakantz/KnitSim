"""Stateful tool-calling agent service (routes pattern extraction via the dedicated extractor)."""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from pydantic import ValidationError

from app.domain.knitting.draft import looks_like_pattern
from app.domain.knitting.schema import check_pattern_math
from app.domain.knitting.tools import TOOL_SCHEMAS, execute_tool
from app.security.guardrails import MAX_MESSAGE_CHARS, build_workspace_block
from app.services.llm.client import LlmClient, LlmNotConfiguredError, UpstreamLlmError
from app.services.llm.extractor import extract_pattern
from app.services.llm.prompts import AGENT_SYSTEM_PROMPT
from app.sessions.base import SessionRecord

log = logging.getLogger("knitsim.llm.agent")

MAX_HISTORY_MESSAGES = 40
MAX_HISTORY_CHARS = 24_000
MAX_TOOL_RESULT_CHARS = 4_000
MAX_AGENT_STEPS = 6
MAX_TOOL_CALLS_PER_TURN = 8
MAX_EXTRACTS_PER_TURN = 1


def _reject_nan(token: str) -> Any:
    raise ValueError(f"Non-standard JSON constant {token!r}")


def _message_chars(msg: dict[str, Any]) -> int:
    total = len(str(msg.get("content") or ""))
    if "tool_calls" in msg:
        total += len(json.dumps(msg["tool_calls"], allow_nan=False))
    return total


def _serialize_tool_result(result: dict[str, Any]) -> str:
    encoded = json.dumps(result, allow_nan=False)
    if len(encoded) <= MAX_TOOL_RESULT_CHARS:
        return encoded
    summary: dict[str, Any] = {"truncated": True}
    for key in ("ok", "error", "sections", "math_ok", "cast_on", "mode", "painted", "skipped"):
        if key in result:
            summary[key] = result[key]
    summary["preview"] = encoded[: MAX_TOOL_RESULT_CHARS - 256]
    return json.dumps(summary, allow_nan=False)


def trim_history(messages: list[dict[str, Any]], protect_last: int = 0) -> None:
    """Keep system message + newest history within both message-count and character budgets.

    Never splits a tool_calls/tool-result pair so upstream chat APIs always receive valid turn order.
    """
    if len(messages) <= 1:
        return
    system = messages[0]
    tail = messages[1:]
    protected = min(max(0, protect_last), len(tail))

    if len(tail) > max(MAX_HISTORY_MESSAGES, protected):
        tail = tail[-max(MAX_HISTORY_MESSAGES, protected) :]
        while len(tail) > protected and tail[0].get("role") != "user":
            tail.pop(0)

    total_chars = sum(_message_chars(m) for m in tail)
    while total_chars > MAX_HISTORY_CHARS and len(tail) > protected:
        removed = tail.pop(0)
        total_chars -= _message_chars(removed)
        # Drop the remainder of the evicted turn (assistant/tool messages) so history always starts on a user turn.
        while len(tail) > protected and tail[0].get("role") != "user":
            total_chars -= _message_chars(tail.pop(0))

    messages[:] = [system] + tail


def _extract_result(extracted: dict[str, Any]) -> dict[str, Any]:
    pat = extracted["pattern"]
    issues = extracted["issues"]
    return {
        "ok": True,
        "cast_on": pat.cast_on,
        "mode": pat.mode,
        "sections": len(pat.sections),
        "math_ok": len(issues) == 0,
        "math_issues": issues[:6],
        "repair_note": extracted["note"],
        "notes": extracted["notes"][:8],
    }


def _extract_reply(result: dict[str, Any]) -> str:
    skipped = [n.split(": ", 1)[1] for n in result["notes"] if n.startswith("Skipped")]
    reply = f"Loaded the pattern: {result['cast_on']} stitches, {result['mode'].lower()}, {result['sections']} sections."
    if skipped:
        reply += " Not supported yet, so left out: " + "; ".join(skipped) + "."
    if not result["math_ok"]:
        reply += f" {len(result['math_issues'])} stitch-count issue(s) remain."
    return reply


def _upstream_view(session: SessionRecord, user_msg: dict[str, Any]) -> list[dict[str, Any]]:
    block = build_workspace_block(session.context_text)
    if not block:
        return session.messages
    view = list(session.messages)
    idx = next(i for i in range(len(view) - 1, -1, -1) if view[i] is user_msg)
    view[idx] = {"role": "user", "content": block + str(user_msg["content"])}
    return view


async def _run_extract_tool(
    client: LlmClient,
    session: SessionRecord,
    text: str,
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    cleaned = text.strip()
    if not cleaned:
        return {"error": "extract_pattern requires non-empty 'text'"}, None
    if len(cleaned) > MAX_MESSAGE_CHARS:
        return {"error": f"Pattern text exceeds {MAX_MESSAGE_CHARS} characters"}, None
    try:
        extracted = await extract_pattern(client, cleaned)
    except LlmNotConfiguredError:
        return {"error": "Pattern extraction is not configured on this server"}, None
    except (ValueError, ValidationError) as exc:
        log.warning("Pattern extraction rejected: %s", exc)
        return {"error": "Could not extract a valid knitting pattern from that text."}, None
    except UpstreamLlmError:
        return {"error": "Pattern extraction is temporarily unavailable."}, None

    session.pattern = extracted["pattern"]
    result = _extract_result(extracted)
    ui_action = {"type": "set_pattern", "pattern": session.pattern.model_dump(exclude_none=True)}
    return result, ui_action


async def run_agent_turn(client: LlmClient, session: SessionRecord, user_message: str) -> dict[str, Any]:
    timeout_s = max(15.0, client.settings.upstream_timeout_s)
    try:
        async with asyncio.timeout(timeout_s):
            return await _run_agent_turn_inner(client, session, user_message)
    except TimeoutError as exc:
        raise UpstreamLlmError("AI request timed out") from exc


async def _run_agent_turn_inner(client: LlmClient, session: SessionRecord, user_message: str) -> dict[str, Any]:
    if not session.messages:
        session.messages.append({"role": "system", "content": AGENT_SYSTEM_PROMPT})

    user_msg = {"role": "user", "content": user_message}
    session.messages.append(user_msg)
    # Trim stale older turns BEFORE calling upstream so heavy multi-turn chats never overflow model context.
    trim_history(session.messages, protect_last=1)
    turn_start = len(session.messages) - 1

    steps: list[dict[str, Any]] = []
    ui_actions: list[dict[str, Any]] = []
    reply = ""
    total_tool_calls = 0
    extract_calls = 0

    # Direct shortcut for pasted written patterns when the extractor is configured:
    # avoids burning an agent round-trip and guarantees strict schema compilation.
    if looks_like_pattern(user_message) and client.settings.features_available().get("extract"):
        result, ui_action = await _run_extract_tool(client, session, user_message)
        if result.get("ok"):
            steps.append({"tool": "extract_pattern", "args": {"text": f"<{len(user_message)} chars>"}, "result": result})
            if ui_action:
                ui_actions.append(ui_action)
            reply = _extract_reply(result)
            session.messages.append({"role": "assistant", "content": reply})
            trim_history(session.messages, protect_last=len(session.messages) - turn_start)
            issues = check_pattern_math(session.pattern) if session.pattern else []
            return {
                "reply": reply,
                "steps": steps,
                "ui_actions": ui_actions,
                "pattern": session.pattern.model_dump(exclude_none=True) if session.pattern else None,
                "uv_paint": dict(session.uv_paint),
                "math_ok": len(issues) == 0,
                "math_issues": issues,
            }

    for _ in range(MAX_AGENT_STEPS):
        choice = await client.complete(
            "agent",
            _upstream_view(session, user_msg),
            temperature=0.0,
            max_tokens=2048,
            tools=TOOL_SCHEMAS,
        )
        msg = choice.get("message")
        if not isinstance(msg, dict):
            raise UpstreamLlmError("Upstream returned no assistant message")

        tool_calls = msg.get("tool_calls") or []
        content = (msg.get("content") or "").strip()

        if not tool_calls:
            reply = content
            session.messages.append({"role": "assistant", "content": reply})
            break

        session.messages.append(
            {
                "role": "assistant",
                "content": msg.get("content") or "",
                "tool_calls": tool_calls,
            }
        )

        for tc in tool_calls:
            fn = tc.get("function") or {}
            name = str(fn.get("name") or "")
            raw_args = fn.get("arguments") or "{}"

            if total_tool_calls >= MAX_TOOL_CALLS_PER_TURN:
                result: dict[str, Any] = {"error": f"Tool call limit ({MAX_TOOL_CALLS_PER_TURN}) exceeded for this turn"}
                ui_action = None
                args: dict[str, Any] = {}
            else:
                total_tool_calls += 1
                try:
                    parsed = json.loads(raw_args, parse_constant=_reject_nan) if isinstance(raw_args, str) else raw_args
                except (json.JSONDecodeError, ValueError) as exc:
                    parsed = None
                    parse_error = f"Malformed JSON tool arguments: {getattr(exc, 'msg', 'invalid syntax')}"
                else:
                    parse_error = "" if isinstance(parsed, dict) else "Tool arguments must be a JSON object"

                if parse_error:
                    args = {}
                    result = {"error": parse_error}
                    ui_action = None
                else:
                    args = parsed
                    if name == "extract_pattern":
                        if extract_calls >= MAX_EXTRACTS_PER_TURN:
                            result = {"error": "Only one pattern extraction is allowed per turn"}
                            ui_action = None
                        else:
                            extract_calls += 1
                            text_arg = str(args.get("text") or "")
                            result, ui_action = await _run_extract_tool(client, session, text_arg)
                        args = {"text": f"<{len(str(args.get('text') or ''))} chars>"}
                    else:
                        try:
                            result, ui_action = execute_tool(session, name, args)
                        except Exception as exc:
                            log.warning("Tool %s failed: %s", name, exc)
                            result = {"error": f"Tool '{name}' could not complete with those arguments."}
                            ui_action = None

            steps.append({"tool": name, "args": args, "result": result})
            if ui_action:
                ui_actions.append(ui_action)
            session.messages.append(
                {
                    "role": "tool",
                    "tool_call_id": tc.get("id") or f"call_{len(steps)}",
                    "name": name,
                    "content": _serialize_tool_result(result),
                }
            )

    if not reply:
        reply = "Updated the pattern." if ui_actions else "Done."

    trim_history(session.messages, protect_last=len(session.messages) - turn_start)
    issues = check_pattern_math(session.pattern) if session.pattern else []
    return {
        "reply": reply,
        "steps": steps,
        "ui_actions": ui_actions,
        "pattern": session.pattern.model_dump(exclude_none=True) if session.pattern else None,
        "uv_paint": dict(session.uv_paint),
        "math_ok": len(issues) == 0,
        "math_issues": issues,
    }
