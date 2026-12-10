"""CLI entry point: `uv run python -m app`."""

from __future__ import annotations

import logging

import uvicorn

from app.config import load_settings
from app.main import create_app


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    settings = load_settings()
    print(
        f"KnitSim backend listening on http://{settings.host}:{settings.port} "
        f"(endpoints: {len(settings.endpoints)}, features: {settings.features_available()})",
        flush=True,
    )
    uvicorn.run(
        create_app(settings),
        host=settings.host,
        port=settings.port,
        log_level="info",
        access_log=True,
        server_header=False,
        limit_concurrency=100,
    )


if __name__ == "__main__":
    main()
