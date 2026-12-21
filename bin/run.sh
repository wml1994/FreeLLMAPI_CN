#!/usr/bin/env bash
# Muse local gateway: freellmapi server on 127.0.0.1:31415 only.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA="$ROOT/data"
mkdir -p "$DATA"
chmod 700 "$DATA"
if [ ! -f "$DATA/encryption-key" ]; then
  (umask 077; openssl rand -hex 32 > "$DATA/encryption-key")
fi
chmod 600 "$DATA/encryption-key"
export ENCRYPTION_KEY="$(cat "$DATA/encryption-key")"
export PORT=31415
export HOST=127.0.0.1
export NODE_ENV=production
export FREEAPI_DB_PATH="$DATA/muse-gateway.db"
export FREEAPI_CONFIG_PATH="$ROOT/config/muse-gateway.json"
export CATALOG_SYNC_DISABLED=1
export BUILTIN_MODEL_DISCOVERY=off
export CONNECTED_PROVIDERS_ONLY=1
# MODEL_PROBE_ENABLED unset = off. Health checks only validateKey (no-op for muse).
cd "$ROOT/server"
exec node dist/index.js
