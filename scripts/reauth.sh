#!/usr/bin/env bash
set -euo pipefail

RG="${AZURE_RG:-iclicker-rg}"
VM="${AZURE_VM:-iclicker-vm}"
NSG="${AZURE_NSG:-iclicker-vmNSG}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/iclicker_azure_key}"

echo "[reauth] Step 1/4: Opening browser for iClicker login..."
npm run login

echo "[reauth] Step 2/4: Checking Azure VM power state..."
POWER_STATE=$(az vm get-instance-view -g "$RG" -n "$VM" --query "instanceView.statuses[?starts_with(code, 'PowerState/')].code" -o tsv)
STARTED_BY_SCRIPT=false

if [ "$POWER_STATE" != "PowerState/running" ]; then
  echo "[reauth] VM is $POWER_STATE — starting $VM..."
  az vm start -g "$RG" -n "$VM" >/dev/null
  STARTED_BY_SCRIPT=true
fi

VM_IP=$(az vm show -d -g "$RG" -n "$VM" --query publicIps -o tsv)

echo "[reauth] Step 3/4: Updating NSG SSH rule for current IP..."
MY_IP=$(curl -s https://api.ipify.org)
az network nsg rule update \
  -g "$RG" \
  --nsg-name "$NSG" \
  -n default-allow-ssh \
  --source-address-prefixes "${MY_IP}/32" >/dev/null

echo "[reauth] Step 4/4: Syncing session to $VM ($VM_IP)..."
./scripts/sync-auth.sh -i "$SSH_KEY" "$VM_IP"

if [ "$STARTED_BY_SCRIPT" = true ]; then
  echo "[reauth] Deallocating $VM to save credits..."
  az vm deallocate -g "$RG" -n "$VM" --no-wait
fi

echo "[reauth] Done! Your Azure VM session is updated."
