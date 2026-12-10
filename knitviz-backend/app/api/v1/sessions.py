"""Anonymous session lifecycle and stateful AI assistant chat endpoints."""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from app.api.v1.deps import (
    AppContainer,
    ClientDisconnectedError,
    enforce_rate_limit,
    get_container,
    run_until_disconnected,
)
from app.domain.knitting.schema import KnittingPattern
from app.security.guardrails import (
    MAX_CONTEXT_CHARS,
    MAX_MESSAGE_BYTES,
    MAX_MESSAGE_CHARS,
    InputValidationError,
    sanitize_user_text,
)
from app.services.llm.agent import run_agent_turn
from app.services.llm.client import LlmNotConfiguredError, UpstreamLlmError

router = APIRouter(prefix="/sessions", tags=["sessions"])
_SESSION_ID_RE = re.compile(r"^[0-9a-f]{32}$")


class AgentContextModel(BaseModel):
    model_config = ConfigDict(extra="forbid")

    cast_on: int = Field(ge=0, le=5000)
    mode: Literal["FLAT", "ROUND"] = "FLAT"
    total_rows: int = Field(ge=0, le=2000)
    mismatches: list[Annotated[str, Field(max_length=200)]] = Field(default_factory=list, max_length=20)
    rows_summary: list[Annotated[str, Field(max_length=200)]] = Field(default_factory=list, max_length=50)


class CreateSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pattern: Optional[KnittingPattern] = None


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str
    pattern: Optional[KnittingPattern] = None
    context: Optional[AgentContextModel] = None
    context_text: Optional[str] = None


def _validate_session_id(session_id: str) -> str:
    if not _SESSION_ID_RE.match(session_id):
        raise HTTPException(status_code=404, detail="Session not found")
    return session_id


@router.post("")
async def create_session(
    request: Request,
    body: CreateSessionRequest,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    await enforce_rate_limit(
        request,
        bucket="sessions:create",
        limit=container.settings.rate_limit_sessions_per_min,
    )
    record = await container.sessions.create(pattern=body.pattern)
    return {
        "session_id": record.session_id,
        "max_turns": container.settings.max_turns_per_session,
    }


@router.delete("/{session_id}")
async def delete_session(
    session_id: str,
    request: Request,
    container: AppContainer = Depends(get_container),
) -> dict[str, bool]:
    _validate_session_id(session_id)
    await enforce_rate_limit(
        request,
        bucket="sessions:delete",
        limit=container.settings.rate_limit_sessions_per_min,
    )
    try:
        removed = await container.sessions.delete(session_id)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail="Session is busy with an active request") from exc
    if not removed:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"ok": True}


@router.post("/{session_id}/chat")
async def chat_turn(
    session_id: str,
    request: Request,
    body: ChatRequest,
    container: AppContainer = Depends(get_container),
) -> dict[str, Any]:
    _validate_session_id(session_id)
    if not container.settings.features_available().get("agent"):
        raise HTTPException(status_code=503, detail="AI assistant is not configured on this server")

    try:
        message = sanitize_user_text(
            body.message,
            field="message",
            max_chars=MAX_MESSAGE_CHARS,
            max_bytes=MAX_MESSAGE_BYTES,
            required=True,
        )
    except InputValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    ip = await enforce_rate_limit(
        request,
        bucket="chat:ip",
        limit=container.settings.rate_limit_chat_per_min,
    )

    # Verify session exists BEFORE recording per-session rate-limit bucket (prevents bucket pollution).
    record = await container.sessions.get(session_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Session not found")

    await enforce_rate_limit(
        request,
        bucket="chat:session",
        limit=container.settings.rate_limit_chat_per_min,
        subject_key=session_id,
    )

    if record.turn_count >= container.settings.max_turns_per_session:
        raise HTTPException(
            status_code=429,
            detail="This chat session reached its message limit. Start a new chat to continue.",
            headers={"Retry-After": "1"},
        )

    if not await container.rate_limiter.try_acquire_inflight(ip, container.settings.max_concurrent_per_ip):
        raise HTTPException(
            status_code=429,
            detail="Too many concurrent AI requests. Wait for your current request to finish.",
            headers={"Retry-After": "2"},
        )

    acquired_session = False
    try:
        acquired_session = await container.sessions.try_acquire_turn(session_id)
        if not acquired_session:
            raise HTTPException(status_code=409, detail="Session is busy with another request")

        # Re-read under lock to avoid stale turn_count races.
        record = await container.sessions.get(session_id)
        if record is None:
            raise HTTPException(status_code=404, detail="Session not found")
        if record.turn_count >= container.settings.max_turns_per_session:
            raise HTTPException(
                status_code=429,
                detail="This chat session reached its message limit. Start a new chat to continue.",
                headers={"Retry-After": "1"},
            )

        if body.pattern is not None:
            record.pattern = body.pattern
        if body.context is not None:
            record.context = body.context.model_dump()
        if body.context_text is not None:
            record.context_text = body.context_text.replace("\x00", "")[:MAX_CONTEXT_CHARS]

        # Snapshot mutable session state so an abort (Stop/disconnect) or upstream 502
        # never leaves half-completed turns or orphaned tool messages in history.
        prev_messages = list(record.messages)
        prev_pattern = record.pattern
        prev_uv_paint = dict(record.uv_paint)
        prev_view = record.active_view

        try:
            payload = await run_until_disconnected(request, run_agent_turn(container.llm, record, message))
        except ClientDisconnectedError:
            record.messages[:] = prev_messages
            record.pattern = prev_pattern
            record.uv_paint = prev_uv_paint
            record.active_view = prev_view
            raise HTTPException(status_code=499, detail="Client closed request")
        except LlmNotConfiguredError as exc:
            record.messages[:] = prev_messages
            record.pattern = prev_pattern
            record.uv_paint = prev_uv_paint
            record.active_view = prev_view
            raise HTTPException(status_code=503, detail=str(exc)) from exc
        except UpstreamLlmError as exc:
            record.messages[:] = prev_messages
            record.pattern = prev_pattern
            record.uv_paint = prev_uv_paint
            record.active_view = prev_view
            raise HTTPException(status_code=502, detail="AI service temporarily unavailable") from exc

        record.turn_count += 1
        await container.sessions.save(record)
        payload["turns_remaining"] = max(0, container.settings.max_turns_per_session - record.turn_count)
        return payload
    finally:
        if acquired_session:
            await container.sessions.release_turn(session_id)
        await container.rate_limiter.release_inflight(ip)
