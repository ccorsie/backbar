#!/usr/bin/env bash
# Self-hosted only. Credentials belong in an external chmod-600 PGPASSFILE.
set -euo pipefail
exec python3 "$(dirname "$0")/backup.py" "$@"