#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <user@vm-ip:/opt/iclicker-bot>" >&2
  exit 1
fi

REMOTE_DEST="${1%/}"
LOCAL_DIR="./user-data"

if [ ! -d "$LOCAL_DIR" ]; then
  echo "Error: $LOCAL_DIR does not exist. Run 'npm run login' first." >&2
  exit 1
fi

echo "Syncing $LOCAL_DIR/ to $REMOTE_DEST/user-data/ ..."
rsync -avz --delete "$LOCAL_DIR/" "$REMOTE_DEST/user-data/"
echo "Sync complete."
