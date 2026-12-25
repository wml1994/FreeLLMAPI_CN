#!/usr/bin/env bash
# Start the gateway under the supervisor loop (restart on crash).
# macOS-safe: no setsid; supervisor runs via nohup and records its own PID.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/data"
PORT=31415
mkdir -p "$DATA"

# Refuse to start when the port is already taken (e.g. another gateway
# instance) — otherwise the health check below would pass against the
# existing listener and report a false success.
if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "port $PORT already in use; not starting:" >&2
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN >&2
  exit 1
fi

if [ -f "$DATA/supervisor.pid" ] && kill -0 "$(cat "$DATA/supervisor.pid")" 2>/dev/null; then
  echo "already running (supervisor $(cat "$DATA/supervisor.pid"))"
  exit 0
fi

nohup bash "$ROOT/bin/supervisor.sh" > /dev/null 2>&1 &
disown 2>/dev/null || true

for i in $(seq 1 30); do
  if curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/v1/models" 2>/dev/null | grep -qE '200|401'; then
    echo "gateway responding on 127.0.0.1:$PORT (supervisor $(cat "$DATA/supervisor.pid"))"
    exit 0
  fi
  sleep 1
done
echo "gateway did not respond in 30s; see $DATA/gateway.log" >&2
exit 1
