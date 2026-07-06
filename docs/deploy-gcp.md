# Deploy free on Google Cloud "Always Free" — stable judging URL

Goal: a $0, always-on `https://<name>.duckdns.org` that judges use for the whole
judging window (Jul 14 – Aug 6). Runs your `docker-compose.yml` on a free GCP
`e2-micro` VM, with Caddy terminating HTTPS via a free DuckDNS hostname.

GCP's Always Free `e2-micro` is genuinely free forever (not a trial) — but **only**
in `us-west1`, `us-central1`, or `us-east1`. Use one of those regions.

Architecture: `Slack ⇄ (Socket Mode, outbound) app` for events; `judges → https://<name>.duckdns.org → Caddy :443 → app :3000` for install/OAuth. Persistent disk keeps OAuth installs + registries across restarts.

---

## 1. Create the VM (Console)

Compute Engine → **Create instance**:
- **Region:** `us-central1` (must be us-west1/us-central1/us-east1 for Always Free)
- **Machine type:** `e2-micro`
- **Boot disk:** Ubuntu 22.04 LTS, **30 GB** Standard persistent disk (free allowance)
- **Firewall:** check **Allow HTTP traffic** and **Allow HTTPS traffic**
- Create.

<details><summary>Or via gcloud CLI</summary>

```bash
gcloud compute instances create devops-healer \
  --zone=us-central1-a --machine-type=e2-micro \
  --image-family=ubuntu-2204-lts --image-project=ubuntu-os-cloud \
  --boot-disk-size=30GB --boot-disk-type=pd-standard \
  --tags=http-server,https-server
```
</details>

## 2. Reserve a static IP (so it survives restarts)

VPC network → **IP addresses** → reserve a **static external** address in the same
region and attach it to the VM. (Free while attached to a running instance.) Note the IP.

## 3. Free hostname with DuckDNS

Sign in at duckdns.org, create a subdomain (e.g. `devops-healer`), set its **current
IP** to the VM's static IP → your host is `devops-healer.duckdns.org`.

## 4. SSH in and install Docker

SSH via the Console (the "SSH" button on the instance) or `gcloud compute ssh
devops-healer --zone us-central1-a`, then:

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker
docker compose version
```

## 5. Add swap (e2-micro is 1 GB RAM)

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 6. Get the app onto the VM

If pushed to GitHub: `git clone <your-repo> devops-healer`.
Otherwise copy from your laptop:

```bash
rsync -av --exclude node_modules --exclude .git --exclude data \
  ~/Desktop/devops-healer/  <user>@<VM_IP>:~/devops-healer/
```
(`rsync` over gcloud: `gcloud compute scp --recurse` also works.)

## 7. Configure `.env` on the VM

In `~/devops-healer/.env` (from `.env.example`, fill secrets):

```bash
SLACK_SIGNING_SECRET=…
SLACK_APP_TOKEN=xapp-…
SLACK_SOCKET_MODE=true
SLACK_CLIENT_ID=11458822441621.11460153966150
SLACK_CLIENT_SECRET=…
SLACK_STATE_SECRET=ebfbe37596c8f833b55652cbf313b707ee49b6e78fbc31b4e9d177730f0dba34
GOOGLE_GENERATIVE_AI_API_KEY=…
GEMINI_MODEL=gemini-2.5-flash
APP_SECRET=…
SSH_DEFAULT_USER=root
REMEDIATION_DRY_RUN=true
RTS_ENABLED=false
SLACK_OAUTH_PORT=3000

APP_DOMAIN=devops-healer.duckdns.org
APP_BASE_URL=https://devops-healer.duckdns.org
```

Leave `SLACK_BOT_TOKEN` blank (OAuth mode); don't set `LEGACY_SERVERS_WORKSPACE`.

## 8. Launch (app + HTTPS edge)

```bash
cd ~/devops-healer
docker compose --profile edge up -d --build
docker compose logs -f caddy      # watch it obtain the Let's Encrypt cert
docker compose logs -f app        # "⚡️ DevOps Healer is running (Socket Mode)"
```

Caddy issues the cert once DNS (step 3) resolves to the VM and 80/443 are open
(step 1 firewall). Give it a minute.

## 9. Point Slack at the stable URL

api.slack.com/apps → your app:
- **OAuth & Permissions → Redirect URLs:** add
  `https://devops-healer.duckdns.org/slack/oauth_redirect`
- Reinstall each workspace via `https://devops-healer.duckdns.org/slack/install`

## 10. Verify

```bash
curl -s https://devops-healer.duckdns.org/healthz     # {"status":"ok",...}
```
`https://devops-healer.duckdns.org/slack/install` is the Devpost "test access" URL.

---

## Gotchas

- **Region matters** — Always Free `e2-micro` is only free in us-west1 / us-central1
  / us-east1. Anywhere else and it bills.
- **Static IP must stay attached** to a running instance or it starts costing;
  don't leave it reserved-but-unattached.
- **1 GB RAM** — the swapfile (step 5) prevents OOM when Node + a per-workspace MCP
  child + Caddy run together.
- **Free egress is ~1 GB/month** from North America — fine for judging traffic.
- **Redeploy:** `git pull` (or rsync) then `docker compose --profile edge up -d --build`.
- **Single instance only** — never run a second copy; Socket Mode would double-process
  events.
```
