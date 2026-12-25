#!/usr/bin/env bash
# Supervisor loop: start run.sh, restart it 3s after it exits.
# TERM/INT stops the supervisor and its node child.
# macOS-safe: no setsid needed; writes its own PID so stop.sh can target it.
set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/data"
mkdir -p "$DATA"

child=""
stop() {
  if [ -n "$child" ]; then
    kill -TERM "$child" 2>/dev/null
  fi
  exit 0
}
trap stop TERM INT

echo $$ > "$DATA/supervisor.pid"

while true; do
  "$ROOT/bin/run.sh" >> "$DATA/gateway.log" 2>&1 &
  child=$!
  wait "$child"
  echo "[supervisor] server exited, restarting in 3s" >> "$DATA/gateway.log"
  sleep 3 &
  child=$!
  wait "$child"
done
