#!/usr/bin/env bash
# Muse local gateway: myfreeapi server on 127.0.0.1:31415 only.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/data"               # supervisor.pid / gateway.log
DB_DIR="$ROOT/server/data"      # real runtime DB (was the default path of the standalone instance)
mkdir -p "$DATA"
chmod 700 "$DATA"

# The real DB's keys were encrypted with the ENCRYPTION_KEY in $ROOT/.env
# (verified by AES-GCM decrypt of api_keys rows). Do NOT generate a new key:
# a mismatched key makes every stored provider key undecryptable.
ENCRYPTION_KEY="$(sed -n 's/^ENCRYPTION_KEY=//p' "$ROOT/.env" 2>/dev/null | head -1 | tr -d '\r' | xargs)"
if [ -z "$ENCRYPTION_KEY" ]; then
  echo "ENCRYPTION_KEY missing in $ROOT/.env — refusing to start (keys would be lost)" >&2
  exit 1
fi
export ENCRYPTION_KEY
export PORT=31415
export HOST=127.0.0.1
export NODE_ENV=production
export FREEAPI_DB_PATH="$DB_DIR/freeapi.db"
export FREEAPI_CONFIG_PATH="$ROOT/config/muse-gateway.json"
# Catalog sync ON (2026-12-25 user decision): poll api.myfreeapi.co 12-hourly
# to restore the upstream platform catalog (60+ platforms). CN seed stays.
# BUILTIN_MODEL_DISCOVERY stays off (avoid probing noise); CONNECTED_PROVIDERS_ONLY
# stays on (/v1/models lists only keyed platforms; Keys page still shows the full catalog).
export BUILTIN_MODEL_DISCOVERY=off
export CONNECTED_PROVIDERS_ONLY=1
# MODEL_PROBE_ENABLED unset = off. Health checks only validateKey (no-op for muse).
cd "$ROOT/server"
exec node dist/index.js
