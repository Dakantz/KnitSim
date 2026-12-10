"""Knitting guide polishing endpoint."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict

from app.api.v1.deps import (
    AppContainer,
    ClientDisconnectedError,
    enforce_rate_limit,
    get_container,
    run_until_disconnected,
)
from app.security.guardrails import (
    MAX_GUIDE_BYTES,
    MAX_GUIDE_CHARS,
    MAX_TITLE_CHARS,
    InputValidationError,
    sanitize_user_text,
)
from app.services.llm.client import LlmNotConfiguredError, UpstreamLlmError
from app.services.llm.polisher import polish_guide

router = APIRouter(prefix="/guide", tags=["guide"])


class PolishGuideRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = "Knitting Pattern"
    guide: str
    language: Literal["en", "de"] = "en"


@router.post("/polish")
async def polish_knitting_guide(
    request: Request,
    body: PolishGuideRequest,
    container: AppContainer = Depends(get_container),
) -> dict[str, str]:
    if not container.settings.features_available().get("polish"):
        raise HTTPException(status_code=503, detail="Guide polishing is not configured on this server")

    try:
        title = sanitize_user_text(
            body.title,
            field="title",
            max_chars=MAX_TITLE_CHARS,
            max_bytes=MAX_TITLE_CHARS * 4,
            required=False,
        ) or "Knitting Pattern"
        guide = sanitize_user_text(
            body.guide,
            field="guide",
            max_chars=MAX_GUIDE_CHARS,
            max_bytes=MAX_GUIDE_BYTES,
            required=True,
        )
    except InputValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    ip = await enforce_rate_limit(
        request,
        bucket="guide:polish",
        limit=container.settings.rate_limit_polish_per_min,
    )
    if not await container.rate_limiter.try_acquire_inflight(ip, container.settings.max_concurrent_per_ip):
        raise HTTPException(
            status_code=429,
            detail="Too many concurrent AI requests. Wait for your current request to finish.",
            headers={"Retry-After": "2"},
        )

    try:
        text = await run_until_disconnected(request, polish_guide(container.llm, title, guide, body.language))
        return {"text": text}
    except ClientDisconnectedError:
        raise HTTPException(status_code=499, detail="Client closed request")
    except LlmNotConfiguredError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except UpstreamLlmError as exc:
        raise HTTPException(status_code=502, detail="AI service temporarily unavailable") from exc
    finally:
        await container.rate_limiter.release_inflight(ip)
