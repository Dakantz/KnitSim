"""Async job status router (extensible seam for future heavy backend calculations/simulations)."""

from __future__ import annotations

import re

from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.v1.deps import AppContainer, enforce_rate_limit, get_container
from app.jobs.base import JobRecord

router = APIRouter(prefix="/jobs", tags=["jobs"])
_JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")


@router.get("/{job_id}", response_model=JobRecord)
async def get_job_status(
    job_id: str,
    request: Request,
    container: AppContainer = Depends(get_container),
) -> JobRecord:
    await enforce_rate_limit(
        request,
        bucket="jobs:get",
        limit=max(30, container.settings.rate_limit_sessions_per_min * 2),
    )
    if not _JOB_ID_RE.match(job_id):
        raise HTTPException(status_code=404, detail="Job not found")
    record = await container.jobs.get(job_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return record
