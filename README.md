# DevOps Healer

**An AI SRE that lives in Slack.** Install it once and it watches your servers,
raises incidents in the right channel, diagnoses them with live metrics, and runs
fixes — but only through an allow-listed playbook and an explicit human
confirmation. Multi-tenant, so every workspace's infrastructure stays isolated.

- **Reasoning:** Google **Gemini** via the **Vercel AI SDK** (`ai` + `@ai-sdk/google`)
- **Tools:** infrastructure capabilities exposed over an **MCP** server (Model Context Protocol)
- **Context:** live workspace context via Slack **Real-Time Search** (RTS)
- **Surfaces:** Slack **Assistant** panel, **App Home** dashboard, slash command, @mentions, DMs, shortcuts
- **Runtime:** **Bolt for JavaScript/TypeScript** over Socket Mode, multi-workspace OAuth

Built for the **Slack Agent Builder Challenge**. It uses all three eligible
technologies (MCP server integration, Real-Time Search, and Slack AI) and is
architected for the **Slack Agent for Organizations** track — multi-workspace
OAuth with strict per-workspace data isolation. See
[`SUBMISSION.md`](./SUBMISSION.md) for the submission dossier.

---

## Table of contents

- [Links](#links)
- [What it does](#what-it-does)
- [Architecture](#architecture)
- [Safety model](#safety-model)
- [Tech stack](#tech-stack)
- [Local setup](#local-setup)
- [Configuration](#configuration-env)
- [Using it in Slack](#using-it-in-slack)
- [Server auth methods](#server-auth-methods)
- [Monitoring & automations](#monitoring--automations)
- [Multi-workspace & isolation](#multi-workspace--isolation)
- [Deployment](#deployment)
- [Project structure](#project-structure)
- [Documentation index](#documentation-index)
- [Contact](#contact)

---

## Links

Public URLs the app serves (used in the Slack app config / Devpost submission):

| Field | URL |
| --- | --- |
| **Installation landing page** | https://devops-healer.duckdns.org/ |
| **Install (OAuth)** | https://devops-healer.duckdns.org/slack/install |
| **Privacy policy** | https://devops-healer.duckdns.org/privacy |
| **Support** | https://devops-healer.duckdns.org/support |
| **OAuth redirect** (registered in Slack, not opened manually) | https://devops-healer.duckdns.org/slack/oauth_redirect |

The landing, privacy, and support pages are served by the app itself
(`src/slack/http-routes.ts`), so they live on the same domain as the deployment
and stay in sync with it. (They resolve only while the deployment is running.)

- **Support email:** `sachiniyyappan@gmail.com`
- **GitHub:** https://github.com/cmd-sachin

---

## What it does

**Conversational SRE agent.** Ask in natural language from the Assistant panel, a
DM, an @mention, or `/devops`. The agent reads live Prometheus metrics and SSH
health before answering, and never invents numbers.

**Native Slack Assistant experience.** A first-class AI-app side panel (like
flagship Slack AI apps): a branded welcome + suggested starter prompts on thread
start, a live "is checking your infrastructure…" status while it works, and
thread-scoped replies rendered as proper markdown.

**App Home dashboard.** A per-workspace server registry with live SSH health —
reachability, uptime, 1-min load, and root-disk usage — refreshed by a background
monitor and re-published to your Home tab automatically. Add / check / edit /
remove servers, and configure monitoring, all from the Home tab.

**Proactive automation** (the "watches and acts" part):
- **Incident alerts** — on a state change (host down / recovered / high load /
  disk full) it posts a rich card to your chosen channel with **Diagnose** and
  **Acknowledge** buttons, plus a one-click read-only diagnostic where relevant.
- **Daily health digest** — a once-a-day fleet summary (up/down counts, busiest
  hosts, fullest disks) at a configurable hour.
- **Confirmation-gated remediation** — when a fix is warranted the agent proposes
  it as a **Confirm & run / Dismiss** card; only the human click executes it.

**Shortcuts.** A **Diagnose with DevOps Healer** message shortcut (investigate the
host referenced in any message) and a global **Check a server** shortcut.

**Multi-tenant.** Multi-workspace OAuth from one process, with every workspace's
registry, settings, health results, and MCP tools fully isolated.

---

## Architecture

Interactive diagram: [`docs/architecture.html`](./docs/architecture.html).

```
Slack surfaces
  Assistant panel · App Home · /devops · @mention & DM · incident alerts
        │  events over Socket Mode (no inbound ports)
        ▼
DevOps Healer app  (src/app.ts, Bolt)
  Socket Mode · multi-workspace OAuth · per-team router (teamId → workspace key)
        │  per-workspace request
        ▼
Agent core  (src/agent/core.ts)  — Gemini via the Vercel AI SDK
  reasons over tools · reads RTS workspace context · proposes, never auto-runs
        │  MCP tool calls over stdio
        ▼
MCP server — ONE child per workspace  (src/mcp/server.ts, WORKSPACE_ID-scoped)
  list_servers · server_status · query_prometheus · list_playbooks · run_playbook
        │
        ▼
Capabilities                         ── SAFETY GATE: mutating actions need Slack Confirm ──
  encrypted server registry · Prometheus/node_exporter · SSH playbook allow-list
        │  SSH — allow-listed commands only
        ▼
Managed infrastructure  (the customer's Linux hosts + node_exporter)
```

- **One MCP child per workspace**, spawned with `WORKSPACE_ID` in its env, so a
  tool call can only ever resolve servers in its own workspace — the model can't
  cross tenants.
- **Real-Time Search** (`assistant.search.context`) feeds recent workspace context
  into the agent so it can reason about "what was said in channels."

---

## Safety model

1. **Allow-list only.** The agent can run *only* the named playbooks in
   `src/health/playbooks.ts` (via `list_playbooks` / `run_playbook`) — never
   arbitrary shell. Arguments (systemd unit, port, container) are strictly
   validated, so nothing can be injected through a parameter.
2. **Read-only vs mutating.** Read-only playbooks (`uptime`, `disk_usage`,
   `memory`, `cpu_top`, `running_services`, `service_status`, `service_logs`,
   `who`, `listening_ports`, `port_check`, `docker_ps`, `docker_ps_all`,
   `docker_stats`, `docker_logs`) run freely to diagnose. Mutating ones
   (`restart_service`, `start_service`, `stop_service`, `docker_restart`) are
   **gated**.
3. **Human confirmation.** Under `REMEDIATION_DRY_RUN=true` (default), a mutating
   playbook the agent proposes only *simulates* — the app then renders a
   **Confirm & run** button, and only the click force-executes it. The agent has
   no way to bypass the gate (there is no `force` parameter in its tool schema).
4. **Secrets encrypted at rest.** Per-server passwords, pasted private keys, and
   the app's per-server bot keys are encrypted with `APP_SECRET` (AES-256-GCM)
   via `src/registry/crypto.ts`.
5. **Host-key verification.** SSH connections pin each host's key fingerprint on
   first use and refuse a later mismatch (trust-on-first-use), so a swapped or
   MITM'd host is rejected rather than silently trusted.
6. **Tenant isolation.** Servers, settings, and health results are scoped per
   workspace; data never crosses tenants.

---

## Tech stack

| Layer | Choice |
| --- | --- |
| Language / runtime | TypeScript, Node ≥ 20, ESM |
| Slack | `@slack/bolt` v4 (Socket Mode + OAuth), Block Kit, Assistant API |
| LLM | Google Gemini via `ai` + `@ai-sdk/google` |
| Tools protocol | `@modelcontextprotocol/sdk` (stdio MCP server) |
| SSH | `ssh2` (health probes + allow-listed playbooks) |
| Metrics | Prometheus HTTP API (+ a bundled mock for demos) |
| Validation | `zod` |
| Deploy | Docker + Docker Compose, Caddy (auto-HTTPS) |

---

## Local setup

```bash
npm install
cp .env.example .env    # then fill in the values (see Configuration)
npm run dev             # Bolt app (Socket Mode) + spawns the MCP server; tsx watch
```

Other scripts:

```bash
npm run build       # tsc -> dist/
npm start           # node dist/app.js (production)
npm run typecheck   # tsc --noEmit
npm run mcp         # run the MCP server standalone (test with any MCP client)
npm run mock:prom   # serve fake node_exporter metrics on :9090 (demo without real infra)
```

The Slack app is configured from [`manifest.json`](./manifest.json) — scopes, the
`/devops` command, the two shortcuts, the assistant view, Socket Mode, and event
subscriptions. Paste it into **api.slack.com/apps → your app → App Manifest**.

---

## Configuration (`.env`)

### Slack
| Var | Notes |
| --- | --- |
| `SLACK_SIGNING_SECRET` | **required** — App → Basic Information |
| `SLACK_APP_TOKEN` | `xapp-…`, scope `connections:write` (Socket Mode) |
| `SLACK_SOCKET_MODE` | `true` (default) |
| `SLACK_BOT_TOKEN` | `xoxb-…` — **single-workspace mode only** (leave blank for OAuth) |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | set both to enable **multi-workspace OAuth** |
| `SLACK_STATE_SECRET` | random string; required in OAuth mode (`openssl rand -hex 32`) |
| `SLACK_OAUTH_PORT` | HTTP port for `/healthz` + OAuth + landing/privacy/support (default `3000`) |
| `APP_BASE_URL` | public HTTPS base URL; enables the branded logo in App Home |
| `INSTALLATIONS_DIR` | per-workspace OAuth installs (default `data/installations`) |

### LLM
| Var | Notes |
| --- | --- |
| `GOOGLE_GENERATIVE_AI_API_KEY` | **required** — https://aistudio.google.com/apikey |
| `GEMINI_MODEL` | default `gemini-2.5-flash` |

### Infra, monitoring & safety
| Var | Notes |
| --- | --- |
| `PROMETHEUS_URL` | Prometheus base URL (default `http://localhost:9090`) |
| `REMEDIATION_DRY_RUN` | `true` (default) — mutating playbooks require a Confirm click |
| `RTS_ENABLED` | Real-Time Search toggle |
| `SERVERS_DIR` | per-workspace registries (default `data/servers`) |
| `SERVERS_FILE` / `LEGACY_SERVERS_WORKSPACE` | one-time migration of a pre-isolation `data/servers.json` |
| `SETTINGS_DIR` | per-workspace monitoring settings (default `data/settings`) |
| `IDENTITY_FILE` | the bot's generated SSH keypair (default `data/identity.json`) |
| `APP_SECRET` | encrypts server passwords/keys at rest (AES-256-GCM). Unset ⇒ plaintext + warning |
| `SSH_DEFAULT_USER` | default SSH user when a server row leaves it blank |
| `SSH_TIMEOUT_MS` | per-connection SSH timeout (default `10000`) |
| `HEALTH_MONITOR_ENABLED` | background monitor on/off (default `true`) |
| `HEALTH_CHECK_INTERVAL` | poll cadence in ms (default `60000`) |

**Auth mode is auto-detected:** set `SLACK_CLIENT_ID` + `SLACK_CLIENT_SECRET` and
the app runs in multi-workspace OAuth mode; otherwise it uses `SLACK_BOT_TOKEN`.

---

## Using it in Slack

- **Assistant panel** — open the app's assistant thread; pick a suggested prompt
  or ask anything. (Requires *Agents & Assistants* enabled on the app.)
- `/devops status <instance>` — health snapshot for a registered host
- `/devops why is web-2 slow?` — natural-language triage
- `@DevOps Healer summarize cluster health` — mention in any channel
- **DM** the bot directly
- **Message shortcut** → *Diagnose with DevOps Healer* (right-click any message)
- **Global shortcut** → *Check a server*

---

## Server auth methods

Add a server from **App Home → Add Server** and pick how the app authenticates SSH:

1. **Bot SSH key** (default, recommended) — the app generates a **unique ed25519
   keypair for that server** (the private key is encrypted at rest). After you
   add the server, click **Authorize access** on its row: the modal shows a
   one-line command that appends the bot's public key to the host's
   `~/.ssh/authorized_keys`. Run it on the host, then hit **Test access** to
   confirm the bot can log in. No private key ever leaves your server, and a
   leaked key exposes only that one host — not your whole fleet.
2. **Private key** — paste an OpenSSH private key (+ optional passphrase); stored
   encrypted at rest.
3. **Password** — stored encrypted at rest.

Every connection also **verifies the host key** (trust-on-first-use): the
fingerprint is pinned on the first successful connect, and a later mismatch
aborts the connection — so a swapped or MITM'd host is refused, not silently
trusted. Editing a server's host/IP clears its pin so the next connect re-pins.

This lets anyone self-serve any server they control — no VPN or pre-deployed key
required. Per-server bot keys live (encrypted) in each workspace's registry; the
global keypair at `IDENTITY_FILE` remains only as a fallback for legacy servers
added before per-server keys.

---

## Monitoring & automations

Configure from **App Home → Monitoring → Configure** (per workspace):

- **Alert channel** — where incident alerts and the digest are posted (invite the
  bot to it).
- **Incident alerts** — down / recovered / high-load / disk-full transitions,
  edge-triggered so a persistent problem alerts once, not every poll.
- **Daily digest** — on/off + the UTC hour to post.
- **Thresholds** — 1-min load average and root-disk % that count as "high".

The background monitor probes every server every `HEALTH_CHECK_INTERVAL` ms and
also powers the live Home dashboard.

---

## Multi-workspace & isolation

Setting `SLACK_CLIENT_ID` + `SLACK_CLIENT_SECRET` enables OAuth mode: the app
serves an install flow at `/slack/install` and resolves a per-workspace bot token
for every event, so **one process serves all installs**. Each workspace is keyed
`team-<id>` / `enterprise-<id>` and gets its own registry file, settings file, and
MCP child (`WORKSPACE_ID`-scoped) — nothing crosses tenants. Full guide:
[`docs/multi-workspace-oauth.md`](./docs/multi-workspace-oauth.md).

---

## Deployment

The app is packaged as Docker + `docker-compose.yml`. The `edge` profile adds a
**Caddy** service that terminates HTTPS (auto Let's Encrypt) via a free DuckDNS
hostname and reverse-proxies to the app — giving a stable public OAuth/install URL.

```bash
# on any public Linux VM, with .env filled in and APP_DOMAIN set to your DuckDNS host
docker compose --profile edge up -d --build
curl https://<your-host>.duckdns.org/healthz    # {"status":"ok",...}
```

> **Socket Mode = exactly ONE running instance.** Two instances share the app
> token and double-process every event, and in-memory monitor/state splits. Never
> run `npm run dev` locally while the deployment is up.

Cloud runbooks (pick one — same container everywhere):

| Host | Runbook | Cost |
| --- | --- | --- |
| **AWS EC2** (current deployment) | [`docs/deploy-ec2.md`](./docs/deploy-ec2.md) | Free tier 12 mo |
| **Google Cloud** e2-micro | [`docs/deploy-gcp.md`](./docs/deploy-gcp.md) | Always Free |
| **Oracle Cloud** Always Free | [`docs/deploy-oracle.md`](./docs/deploy-oracle.md) | Free |
| **Fly.io** | [`docs/deploy-fly.md`](./docs/deploy-fly.md) + `fly.toml` | ~$5/mo |
| Generic VM / systemd | [`docs/deploy.md`](./docs/deploy.md) | — |

After deploy: add `https://<host>/slack/oauth_redirect` to **OAuth & Permissions →
Redirect URLs**, then install via `https://<host>/slack/install`.

**Demo without real Prometheus:** `docker compose --profile demo up -d` runs a
bundled mock, or `npm run mock:prom` locally.

---

## Project structure

```
src/
  app.ts                     Bolt app: all Slack handlers, assistant, shortcuts,
                             alert dispatcher, digest scheduler, boot
  agent/
    core.ts                  Gemini + per-workspace MCP bridges (runAgent)
    prompts.ts               system prompt + RTS context wrapper
  mcp/
    server.ts, client.ts     stdio MCP server + the client that spawns it
    tools/                   servers, prometheus, exec (run_playbook), remediation
  health/
    monitor.ts               background SSH monitor + transition alerts
    ssh.ts                   SSH connection, checkServer probe, buildAuth (3 methods)
    playbooks.ts             the command allow-list + runPlaybook
  registry/
    store.ts                 per-workspace server registry
    settings.ts              per-workspace monitoring settings
    identity.ts              the bot's SSH keypair
    workspace.ts, crypto.ts  workspace keys + AES-256-GCM secrets
  slack/
    home.ts                  App Home dashboard + all modals
    assistant.ts             Assistant welcome + suggested prompts
    alerts.ts                incident cards + daily digest
    blockkit.ts              agent-answer rendering (markdown→mrkdwn), remediation card
    http-routes.ts           landing / privacy / support / logo / healthz
    installation-store.ts    file-backed OAuth installation store
    workspace-client.ts      per-workspace bot client for background jobs
    rts.ts                   Real-Time Search
docs/                        architecture + deployment + multi-workspace guides
Dockerfile, docker-compose.yml, Caddyfile, fly.toml, manifest.json
```

---

## Documentation index

| Doc | What |
| --- | --- |
| [`docs/architecture.html`](./docs/architecture.html) | Interactive architecture diagram |
| [`docs/multi-workspace-oauth.md`](./docs/multi-workspace-oauth.md) | Install into N workspaces + isolation design |
| [`docs/mnc-standards.md`](./docs/mnc-standards.md) | Enterprise-grade roadmap (shipped + planned) |
| [`docs/deploy-ec2.md`](./docs/deploy-ec2.md) · [`gcp`](./docs/deploy-gcp.md) · [`oracle`](./docs/deploy-oracle.md) · [`fly`](./docs/deploy-fly.md) · [`generic`](./docs/deploy.md) | Deployment runbooks |
| [`docs/marketplace-listing.md`](./docs/marketplace-listing.md) | Slack Marketplace listing copy |
| [`SUBMISSION.md`](./SUBMISSION.md) | Hackathon submission dossier |

---

## Contact

- **Support:** `sachiniyyappan@gmail.com`
- **GitHub:** https://github.com/cmd-sachin
