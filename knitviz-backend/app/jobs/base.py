"""Async background job runner protocol for future heavy compute/simulations (Redis/worker-swappable)."""

from __future__ import annotations

import secrets
import time
from typing import Any, Awaitable, Callable, Literal, Optional, Protocol

from pydantic import BaseModel, Field

JobStatus = Literal["queued", "running", "succeeded", "failed", "cancelled"]


class JobRecord(BaseModel):
    id: str = Field(default_factory=lambda: secrets.token_hex(16))
    kind: str
    status: JobStatus = "queued"
    progress: float = Field(default=0.0, ge=0.0, le=1.0)
    result: Optional[dict[str, Any]] = None
    error: Optional[str] = None
    created_at: float = Field(default_factory=time.time)
    updated_at: float = Field(default_factory=time.time)


JobHandler = Callable[[], Awaitable[dict[str, Any]]]


class JobRunner(Protocol):
    """Protocol designed for seamless swap to ARQ / Celery + Redis worker queues."""

    async def submit(self, kind: str, handler: JobHandler) -> JobRecord: ...

    async def get(self, job_id: str) -> Optional[JobRecord]: ...

    async def cancel(self, job_id: str) -> bool: ...

    async def shutdown(self) -> None: ...
