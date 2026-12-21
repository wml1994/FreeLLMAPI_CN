#!/usr/bin/env bash
# Step 1 (needs the user): authorize cloudflared against the Cloudflare
# account that owns mlwang.us.ci (1623244277@qq.com's Account, Apple login).
# Prints a dash.cloudflare.com URL; the user opens it, picks that account
# and the mlwang.us.ci zone, and authorizes. This process must stay alive
# until authorization completes; cert.pem lands in ~/.cloudflared/.
set -euo pipefail
ROOT="$HOME/workspace/freellmapi"
exec "$ROOT/bin/cloudflared" tunnel login
