#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$APP_DIR/.." && pwd)"
LOG_DIR="$APP_DIR/.runtime"
mkdir -p "$LOG_DIR"
started=()

cleanup() {
  for pid in "${started[@]:-}"; do
    kill -TERM "$pid" 2>/dev/null || true
  done
  for pid in "${started[@]:-}"; do
    wait "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT INT TERM

if ! curl -fsS --max-time 1 http://127.0.0.1:8011/health >/dev/null 2>&1; then
  (cd "$ROOT" && ./Capp/serve.sh) >"$LOG_DIR/capp.log" 2>&1 &
  started+=("$!")
  until curl -fsS --max-time 1 http://127.0.0.1:8011/health >/dev/null 2>&1; do
    sleep .25
  done
fi

if ! curl -sS --max-time 1 -o /dev/null -w '%{http_code}' http://127.0.0.1:8013/api/jobs/00000000-0000-0000-0000-000000000000 | rg -q '^(401|404|422)$'; then
  (cd "$ROOT/CWWWap/Editor1" && ./serve.sh) >"$LOG_DIR/editor1.log" 2>&1 &
  started+=("$!")
  until curl -sS --max-time 1 -o /dev/null -w '%{http_code}' http://127.0.0.1:8013/api/jobs/00000000-0000-0000-0000-000000000000 | rg -q '^(401|404|422)$'; do
    sleep .25
  done
fi

cd "$APP_DIR"
exec npm run dev -- --host 127.0.0.1
