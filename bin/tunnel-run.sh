#!/usr/bin/env bash
# Step 3: run the named tunnel under a supervisor loop (restart on crash).
# Watchdog: add a hook like freellmapi-gateway-watch that curls
# https://llm.mlwang.us.ci/v1/models and runs this script if it fails.
set -euo pipefail
ROOT="$HOME/workspace/freellmapi"
DATA="$ROOT/data"
CFG="$DATA/cloudflared/config.yml"
[ -f "$CFG" ] || { echo "missing $CFG - run bin/tunnel-setup.sh first" >&2; exit 1; }
if [ -f "$DATA/tunnel.pid" ] && kill -0 "$(cat "$DATA/tunnel.pid")" 2>/dev/null; then
  echo "already running (supervisor $(cat "$DATA/tunnel.pid"))"
  exit 0
fi
setsid bash -c '
  while true; do
    "'"$ROOT"'/bin/cloudflared" tunnel --config "'"$CFG"'" run >> "'"$DATA"'/tunnel.log" 2>&1
    echo "[supervisor] cloudflared exited, restarting in 5s" >> "'"$DATA"'/tunnel.log"
    sleep 5
  done
' > /dev/null 2>&1 &
echo $! > "$DATA/tunnel.pid"
echo "started tunnel supervisor $!"
