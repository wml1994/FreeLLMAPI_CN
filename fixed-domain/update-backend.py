#!/usr/bin/env python3
"""Push current Pinggy URL to Cloudflare KV so llm.mlwang.us.ci proxies
to the live tunnel. Called by tunnel-pinggy.py on rotation (also runnable
manually). Credentials via custom.cloudflare-llm helper (Secure Vault
surrogate); no token on disk. Retries with backoff."""
import subprocess, sys, time
from pathlib import Path

ROOT = Path.home() / "workspace" / "freellmapi"
URL_FILE = ROOT / "data" / "public-url.txt"
HELPER = Path.home() / "workspace/custom-connectors/custom.cloudflare-llm/bin/cloudflare-llm.py"
ACCOUNT_ID = "0f9d6e33473b3403d8b672ca38e9c2f1"  # 1623244277@qq.com's Account

def main() -> int:
    url = sys.argv[1] if len(sys.argv) > 1 else URL_FILE.read_text().strip()
    if not url.startswith("https://"):
        print(f"bad backend url: {url!r}", file=sys.stderr); return 1
    ns = (ROOT / "data" / "kv-namespace-id.txt").read_text().strip()
    delay = 2
    for attempt in range(5):
        try:
            r = subprocess.run(
                [sys.executable, str(HELPER), "kv-put", ACCOUNT_ID, ns, "backend_url", url],
                capture_output=True, text=True, timeout=60)
            if r.returncode == 0:
                print(f"kv backend_url updated: {url}")
                return 0
            print(f"kv-put attempt {attempt+1} failed: {(r.stdout or r.stderr).strip()[:300]}", file=sys.stderr)
        except Exception as e:
            print(f"kv-put attempt {attempt+1} error: {e!r}", file=sys.stderr)
        time.sleep(delay); delay = min(delay * 2, 30)
    return 1

if __name__ == "__main__":
    raise SystemExit(main())
