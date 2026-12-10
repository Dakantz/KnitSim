"""Shared FastAPI dependencies and rate-limit helpers for API v1."""

from __future__ import annotations

from dataclasses import dataclass

from fastapi import HTTPException, Request

from app.config import Settings
from app.jobs.base import JobRunner
from app.security.rate_limit import RateLimiter, client_ip_from_request
from app.services.llm.client import LlmClient
from app.sessions.base import SessionStore


@dataclass
class AppContainer:
    settings: Settings
    sessions: SessionStore
    rate_limiter: RateLimiter
    jobs: JobRunner
    llm: LlmClient


def get_container(request: Request) -> AppContainer:
    return request.app.state.container


async def enforce_rate_limit(
    request: Request,
    *,
    bucket: str,
    limit: int,
    window_seconds: float = 60.0,
    subject_key: str = "",
) -> str:
    container = get_container(request)
    ip = client_ip_from_request(
        request,
        trust_proxy=container.settings.trust_proxy,
        trusted_hops=container.settings.trusted_proxy_hops,
    )
    key = f"{bucket}:{subject_key}" if subject_key else f"{bucket}:{ip}"
    decision = await container.rate_limiter.check_and_consume(key, limit=limit, window_seconds=window_seconds)
    if not decision.allowed:
        raise HTTPException(
            status_code=429,
            detail="Too many requests. Please wait a moment and try again.",
            headers={"Retry-After": str(decision.retry_after_seconds)},
        )
    return ip
