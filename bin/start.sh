#!/usr/bin/env bash
# Start the gateway under a tiny supervisor loop (restart on crash).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/data"
mkdir -p "$DATA"
if [ -f "$DATA/supervisor.pid" ] && kill -0 "$(cat "$DATA/supervisor.pid")" 2>/dev/null; then
  echo "already running (supervisor $(cat "$DATA/supervisor.pid"))"
  exit 0
fi
setsid bash -c '
  while true; do
    "'"$ROOT"'/bin/run.sh" >> "'"$DATA"'/gateway.log" 2>&1
    echo "[supervisor] server exited, restarting in 3s" >> "'"$DATA"'/gateway.log"
    sleep 3
  done
' > /dev/null 2>&1 &
echo $! > "$DATA/supervisor.pid"
echo "started supervisor $!"
for i in $(seq 1 30); do
  if curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:31415/v1/models 2>/dev/null | grep -qE '200|401'; then
    echo "gateway responding on 127.0.0.1:31415"
    exit 0
  fi
  sleep 1
done
echo "gateway did not respond in 30s; see $DATA/gateway.log" >&2
exit 1
