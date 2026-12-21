#!/usr/bin/env python3
"""Pinggy public tunnel supervisor for the local gateway (127.0.0.1:31415).

Keeps an SSH remote-forward to a.pinggy.io alive; free tunnels expire after
60 minutes, so on exit it restarts and writes the new public URL to
data/public-url.txt. Egress goes through the environment proxy via
teleagent-pdc's proxy-connect.py (never prints proxy credentials).
"""
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path.home() / "workspace" / "freellmapi"
DATA = ROOT / "data"
URL_FILE = DATA / "public-url.txt"
LOG_FILE = DATA / "tunnel-pinggy.log"
PROXY_CONNECT = Path.home() / "workspace" / "teleagent-pdc" / "bin" / "proxy-connect.py"
KNOWN_HOSTS = Path.home() / "workspace" / "teleagent-pdc" / "bin" / "pinggy_known_hosts"
# Only free.pinggy.net: the run.pinggy-free.link alias returned 530 when
# fetched from Cloudflare Workers (2026-12-21), free.pinggy.net works.
URL_RE = re.compile(r"https://[A-Za-z0-9.-]+\.free\.pinggy\.net")


UPDATE_BACKEND = ROOT / "fixed-domain" / "update-backend.py"


def push_backend_to_kv(url: str) -> None:
    """Update Cloudflare KV backend_url for llm.mlwang.us.ci (best effort,
    in a thread so KV failures never block the tunnel)."""
    def _run() -> None:
        try:
            r = subprocess.run([sys.executable, str(UPDATE_BACKEND), url],
                               capture_output=True, text=True, timeout=300)
            log(f"kv update rc={r.returncode}: {(r.stdout or r.stderr).strip()[:200]}")
        except Exception as e:
            log(f"kv update error: {e!r}")
    threading.Thread(target=_run, daemon=True).start()


def log(msg: str) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    with LOG_FILE.open("a") as f:
        f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}\n")


def run_once() -> bool:
    """Run one tunnel session. Returns True if a public URL was obtained."""
    cmd = [
        "ssh", "-p", "443",
        "-o", "StrictHostKeyChecking=accept-new",
        "-o", f"UserKnownHostsFile={KNOWN_HOSTS}",
        "-o", f"ProxyCommand={PROXY_CONNECT} %h %p",
        "-o", "ServerAliveInterval=30",
        "-o", "ServerAliveCountMax=3",
        "-o", "ExitOnForwardFailure=yes",
        "-R0:localhost:31415",
        "a.pinggy.io",
    ]
    log("starting pinggy tunnel")
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, bufsize=1)
    assert proc.stdout is not None
    got_url = False
    for line in proc.stdout:
        line = line.rstrip()
        m = URL_RE.search(line)
        if m:
            got_url = True
            url = m.group(0)
            current = URL_FILE.read_text().strip() if URL_FILE.exists() else ""
            if url != current:
                URL_FILE.write_text(url + "\n")
                log(f"public url: {url}")
                push_backend_to_kv(url)
        elif line and "Pseudo-terminal" not in line and not line.startswith("RB:"):
            log(f"ssh: {line}")
    proc.wait()
    log(f"tunnel exited rc={proc.returncode}")
    return got_url


def main() -> int:
    # Back off on quick failures: retrying every 5s gets the connection
    # closed by Pinggy (seen 2026-12-21: "Connection closed by UNKNOWN").
    delay = 5
    while True:
        started = time.time()
        try:
            got_url = run_once()
        except Exception as e:  # keep supervising no matter what
            log(f"error: {e!r}")
            got_url = False
        if got_url or time.time() - started > 120:
            delay = 5
        else:
            delay = min(delay * 2, 120)
        log(f"restarting in {delay}s")
        time.sleep(delay)


if __name__ == "__main__":
    raise SystemExit(main())
