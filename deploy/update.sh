#!/usr/bin/env bash
# Rebuild Back Bar from the latest code and restart it, keeping the previous
# build so a bad update can be rolled back.
#
#   chmod +x deploy/update.sh
#   sudo ./deploy/update.sh
#
# Assumes the project lives in /opt/backbar-src and the running site in
# /opt/backbar/.output, matching SELF_HOSTING.md. Edit those two lines if not.

set -euo pipefail

SRC=/opt/backbar-src
RUN=/opt/backbar
SERVICE=backbar

cd "$SRC"

echo "==> Getting the latest code"
git pull --ff-only

echo "==> Installing parts"
bun install --frozen-lockfile

echo "==> Building"
NITRO_PRESET=node-server bun run build

echo "==> Keeping the previous build"
if [ -d "$RUN/.output" ]; then
  rm -rf "$RUN/.output.prev"
  mv "$RUN/.output" "$RUN/.output.prev"
fi

echo "==> Installing the new build"
mkdir -p "$RUN"
cp -r .output "$RUN/.output"
[ -f .env ] && cp .env "$RUN/.env"

echo "==> Restarting $SERVICE"
systemctl restart "$SERVICE"
sleep 3

if systemctl is-active --quiet "$SERVICE"; then
  echo "==> Good: $SERVICE is running the new build."
else
  echo "!! $SERVICE failed to start. Rolling back to the previous build."
  systemctl stop "$SERVICE" || true
  rm -rf "$RUN/.output"
  mv "$RUN/.output.prev" "$RUN/.output"
  systemctl start "$SERVICE" || true
  echo "!! Rolled back. Check the log: journalctl -u $SERVICE -n 50"
  exit 1
fi
