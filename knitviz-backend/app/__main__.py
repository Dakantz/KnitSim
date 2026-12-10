"""CLI entry point: `uv run python -m app`."""

from __future__ import annotations

import logging

import uvicorn

from app.main import create_app


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    app = create_app()
    settings = app.state.container.settings
    print(
        f"KnitSim backend listening on http://{settings.host}:{settings.port} "
        f"(endpoints: {len(settings.endpoints)}, models: {settings.model_summary()})",
        flush=True,
    )
    uvicorn.run(
        app,
        host=settings.host,
        port=settings.port,
        log_level="info",
        access_log=True,
        server_header=False,
        limit_concurrency=100,
    )


if __name__ == "__main__":
    main()
