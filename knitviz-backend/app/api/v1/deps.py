"""Shared FastAPI dependencies and rate-limit helpers for API v1."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Awaitable, Callable, TypeVar

from fastapi import HTTPException, Request

from app.config import Settings
from app.jobs.base import JobRunner
from app.security.rate_limit import RateLimiter, client_ip_from_request
from app.services.llm.client import LlmClient
from app.sessions.base import SessionStore

_T = TypeVar("_T")


class ClientDisconnectedError(Exception):
    """Raised when the HTTP client aborts/disconnects while an upstream call is running."""


async def run_until_disconnected(request: Request, coro: Awaitable[_T], *, poll_interval: float = 0.1) -> _T:
    """Run `coro`, cancelling it promptly if the client closes the connection (e.g. Stop / reload)."""
    work_task: asyncio.Task[_T] = asyncio.create_task(coro)

    async def _watch_disconnect() -> None:
        while not await request.is_disconnected():
            await asyncio.sleep(poll_interval)

    watch_task = asyncio.create_task(_watch_disconnect())
    try:
        done, pending = await asyncio.wait({work_task, watch_task}, return_when=asyncio.FIRST_COMPLETED)
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        if work_task in done:
            return work_task.result()
        raise ClientDisconnectedError()
    except asyncio.CancelledError:
        work_task.cancel()
        watch_task.cancel()
        await asyncio.gather(work_task, watch_task, return_exceptions=True)
        raise


@dataclass
class AppContainer:
    settings_getter: Callable[[], Settings]
    sessions: SessionStore
    rate_limiter: RateLimiter
    jobs: JobRunner
    llm: LlmClient

    @property
    def settings(self) -> Settings:
        return self.settings_getter()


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
