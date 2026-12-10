"""Health and secret-free feature-capability router."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app.api.v1.deps import AppContainer, get_container

router = APIRouter(tags=["health"])


@router.get("/health")
async def health(container: AppContainer = Depends(get_container)) -> dict[str, object]:
    """Return liveness and enabled feature flags (never exposes model names, URLs, or secrets)."""
    return {
        "ok": True,
        "features": container.settings.features_available(),
    }
