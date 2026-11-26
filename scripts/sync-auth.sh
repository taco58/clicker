#!/usr/bin/env bash
set -euo pipefail

SSH_KEY="${SSH_KEY:-}"

usage() {
  echo "Usage: $0 [-i <ssh-key-path>] <azure-vm-ip | azureuser@azure-vm-ip[:/opt/iclicker-bot/user-data/]>" >&2
  echo "Example: $0 -i ~/.ssh/iclicker_azure_key 20.151.10.20" >&2
  exit 1
}

while getopts ":i:h" opt; do
  case "$opt" in
    i) SSH_KEY="$OPTARG" ;;
    h) usage ;;
    *) usage ;;
  esac
done
shift $((OPTIND - 1))

if [ "$#" -lt 1 ]; then
  usage
fi

TARGET="$1"
LOCAL_DIR="./user-data"

if [ ! -d "$LOCAL_DIR" ]; then
  echo "Error: $LOCAL_DIR does not exist. Run 'npm run login' first." >&2
  exit 1
fi

# Normalize target to azureuser@<AZURE_VM_IP>:/opt/iclicker-bot/user-data/
if [[ "$TARGET" != *@* ]]; then
  TARGET="azureuser@$TARGET"
fi

if [[ "$TARGET" != *:* ]]; then
  REMOTE_DEST="${TARGET}:/opt/iclicker-bot/user-data/"
else
  HOST_PART="${TARGET%%:*}"
  PATH_PART="${TARGET#*:}"
  PATH_PART="${PATH_PART%/}"
  if [[ "$PATH_PART" != */user-data ]]; then
    PATH_PART="${PATH_PART}/user-data"
  fi
  REMOTE_DEST="${HOST_PART}:${PATH_PART}/"
fi

SSH_CMD="ssh"
if [ -n "$SSH_KEY" ]; then
  SSH_CMD="ssh -i $SSH_KEY"
fi

echo "Syncing $LOCAL_DIR/ to $REMOTE_DEST ..."
rsync -avz --delete --no-owner --no-group --chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r \
  -e "$SSH_CMD" \
  "$LOCAL_DIR/" "$REMOTE_DEST"
echo "Sync complete."
