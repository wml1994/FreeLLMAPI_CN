#!/usr/bin/env bash
set -uo pipefail
ROOT="$HOME/workspace/freellmapi"
DATA="$ROOT/data"
if [ -f "$DATA/supervisor.pid" ]; then
  PID="$(cat "$DATA/supervisor.pid")"
  # Kill the whole process group (supervisor + node).
  kill -TERM -- "-$PID" 2>/dev/null || kill -TERM "$PID" 2>/dev/null || true
  rm -f "$DATA/supervisor.pid"
  echo "stopped"
else
  echo "not running"
fi
