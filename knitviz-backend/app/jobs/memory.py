"""In-memory asyncio JobRunner with bounded concurrency and TTL eviction."""

from __future__ import annotations

import asyncio
import time
from collections import OrderedDict
from typing import Optional

from app.jobs.base import JobHandler, JobRecord


class InMemoryJobRunner:
    def __init__(self, *, max_concurrent: int = 4, max_jobs: int = 200, ttl_seconds: float = 1800.0) -> None:
        self._sem = asyncio.Semaphore(max(1, max_concurrent))
        self._max_jobs = max_jobs
        self._ttl = ttl_seconds
        self._lock = asyncio.Lock()
        self._jobs: OrderedDict[str, JobRecord] = OrderedDict()
        self._tasks: dict[str, asyncio.Task[None]] = {}

    def _evict_expired(self, now: float) -> None:
        while self._jobs:
            jid, rec = next(iter(self._jobs.items()))
            if rec.status in ("queued", "running"):
                break
            if now - rec.updated_at <= self._ttl:
                break
            self._jobs.popitem(last=False)

    async def submit(self, kind: str, handler: JobHandler) -> JobRecord:
        record = JobRecord(kind=kind)
        async with self._lock:
            self._evict_expired(time.time())
            self._jobs[record.id] = record
            while len(self._jobs) > self._max_jobs:
                victim = next((k for k, v in self._jobs.items() if v.status not in ("queued", "running")), None)
                if victim is None:
                    break
                del self._jobs[victim]
            task = asyncio.create_task(self._run(record.id, handler))
            self._tasks[record.id] = task
        return record

    async def _run(self, job_id: str, handler: JobHandler) -> None:
        try:
            async with self._sem:
                async with self._lock:
                    rec = self._jobs.get(job_id)
                    if rec is None or rec.status == "cancelled":
                        return
                    rec.status = "running"
                    rec.updated_at = time.time()
                result = await handler()
                async with self._lock:
                    rec = self._jobs.get(job_id)
                    if rec is not None and rec.status != "cancelled":
                        rec.status = "succeeded"
                        rec.progress = 1.0
                        rec.result = result
                        rec.updated_at = time.time()
        except asyncio.CancelledError:
            async with self._lock:
                rec = self._jobs.get(job_id)
                if rec is not None:
                    rec.status = "cancelled"
                    rec.updated_at = time.time()
            raise
        except Exception:
            async with self._lock:
                rec = self._jobs.get(job_id)
                if rec is not None:
                    rec.status = "failed"
                    rec.error = "Job execution failed"
                    rec.updated_at = time.time()
        finally:
            async with self._lock:
                self._tasks.pop(job_id, None)

    async def get(self, job_id: str) -> Optional[JobRecord]:
        async with self._lock:
            self._evict_expired(time.time())
            rec = self._jobs.get(job_id)
            return rec.model_copy(deep=True) if rec else None

    async def cancel(self, job_id: str) -> bool:
        async with self._lock:
            rec = self._jobs.get(job_id)
            if rec is None:
                return False
            task = self._tasks.get(job_id)
            if task and not task.done():
                task.cancel()
            rec.status = "cancelled"
            rec.updated_at = time.time()
            return True

    async def shutdown(self) -> None:
        async with self._lock:
            tasks = list(self._tasks.values())
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
