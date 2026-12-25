#!/usr/bin/env bash
# The MyFreeAPI installer moved to https://myfreeapi.co/install.sh
# This shim keeps old `curl ... github.io ... | bash` one-liners working.
set -euo pipefail
exec bash -c "$(curl -fsSL https://myfreeapi.co/install.sh)"
