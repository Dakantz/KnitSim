#!/usr/bin/env bash
# Start the KnitSim backend API (knitviz-backend) and the frontend dev server together.
# Ctrl-C stops both; if one of them exits, the other is stopped too.
set -euo pipefail
cd "$(dirname "$0")"

if [[ ! -f .env && ! -f .env.local ]]; then
  echo "No .env found. Copy .env.example to .env and configure your LLM endpoint(s)." >&2
  exit 1
fi
command -v uv >/dev/null || { echo "uv is required: https://docs.astral.sh/uv/" >&2; exit 1; }
command -v npm >/dev/null || { echo "npm is required (Node.js 20 or newer)." >&2; exit 1; }
[[ -d knitviz-frontend/node_modules ]] || (cd knitviz-frontend && npm install)

prefix() {
  local line
  while IFS= read -r line || [[ -n "$line" ]]; do
    printf '%s %s\n' "$1" "$line"
  done
}

(cd knitviz-backend && PYTHONUNBUFFERED=1 exec uv run python -m app) > >(prefix "[backend] ") 2>&1 &
backend=$!
(cd knitviz-frontend && exec npm run dev) > >(prefix "[frontend]") 2>&1 &
frontend=$!

stop() {
  trap - EXIT INT TERM
  for pid in "$backend" "$frontend"; do
    pkill -TERM -P "$pid" 2>/dev/null || true
    kill -TERM "$pid" 2>/dev/null || true
  done
  wait 2>/dev/null || true
}
trap stop EXIT
trap 'stop; exit 130' INT TERM

while kill -0 "$backend" 2>/dev/null && kill -0 "$frontend" 2>/dev/null; do
  sleep 1
done
echo "Backend or frontend stopped; shutting down both." >&2
