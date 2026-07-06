# Deploy on AWS EC2 — stable judging URL

Goal: an always-on `https://<name>.duckdns.org` on a plain EC2 instance running
your `docker-compose.yml` with Caddy HTTPS. Judges use it for the whole judging
window (Jul 14 – Aug 6).

> **Do NOT use EC2 Image Builder / image recipes for this.** That service bakes
> reusable AMIs for fleets — it doesn't run your app, and it makes every code
> change a full AMI rebuild. Just launch a normal instance from the stock Ubuntu
> AMI, as below.

The container setup is cloud-agnostic, so only the provisioning + Security Group
steps are AWS-specific; everything after step 5 is identical to the GCP runbook.

---

## 1. Launch a plain instance (EC2 → Launch instances)

- **Name:** devops-healer
- **AMI:** **Ubuntu Server 22.04 LTS** (64-bit x86) — Free Tier eligible
- **Instance type:** `t3.micro` (or `t2.micro`) — Free Tier
- **Key pair:** create or select one (you'll SSH with it)
- **Network / firewall (Security Group)** — add inbound rules:
  - SSH **22** — source *My IP*
  - HTTP **80** — source `0.0.0.0/0`
  - HTTPS **443** — source `0.0.0.0/0`
- **Storage:** 30 GB gp3 (Free Tier allows up to 30 GB)
- Launch.

<details><summary>Or via AWS CLI</summary>

```bash
aws ec2 run-instances \
  --image-id resolve:ssm:/aws/service/canonical/ubuntu/server/22.04/stable/current/amd64/hvm/ebs-gp2/ami-id \
  --instance-type t3.micro --key-name <your-key> \
  --security-groups devops-healer-sg \
  --block-device-mappings '[{"DeviceName":"/dev/sda1","Ebs":{"VolumeSize":30,"VolumeType":"gp3"}}]' \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=devops-healer}]'
```
(Create `devops-healer-sg` first with ports 22/80/443.)
</details>

## 2. Elastic IP (stable address)

EC2 → **Elastic IPs** → **Allocate** → **Associate** with the instance. Note the
IP. (Free while attached to a running instance — don't leave it unassociated.)

## 3. Free hostname with DuckDNS

Sign in at duckdns.org, create a subdomain (e.g. `devops-healer`), set its
**current IP** to the Elastic IP → your host is `devops-healer.duckdns.org`.

## 4. SSH in and install Docker

```bash
ssh -i <your-key>.pem ubuntu@<ELASTIC_IP>
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker
docker compose version
```

## 5. Add swap (t3.micro is 1 GB RAM)

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 6. Get the app onto the instance

If pushed to GitHub: `git clone <your-repo> devops-healer`. Otherwise copy from
your laptop:

```bash
rsync -av -e "ssh -i <your-key>.pem" --exclude node_modules --exclude .git --exclude data \
  ~/Desktop/devops-healer/  ubuntu@<ELASTIC_IP>:~/devops-healer/
```

## 7. Configure `.env`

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

Leave `SLACK_BOT_TOKEN` blank; don't set `LEGACY_SERVERS_WORKSPACE`.

## 8. Launch (app + HTTPS edge)

```bash
cd ~/devops-healer
docker compose --profile edge up -d --build
docker compose logs -f caddy     # watch it obtain the Let's Encrypt cert
docker compose logs -f app       # "⚡️ DevOps Healer is running (Socket Mode)"
```

## 9. Point Slack at the stable URL

api.slack.com/apps → your app:
- **OAuth & Permissions → Redirect URLs:** add
  `https://devops-healer.duckdns.org/slack/oauth_redirect`
- Reinstall each workspace via `https://devops-healer.duckdns.org/slack/install`

## 10. Verify

```bash
curl -s https://devops-healer.duckdns.org/healthz    # {"status":"ok",...}
```
`https://devops-healer.duckdns.org/slack/install` is the Devpost "test access" URL.

---

## Gotchas

- **Not Image Builder** — launch a normal instance; iterate with `git pull &&
  docker compose --profile edge up -d --build`.
- **Security Group** must allow 80/443 inbound, or the cert never issues and the
  install URL hangs.
- **Elastic IP** costs money if left *unassociated* — keep it attached.
- **Free Tier is 12 months** (not perpetual). GCP e2-micro is free forever if you
  prefer (`docs/deploy-gcp.md`).
- **1 GB RAM** — keep the swapfile (step 5).
- **Single instance only** — never run a second copy (Socket Mode double-processes).
