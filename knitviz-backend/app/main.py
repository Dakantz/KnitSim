"""FastAPI application factory for the KnitSim backend API."""

from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Callable, Iterable, Optional

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app.api.v1 import guide, health, jobs, sessions
from app.api.v1.deps import AppContainer
from app.config import Settings, SettingsReloader
from app.jobs.base import JobRunner
from app.jobs.memory import InMemoryJobRunner
from app.security.guardrails import redact_sensitive
from app.security.middleware import SecurityMiddleware
from app.security.rate_limit import InMemoryRateLimiter, RateLimiter
from app.services.llm.client import LlmClient
from app.sessions.base import SessionStore
from app.sessions.memory import InMemorySessionStore

log = logging.getLogger("knitsim.api")


def create_app(
    settings: Optional[Settings] = None,
    *,
    env_paths: Optional[Iterable[Path]] = None,
    http_client: Optional[httpx.AsyncClient] = None,
    session_store: Optional[SessionStore] = None,
    rate_limiter: Optional[RateLimiter] = None,
    job_runner: Optional[JobRunner] = None,
) -> FastAPI:
    reloader: Optional[SettingsReloader] = SettingsReloader(env_paths=env_paths) if settings is None else None
    settings_getter: Callable[[], Settings] = reloader.get if reloader is not None else (lambda: settings)  # type: ignore[return-value]
    initial_cfg = settings_getter()
    owns_http_client = http_client is None
    shared_http = (
        http_client
        if http_client is not None
        else httpx.AsyncClient(
            timeout=httpx.Timeout(initial_cfg.upstream_timeout_s, connect=initial_cfg.connect_timeout_s),
            follow_redirects=False,
        )
    )
    store = session_store or InMemorySessionStore(
        ttl_seconds=initial_cfg.session_ttl_seconds,
        max_sessions=initial_cfg.max_sessions,
    )
    limiter = rate_limiter or InMemoryRateLimiter()
    runner = job_runner or InMemoryJobRunner()
    llm_client = LlmClient(shared_http, settings_getter)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        cfg = settings_getter()
        log.info(
            "KnitSim backend ready on http://%s:%s (endpoints=%d, models=%s)",
            cfg.host,
            cfg.port,
            len(cfg.endpoints),
            cfg.model_summary(),
        )
        watch_task: Optional[asyncio.Task[None]] = None
        if reloader is not None:
            async def _watch_env() -> None:
                while True:
                    await asyncio.sleep(1.0)
                    reloader.check_and_reload()

            watch_task = asyncio.create_task(_watch_env())
        try:
            yield
        finally:
            if watch_task is not None:
                watch_task.cancel()
                await asyncio.gather(watch_task, return_exceptions=True)
            await runner.shutdown()
            if owns_http_client:
                await shared_http.aclose()

    fastapi_app = FastAPI(
        title="KnitSim Backend API",
        version="1.0.0",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    fastapi_app.state.container = AppContainer(
        settings_getter=settings_getter,
        sessions=store,
        rate_limiter=limiter,
        jobs=runner,
        llm=llm_client,
    )

    @fastapi_app.exception_handler(HTTPException)
    async def http_exc_handler(_request: Request, exc: HTTPException) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={"error": str(exc.detail)},
            headers=exc.headers,
        )

    @fastapi_app.exception_handler(RequestValidationError)
    async def validation_exc_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
        # Summarize cleanly without leaking internal schema internals or raw input blobs.
        first = exc.errors()[0] if exc.errors() else {}
        loc = ".".join(str(p) for p in first.get("loc", ()))
        msg = str(first.get("msg") or "Invalid request payload")
        detail = f"{loc}: {msg}" if loc else msg
        return JSONResponse(status_code=422, content={"error": detail})

    @fastapi_app.exception_handler(Exception)
    async def unhandled_exc_handler(_request: Request, exc: Exception) -> JSONResponse:
        secrets = [ep.api_key for ep in settings_getter().endpoints if ep.api_key]
        log.error("Unhandled backend error: %s: %s", type(exc).__name__, redact_sensitive(str(exc), secrets))
        return JSONResponse(status_code=500, content={"error": "Internal server error"})

    fastapi_app.include_router(health.router, prefix="/api/v1")
    fastapi_app.include_router(sessions.router, prefix="/api/v1")
    fastapi_app.include_router(guide.router, prefix="/api/v1")
    fastapi_app.include_router(jobs.router, prefix="/api/v1")

    fastapi_app.add_middleware(SecurityMiddleware, settings_getter=settings_getter)
    return fastapi_app


def get_app() -> FastAPI:
    return create_app()
