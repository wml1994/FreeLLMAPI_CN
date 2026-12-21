#!/usr/bin/env bash
# Step 2 (after tunnel-login.sh succeeded and ~/.cloudflared/cert.pem exists):
# create the named tunnel, route DNS llm.mlwang.us.ci to it, write config.
# Idempotent-ish: re-running reuses the existing tunnel of the same name.
set -euo pipefail
ROOT="$HOME/workspace/freellmapi"
CF="$ROOT/bin/cloudflared"
NAME="${TUNNEL_NAME:-muse-llm-gateway}"
HOSTNAME="${TUNNEL_HOSTNAME:-llm.mlwang.us.ci}"
CFG_DIR="$ROOT/data/cloudflared"
mkdir -p "$CFG_DIR"

if [ ! -f "$HOME/.cloudflared/cert.pem" ]; then
  echo "no ~/.cloudflared/cert.pem - run bin/tunnel-login.sh first" >&2
  exit 1
fi

if ! "$CF" tunnel list 2>/dev/null | grep -qw "$NAME"; then
  "$CF" tunnel create "$NAME"
fi
TUNNEL_ID="$("$CF" tunnel list | awk -v n="$NAME" '$2==n {print $1; exit}')"
echo "tunnel $NAME id $TUNNEL_ID"

"$CF" tunnel route dns "$NAME" "$HOSTNAME" || true

CRED="$HOME/.cloudflared/$TUNNEL_ID.json"
cat > "$CFG_DIR/config.yml" <<EOF
tunnel: $TUNNEL_ID
credentials-file: $CRED
protocol: http2
ingress:
  # Only the OpenAI-compatible API is public. Admin UI/API (/api/*) stays local.
  - hostname: $HOSTNAME
    path: ^/v1/.*
    service: http://127.0.0.1:31415
  - service: http_status:404
EOF
chmod 600 "$CFG_DIR/config.yml"
echo "config written: $CFG_DIR/config.yml"
echo "next: bin/tunnel-run.sh   # then curl https://$HOSTNAME/v1/models"
