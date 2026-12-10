# KnitSim Backend API (`knitviz-backend`)

Public-ready FastAPI + Uvicorn backend for KnitSim. Owns upstream LLM orchestration (stateful knitting agent, structured pattern extraction, guide polishing), anonymous session state, public rate limits/security guardrails, and an extensible async job runner ready for future heavy calculations/simulations.

## Architecture

- **`app/config.py`** — Loads the repository-root `.env` (`OS env > KNITSIM_ENV_FILE > <repo>/.env.local > <repo>/.env`), ongoing numbered endpoints (`KNITSIM_ENDPOINT_0_*`, `1_*`, …), and `<prefix>/<model>[/<effort>]` feature routing.
- **`app/security/`** — Pure-ASGI middleware enforcing `Host` (DNS-rebinding defense), `Origin`/CORS allowlist, streaming body-size caps (defends against chunked bombs), JSON `Content-Type`, security headers, per-IP/per-session sliding-window rate limits, input sanitization, prompt-injection delimiters, and secret/URL redaction.
- **`app/sessions/` & `app/jobs/`** — Async `SessionStore`, `RateLimiter`, and `JobRunner` protocols backed by bounded in-memory implementations today so Redis + ARQ/Celery workers can replace them later without changing any route.
- **`app/domain/knitting/`** — Pydantic `KnittingPattern` schema, `DraftPattern` compiler, stitch-math checker/repairer, built-in pattern database, and validated stateful editing tools.
- **`app/services/llm/`** — Async `httpx` client with server-owned routing, ordered model fallback, OpenAI `strict: False` retry for non-strict JSON schemas, and dedicated extractor/agent/polisher services.
- **`app/api/v1/`** — Versioned endpoints:
  - `GET /api/v1/health` — Liveness + secret-free feature availability flags (`agent`, `extract`, `polish`).
  - `POST /api/v1/sessions` / `DELETE /api/v1/sessions/{id}` — Anonymous session lifecycle.
  - `POST /api/v1/sessions/{id}/chat` — Stateful assistant turn (automatically routes written patterns through the structured extractor).
  - `POST /api/v1/guide/polish` — Natural-language guide polishing (`en` / `de`).
  - `GET /api/v1/jobs/{job_id}` — Async job status endpoint for future backend compute jobs.

## Running Locally

From the repository root:

```sh
cp .env.example .env
./dev.sh
```

Or run the backend directly:

```sh
cd knitviz-backend
uv run python -m app
```

## Running Tests

```sh
cd knitviz-backend
uv run --offline python -m unittest discover -s tests -v
```
