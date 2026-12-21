#!/usr/bin/env bash
# Start/stop the Pinggy public tunnel supervisor for 127.0.0.1:31415.
# Current public URL: data/public-url.txt (changes on every restart, ~60 min).
set -euo pipefail
ROOT="$HOME/workspace/freellmapi"
DATA="$ROOT/data"
PID_FILE="$DATA/tunnel-pinggy.pid"
mkdir -p "$DATA"

case "${1:-start}" in
  stop)
    if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
      kill "$(cat "$PID_FILE")" 2>/dev/null || true
      pkill -f '^ssh -p 443' 2>/dev/null || true
      echo "stopped"
    else
      echo "not running"
    fi
    rm -f "$PID_FILE"
    ;;
  start)
    if [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
      echo "already running (supervisor $(cat "$PID_FILE"))"
      [ -f "$DATA/public-url.txt" ] && cat "$DATA/public-url.txt"
      exit 0
    fi
    setsid python3 "$ROOT/bin/tunnel-pinggy.py" > /dev/null 2>&1 &
    echo $! > "$PID_FILE"
    echo "started supervisor $!"
    for i in $(seq 1 60); do
      if [ -s "$DATA/public-url.txt" ]; then
        url=$(cat "$DATA/public-url.txt")
        code=$(curl -s -m 10 -o /dev/null -w '%{http_code}' "$url/v1/models" 2>/dev/null || echo 000)
        if [ "$code" = "401" ] || [ "$code" = "200" ]; then
          echo "public url: $url (models http $code)"
          exit 0
        fi
      fi
      sleep 1
    done
    echo "tunnel did not come up in 60s; see $DATA/tunnel-pinggy.log" >&2
    exit 1
    ;;
  *)
    echo "usage: $0 [start|stop]" >&2
    exit 2
    ;;
esac
