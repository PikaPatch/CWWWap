#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$APP_DIR/../.." && pwd)"

if [ ! -d "$APP_DIR/node_modules" ]; then
  (cd "$APP_DIR" && npm install)
fi

(cd "$APP_DIR" && npm run build)
exec "$PROJECT_ROOT/Capp/.venv/bin/python" -m uvicorn api:app --app-dir "$APP_DIR" --host 127.0.0.1 --port 8013
