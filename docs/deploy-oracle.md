# Deploy free on Oracle Cloud "Always Free" — stable judging URL

Goal: a $0, always-on `https://<name>.duckdns.org` that judges can install and use
for the whole judging window (Jul 14 – Aug 6). Runs your `docker-compose.yml` on a
free Oracle VM, with Caddy terminating HTTPS via a free DuckDNS hostname.

> Read the **Gotchas** at the bottom first — Oracle's host firewall and ARM
> capacity are the two things that trip everyone up.

Architecture: `Slack ⇄ (Socket Mode, outbound) app` for events; `judges → https://<name>.duckdns.org → Caddy :443 → app :3000` for install/OAuth.

---

## 1. Create the VM (Always Free)

1. Sign up at cloud.oracle.com (a card is required for identity verification;
   Always Free resources are never charged).
2. **Compute → Instances → Create instance**:
   - **Image:** Canonical Ubuntu 22.04
   - **Shape:** `VM.Standard.A1.Flex` (Ampere ARM) — 1–2 OCPU, 6–12 GB RAM (best).
     If you hit *"Out of host capacity"*, fall back to `VM.Standard.E2.1.Micro`
     (AMD, 1 GB) and add swap (step 5).
   - Add your SSH public key.
3. **Reserve the public IP** so it survives stop/start:
   Instance → attached VNIC → IPv4 → edit the public IP → **Reserved**.
4. Note the public IP.

## 2. Open inbound 80 + 443 (two layers!)

**a) Cloud firewall** — VCN → your subnet → **Security List** → add Ingress Rules:
`0.0.0.0/0` TCP **80** and `0.0.0.0/0` TCP **443** (keep 22).

**b) Host firewall** — Oracle's Ubuntu image ships iptables rules that drop
everything except SSH. SSH in and open the web ports *before* the REJECT rule:

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80  -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo netfilter-persistent save
sudo iptables -L INPUT --line-numbers    # verify 80/443 ACCEPT are ABOVE the REJECT line
```

## 3. Free hostname with DuckDNS

1. Sign in at duckdns.org, create a subdomain, e.g. `devops-healer`.
2. Set its **current IP** to your VM's reserved public IP → your host is
   `devops-healer.duckdns.org`.

## 4. Install Docker

```bash
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker   # run docker without sudo
docker compose version                            # plugin ships with docker-ce
```

## 5. (E2.1.Micro / 1 GB only) add swap

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

## 6. Get the app onto the VM

If the repo is on GitHub: `git clone <your-repo> devops-healer`.
Otherwise copy it from your laptop (excludes the heavy/secret bits):

```bash
rsync -av --exclude node_modules --exclude .git --exclude data \
  ~/Desktop/devops-healer/  ubuntu@<VM_IP>:~/devops-healer/
```

## 7. Configure `.env` on the VM

In `~/devops-healer/.env` (copy from `.env.example`, fill secrets):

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

# The stable public URL (used for OAuth + branded logo assets):
APP_DOMAIN=devops-healer.duckdns.org
APP_BASE_URL=https://devops-healer.duckdns.org
```

Leave `SLACK_BOT_TOKEN` blank (OAuth mode). Don't set `LEGACY_SERVERS_WORKSPACE`
— the cloud registry starts clean.

## 8. Launch (app + HTTPS edge)

```bash
cd ~/devops-healer
docker compose --profile edge up -d --build
docker compose logs -f caddy      # watch it obtain the Let's Encrypt cert
docker compose logs -f app        # "⚡️ DevOps Healer is running (Socket Mode)"
```

Caddy needs DNS (step 3) resolving to this VM and ports 80/443 open (step 2) to
issue the certificate — give it a minute.

## 9. Point Slack at the stable URL

In api.slack.com/apps → your app:
- **OAuth & Permissions → Redirect URLs:** add
  `https://devops-healer.duckdns.org/slack/oauth_redirect`
- Reinstall each workspace via `https://devops-healer.duckdns.org/slack/install`

## 10. Verify

```bash
curl -s https://devops-healer.duckdns.org/healthz     # {"status":"ok",...}
```
Open `https://devops-healer.duckdns.org/` → branded landing + Add to Slack.
`https://devops-healer.duckdns.org/slack/install` is the Devpost "test access" URL.

---

## Gotchas (the reason deploys fail)

- **ARM "Out of host capacity"** — extremely common. Retry in another
  Availability Domain, or fall back to `E2.1.Micro` + swap (step 5).
- **Two firewalls** — opening the Security List is not enough; you *must* also fix
  the host iptables (step 2b) or 80/443 silently hang.
- **Cert won't issue** — DNS not pointing at the VM yet, or 80/443 not reachable.
  `docker compose logs caddy` tells you which.
- **Ephemeral IP changed** — reserve the public IP (step 1.3) so restarts keep the
  same address and DuckDNS stays valid.
- **1 GB RAM pressure** — Node + a per-workspace MCP child + Caddy can be tight;
  the swapfile (step 5) prevents OOM. Prefer the A1 shape if you can get it.
- **Redeploy after code changes:** `git pull` (or rsync again) then
  `docker compose --profile edge up -d --build`.
