#!/usr/bin/env bash
# Stop the gateway supervisor (and its node child) recorded in supervisor.pid.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/data"
if [ -f "$DATA/supervisor.pid" ]; then
  PID="$(cat "$DATA/supervisor.pid")"
  # The supervisor traps TERM and kills its node child; pkill -P is the
  # backup in case the supervisor is stuck in sleep. No process-group kill:
  # without setsid the supervisor's pgid is the caller's, and killing that
  # group could hit unrelated processes.
  kill -TERM "$PID" 2>/dev/null || true
  pkill -TERM -P "$PID" 2>/dev/null || true
  rm -f "$DATA/supervisor.pid"
  echo "stopped"
else
  echo "not running"
fi
