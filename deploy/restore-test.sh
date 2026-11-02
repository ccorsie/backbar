#!/usr/bin/env bash
# Only a disposable Docker database and local image directory are touched.
set -euo pipefail
if [ "$#" -ne 1 ]; then echo "Usage: deploy/restore-test.sh DECRYPTED.tar.gz" >&2; exit 2; fi
command -v docker >/dev/null || { echo "Missing Docker engine: restoration NOT verified." >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker engine unavailable: restoration NOT verified." >&2; exit 1; }
exec python3 "$(dirname "$0")/restore-test.py" "$1"