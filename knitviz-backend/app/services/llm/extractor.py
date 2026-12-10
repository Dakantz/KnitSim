"""Structured knitting-pattern extraction service using server-configured extract model(s)."""

from __future__ import annotations

from typing import Any

from pydantic import ValidationError

from app.domain.knitting.draft import DraftPattern, compile_draft, draft_json_schema, infer_mode
from app.domain.knitting.schema import KnittingPattern, check_pattern_math, repair_cast_on
from app.services.llm.client import LlmClient, UpstreamLlmError
from app.services.llm.prompts import EXTRACTION_SYSTEM_PROMPT, GBNF_GRAMMAR


def _short_validation_error(exc: ValidationError) -> str:
    parts = []
    for err in exc.errors()[:5]:
        loc = ".".join(str(p) for p in err.get("loc", ()))
        parts.append(f"{loc}: {err.get('msg')}")
    return "; ".join(parts)


def _parse_draft(content: str, source_text: str) -> tuple[KnittingPattern, list[str]]:
    draft = DraftPattern.model_validate_json(content)
    notes: list[str] = []
    inferred = infer_mode(source_text)
    if inferred and inferred != draft.mode:
        notes.append(f"Mode corrected {draft.mode} -> {inferred} from the pattern text")
        draft = draft.model_copy(update={"mode": inferred})
    pattern, compile_notes = compile_draft(draft)
    return pattern, notes + compile_notes


async def _call_extract(client: LlmClient, messages: list[dict[str, Any]]) -> tuple[str, str | None]:
    choice = await client.complete(
        "extract",
        messages,
        temperature=0.0,
        max_tokens=4096,
        json_schema=draft_json_schema(),
        gbnf_grammar=GBNF_GRAMMAR,
    )
    content = (choice.get("message") or {}).get("content")
    if not isinstance(content, str):
        raise UpstreamLlmError("Upstream returned no message content")
    return content, choice.get("finish_reason")


async def extract_pattern(client: LlmClient, text: str, *, allow_retry: bool = True) -> dict[str, Any]:
    messages = [
        {"role": "system", "content": EXTRACTION_SYSTEM_PROMPT},
        {"role": "user", "content": text},
    ]
    content, finish = await _call_extract(client, messages)
    if finish == "length":
        raise ValueError("Pattern is too long to extract in one pass. Try one section or pattern at a time.")

    can_retry = allow_retry
    try:
        validated, notes = _parse_draft(content, text)
    except (ValidationError, ValueError) as exc:
        if not can_retry:
            raise
        detail = _short_validation_error(exc) if isinstance(exc, ValidationError) else str(exc)
        retry_messages = [
            *messages,
            {"role": "assistant", "content": content},
            {"role": "user", "content": f"That JSON is invalid: {detail}\nReturn the corrected JSON only."},
        ]
        content, finish = await _call_extract(client, retry_messages)
        if finish == "length":
            raise ValueError("Pattern is too long to extract in one pass. Try one section or pattern at a time.")
        validated, notes = _parse_draft(content, text)
        can_retry = False

    issues = check_pattern_math(validated)
    note = None
    retried = False
    if issues and can_retry:
        retry_messages = [
            *messages,
            {"role": "assistant", "content": content},
            {
                "role": "user",
                "content": (
                    "Stitch math check failed:\n"
                    + "\n".join(issues[:6])
                    + "\nPrefer rib/plain/decrease/increase sections (the server computes counts) or fix the explicit rows "
                    "so every row matches the live loops on the needle. Return corrected JSON only."
                ),
            },
        ]
        retry_content, retry_finish = await _call_extract(client, retry_messages)
        if retry_finish != "length":
            try:
                candidate, candidate_notes = _parse_draft(retry_content, text)
                retry_issues = check_pattern_math(candidate)
                if len(retry_issues) <= len(issues):
                    validated, issues, notes = candidate, retry_issues, candidate_notes
                    retried = True
            except (ValidationError, ValueError):
                pass

    if issues:
        validated, note = repair_cast_on(validated)
        issues = check_pattern_math(validated)

    return {
        "pattern": validated,
        "issues": issues,
        "note": note,
        "notes": notes,
        "retried": retried,
    }
