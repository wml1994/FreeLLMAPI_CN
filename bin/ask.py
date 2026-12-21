#!/usr/bin/env python3
"""Delegate one job to the local gateway (127.0.0.1:31415/v1).

Usage:
  ask.py [--model auto] [--system "..."] [--max-tokens N] <prompt...>
  echo "long prompt" | ask.py [--system "..."]

Prints only the reply text to stdout. Token read from data/local-token,
never printed. Exit 1 with the gateway error on stderr if it fails.
"""
import argparse
import json
import pathlib
import sys
import urllib.request

BASE = "http://127.0.0.1:31415/v1"
TOKEN_FILE = pathlib.Path(__file__).resolve().parent.parent / "data" / "local-token"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", default="auto")
    ap.add_argument("--system", default=None)
    ap.add_argument("--max-tokens", type=int, default=4096)
    ap.add_argument("prompt", nargs="*")
    args = ap.parse_args()

    prompt = " ".join(args.prompt).strip() or sys.stdin.read().strip()
    if not prompt:
        print("empty prompt", file=sys.stderr)
        return 2

    messages = []
    if args.system:
        messages.append({"role": "system", "content": args.system})
    messages.append({"role": "user", "content": prompt})

    req = urllib.request.Request(
        f"{BASE}/chat/completions",
        data=json.dumps(
            {"model": args.model, "messages": messages, "max_tokens": args.max_tokens}
        ).encode(),
        headers={
            "Authorization": f"Bearer {TOKEN_FILE.read_text().strip()}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=300) as resp:
            data = json.load(resp)
    except Exception as e:  # gateway down / all models cooling
        body = ""
        if hasattr(e, "read"):
            try:
                body = e.read().decode()[:500]
            except Exception:
                pass
        print(f"gateway error: {e} {body}".strip(), file=sys.stderr)
        return 1

    print(data["choices"][0]["message"]["content"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
