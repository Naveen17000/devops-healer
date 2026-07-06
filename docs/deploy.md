# Deploying DevOps Healer on a (free) VM

Runs on any small Linux VM — Oracle Cloud Always Free, GCP `e2-micro`, AWS
`t2.micro`, Fly.io, a $5 droplet, etc. Two paths: **Docker (recommended)** or
**systemd + Node**. Because the app uses Slack **Socket Mode**, inbound events
need **no public URL** — you only need one for the OAuth redirect if you go
multi-workspace.

## 0. What you need

- A VM with 1 vCPU / 512MB–1GB RAM and outbound internet.
- A Slack app created from [`manifest.json`](../manifest.json)
  (Slack → *Your Apps* → *Create New App* → *From a manifest*).
- A Google Gemini API key: <https://aistudio.google.com/apikey>.
- Tokens for your chosen auth mode (see below).

Pick an auth mode:

| Mode | Set in `.env` | Public URL needed? |
| --- | --- | --- |
| **Single-workspace** (simplest) | `SLACK_BOT_TOKEN` | No |
| **Multi-workspace OAuth** (5-workspace / Marketplace) | `SLACK_CLIENT_ID` + `SLACK_CLIENT_SECRET` + `SLACK_STATE_SECRET` | Yes — for `/slack/oauth_redirect` |

Both modes also need `SLACK_SIGNING_SECRET` and `SLACK_APP_TOKEN` (Socket Mode).

---

## Path A — Docker Compose (recommended)

```bash
# on the VM
git clone <your-repo> devops-healer && cd devops-healer
cp .env.example .env && nano .env        # fill in tokens (see table above)

docker compose up -d --build             # build + run, restarts automatically
```

Verify it's healthy:

```bash
docker compose ps                        # STATUS should show "healthy"
curl -s localhost:3000/healthz           # -> {"status":"ok",...}
docker compose logs -f app               # follow logs
```

Data (server registry + OAuth installations) persists in the `healer-data`
volume across `docker compose up/down` and rebuilds.

**Live demo without real infra** — run the bundled mock Prometheus:

```bash
# set PROMETHEUS_URL=http://mock-prom:9090 in .env first, then:
docker compose --profile demo up -d --build
```

Update to a new version:

```bash
git pull && docker compose up -d --build
```

---

## Path B — systemd + Node (no Docker)

```bash
# install Node 20+ (nodesource) if not present
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash - && sudo apt-get install -y nodejs

sudo useradd --system --home /opt/devops-healer --shell /usr/sbin/nologin devops-healer
sudo git clone <your-repo> /opt/devops-healer && cd /opt/devops-healer
sudo cp .env.example .env && sudo nano .env          # fill in tokens
sudo -u devops-healer npm ci
sudo -u devops-healer npm run build
sudo chown -R devops-healer:devops-healer /opt/devops-healer

sudo cp deploy/devops-healer.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now devops-healer

systemctl status devops-healer          # active (running)
curl -s localhost:3000/healthz          # -> {"status":"ok",...}
journalctl -u devops-healer -f          # follow logs
```

---

## Exposing the OAuth redirect (multi-workspace only)

Slack requires an **HTTPS** redirect URL. Two easy options:

**Quick tunnel (fastest, no domain)** — with Docker:

```bash
docker compose --profile tunnel up -d
docker compose logs tunnel               # copy the https://<random>.trycloudflare.com URL
```

Then in your Slack app: *OAuth & Permissions → Redirect URLs* → add
`https://<random>.trycloudflare.com/slack/oauth_redirect` → **Save**, and
*Manage Distribution → Activate Public Distribution*.

**Reverse proxy + domain (stable)** — point a domain at the VM and put Caddy in
front (auto-TLS):

```
yourhost.example.com {
    reverse_proxy localhost:3000
}
```

Redirect URL becomes `https://yourhost.example.com/slack/oauth_redirect`.

Full multi-workspace walkthrough: [`multi-workspace-oauth.md`](./multi-workspace-oauth.md).

---

## Integrating a workspace

- **Single-workspace:** install the app to your workspace from the Slack app
  config (*Install App*), put the bot token in `.env`, restart. Then invite the
  bot to a channel or DM it.
- **Multi-workspace:** browse to `https://<your-public-url>/slack/install` (or
  the landing page at `/`) and click **Add to Slack** — one click per workspace.

Sanity check inside Slack: `/devops help`, open the **Home** tab, then
`/devops status <server>`.

---

## Post-deploy checklist

- [ ] `curl localhost:3000/healthz` returns `{"status":"ok"}`
- [ ] `docker compose ps` shows `healthy` (or `systemctl status` shows active)
- [ ] `/devops help` responds in Slack
- [ ] App Home tab renders the dashboard
- [ ] `.env` is present on the VM and **not** committed (it's git-ignored)
- [ ] Data volume / `data/` dir persists across a restart
- [ ] *(multi-workspace)* redirect URL registered + public distribution active
