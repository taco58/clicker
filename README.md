# iClicker Bot

Headless Playwright automation service in TypeScript that runs on a **Microsoft Azure Linux VM** (`linux/amd64`) on a `cron` schedule. It persists browser authentication state across runs, automatically joins active iClicker sessions, selects a configured multiple-choice option (`A`–`E`) with randomized human-like delay, and alerts via Discord webhook if authentication expires.

---

## Project Structure

```text
├── src/
│   ├── config.ts          # Env & CLI arg parsing + validation
│   ├── notify.ts          # Discord webhook alert helper
│   ├── login.ts           # Headed local script to populate ./user-data
│   ├── attend.ts          # Main headless polling & click loop
│   └── selectors.ts       # Isolated DOM queries & selected-state checks
├── tests/
│   ├── mock-poll.html     # Local HTML fixture simulating Join + MC polls
│   └── attend.spec.ts     # Automated smoke test against mock-poll.html
├── scripts/
│   └── sync-auth.sh       # rsync ./user-data to Azure VM
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── package.json
└── tsconfig.json
```

---

## Local Development & Testing

```bash
npm install
npx playwright install chromium
npm run build
npm test
```

Copy `.env.example` to `.env` and fill in your course and Discord webhook settings:

```bash
cp .env.example .env
```

---

## Microsoft Azure Deployment & Cost-Optimization Runbook

### 1. VM Provisioning (Azure CLI)

Use your **Azure for Students** subscription to provision an Ubuntu 24.04 LTS VM (`Standard_B2s` or `Standard_B2ats_v2`, 2 vCPU / 4 GB RAM, `x86_64`) in `canadacentral` or `westus2`, with an SSH keypair and port 22 restricted to your current public IP:

```bash
# 1. Generate a dedicated SSH keypair
ssh-keygen -t ed25519 -f ~/.ssh/iclicker_azure_key -C "iclicker-bot"

# 2. Create a resource group (use canadacentral or westus2)
az group create \
  --name iclicker-rg \
  --location canadacentral

# 3. Create the Ubuntu 24.04 LTS VM (Standard_B2s or Standard_B2ats_v2)
az vm create \
  --resource-group iclicker-rg \
  --name iclicker-vm \
  --image Ubuntu2404 \
  --size Standard_B2ats_v2 \
  --admin-username azureuser \
  --ssh-key-values ~/.ssh/iclicker_azure_key.pub \
  --public-ip-sku Standard \
  --nsg-rule SSH

# 4. Restrict inbound SSH (port 22) in the NSG to your operator IP only
MY_IP=$(curl -s https://api.ipify.org)
NSG_NAME=$(az network nsg list -g iclicker-rg --query "[0].name" -o tsv)

az network nsg rule update \
  --resource-group iclicker-rg \
  --nsg-name "$NSG_NAME" \
  --name default-allow-ssh \
  --source-address-prefixes "${MY_IP}/32"
```

Fetch the VM's public IP:

```bash
az vm show -d -g iclicker-rg -n iclicker-vm --query publicIps -o tsv
```

---

### 2. Server Setup

SSH into the VM as `azureuser`:

```bash
ssh -i ~/.ssh/iclicker_azure_key azureuser@<AZURE_VM_IP>
```

Install Docker Engine + Compose plugin, add `azureuser` to the `docker` group, set the timezone, and prepare `/opt/iclicker-bot`:

```bash
sudo apt-get update
sudo apt-get install -y ca-certificates curl
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

echo \
  "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \
  $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
  sudo tee /etc/apt/sources.list.d/docker.list > /dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker "$USER"

# Re-login or refresh group membership
newgrp docker

# Set system timezone
sudo timedatectl set-timezone America/Vancouver

# Clone repository and build image
sudo mkdir -p /opt/iclicker-bot && sudo chown azureuser:azureuser /opt/iclicker-bot
git clone https://github.com/taco58/clicker.git /opt/iclicker-bot
cd /opt/iclicker-bot
cp .env.example .env
# Edit .env with your COURSE_NAME/COURSE_URL and DISCORD_WEBHOOK_URL
mkdir -p user-data logs
docker compose build
```

---

### 3. Initial Auth Bootstrap & Re-Authentication

Run the one-command re-auth helper on your local machine. It opens the browser for SSO login, auto-saves once you reach the courses dashboard, starts the Azure VM if deallocated, updates your IP in the NSG, syncs `./user-data`, and deallocates the VM again:

```bash
npm run reauth
```

Or run the steps manually:

```bash
npm run login
./scripts/sync-auth.sh -i ~/.ssh/iclicker_azure_key <AZURE_VM_IP>
```

---

### 4. Cron Scheduling

Open your crontab on the VM (`crontab -e`) and add `flock`-wrapped entries to prevent overlapping container runs:

```cron
# Example: Mon/Wed/Fri at 09:58 AM for a 60-minute lecture
58 9 * * 1,3,5 flock -n /tmp/iclicker.lock docker compose -f /opt/iclicker-bot/docker-compose.yml run --rm bot --course="COURSE_NAME" --duration=60 >> /opt/iclicker-bot/logs/cron.log 2>&1
```

Override `--course`, `--course-url`, `--choice`, `--duration`, `--min-delay`, `--max-delay`, and `--poll-interval` per cron entry so one container image serves multiple courses.

---

### 5. Credit-Saving Strategy (Keep Spend Under ~\$5/month)

Azure bills continuously while a VM is running, so **deallocate** the VM outside of lecture hours (deallocated VMs only incur minimal OS disk storage costs):

1. **Enable Azure Auto-Shutdown** (safety net in case a manual start is forgotten):

```bash
az vm auto-shutdown \
  --resource-group iclicker-rg \
  --name iclicker-vm \
  --time 1800 \
  --timezone "Pacific Standard Time"
```

2. **Scheduled Start & Deallocate** (e.g., via local `cron`, GitHub Actions, or an Azure Logic App):
   - Start 5 minutes before lecture windows:
     ```bash
     az vm start --resource-group iclicker-rg --name iclicker-vm
     ```
   - Deallocate immediately after lecture windows end (avoid `stop` without `deallocate`, which still bills compute):
     ```bash
     az vm deallocate --resource-group iclicker-rg --name iclicker-vm
     ```

Running `Standard_B2ats_v2` (~$0.01–$0.02/hr) for ~10–15 hours/week keeps total monthly compute + storage well under **\$5/month**, preserving your \$100/year Azure for Students credit for the entire academic year.

---

### 6. Post-Deploy Selector Verification

Before relying on unattended runs, inspect one live iClicker poll in browser DevTools to confirm the exact `selected` attribute or CSS class (`aria-pressed="true"`, `aria-checked="true"`, `.selected`, `.btn-selected`) used by `src/selectors.ts` matches the current iClicker Student web UI.
