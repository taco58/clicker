# iClicker Bot

Headless Playwright automation service in TypeScript that runs on an Oracle Cloud Always Free ARM64 Linux VM on a `cron` schedule. It persists browser authentication state across runs, automatically joins active iClicker sessions, selects a configured multiple-choice option (`A`–`E`) with randomized human-like delay, and alerts via Discord webhook if authentication expires.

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
│   └── sync-auth.sh       # rsync ./user-data to Oracle VM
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

## Oracle Cloud Deployment & Scheduling Runbook

### 1. VM Provisioning (Oracle Cloud Always Free)

1. Provision an Ubuntu 24.04 LTS instance on **VM.Standard.A1.Flex** (minimum **2 OCPUs / 4 GB RAM**).
2. Install Docker Engine and the Docker Compose plugin:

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
```

3. Set the system timezone (e.g. `America/Vancouver`):

```bash
sudo timedatectl set-timezone America/Vancouver
```

4. Clone the repository to `/opt/iclicker-bot`, create `.env`, and build the container:

```bash
sudo mkdir -p /opt/iclicker-bot && sudo chown "$USER:$USER" /opt/iclicker-bot
git clone <your-repo-url> /opt/iclicker-bot
cd /opt/iclicker-bot
cp .env.example .env
# Edit .env with your COURSE_NAME/COURSE_URL and DISCORD_WEBHOOK_URL
mkdir -p user-data logs
docker compose build
```

---

### 2. Initial Auth Bootstrap & Sync

Run the headed login script on your local machine, complete SSO/login until the courses dashboard loads, then press **Enter** (or close the browser) to flush cookies and `localStorage` to `./user-data`:

```bash
npm run login
```

Sync `./user-data` to the Oracle VM (no open inbound ports required):

```bash
./scripts/sync-auth.sh user@<VM_IP>:/opt/iclicker-bot
```

---

### 3. Cron Scheduling

Open your crontab on the VM:

```bash
crontab -e
```

Add entries wrapped in `flock` to prevent overlapping container runs:

```cron
# Example: Mon/Wed/Fri at 09:58 AM for a 60-minute lecture
58 9 * * 1,3,5 flock -n /tmp/iclicker.lock docker compose -f /opt/iclicker-bot/docker-compose.yml run --rm bot --course="COURSE_NAME" --duration=60 >> /opt/iclicker-bot/logs/cron.log 2>&1
```

You can override `--course`, `--course-url`, `--choice`, `--duration`, `--min-delay`, `--max-delay`, and `--poll-interval` per cron entry so one container image serves multiple courses and schedules.

---

### 4. Post-Deploy Selector Verification

Before relying on unattended runs, inspect one live iClicker poll in browser DevTools to confirm the exact `selected` attribute or CSS class (`aria-pressed="true"`, `aria-checked="true"`, `.selected`, `.btn-selected`) used by `src/selectors.ts` matches the current iClicker Student web UI.
