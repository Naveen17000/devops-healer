# DevOps Healer

A Slack-driven DevOps agent: monitoring + automated remediation in a conversational interface.

- **Reasoning:** Google **Gemini** via the **Vercel AI SDK** (`ai` + `@ai-sdk/google`)
- **Tools:** infrastructure capabilities exposed over **MCP** (Model Context Protocol)
- **Context:** live workspace context via Slack **Real-Time Search** (RTS)
- **UI:** Slack **Block Kit** + **Bolt for JavaScript/TypeScript**
- **Dashboard:** Slack **App Home** tab to add/configure servers and watch live SSH connectivity + uptime

Built for the **New Slack Agent** hackathon track — a new Slack agent that
automates DevOps workflows and surfaces intelligent infra insights inside Slack,
using all three eligible technologies (MCP server integration, Real-Time Search,
and Slack AI). It is also structured to qualify for the *Slack Agent for
Organizations* track once installed across multiple workspaces — see
[`SUBMISSION.md`](./SUBMISSION.md) for the submission dossier and the
multi-workspace install guide.

## How it fits together

```
Slack (slash cmd / @mention / DM)
        │
        ▼
   Bolt app (src/app.ts) ──RTS──▶ live workspace context
        │
        ▼
  Agent core (src/agent/core.ts)  ── Gemini decides which tools to call
        │
        ▼
   MCP server (src/mcp/server.ts) ── spawned over stdio
        ├── query_prometheus / server_status   (read-only telemetry)
        └── restart_service / scale_deployment / open_ticket   (remediation, gated)
```

Two safety rails on remediation:
1. **`REMEDIATION_DRY_RUN=true`** (default) — tools only *plan*, never execute.
2. The agent must get **explicit Slack confirmation** (a Confirm button) before any
   state-changing tool runs; clicking Confirm calls the tool deterministically.

## Setup

```bash
npm install
cp .env.example .env   # then fill in the values
```

Required `.env` values:

| Var | Where to get it |
| --- | --- |
| `SLACK_BOT_TOKEN` | App → Install App → Bot User OAuth Token (`xoxb-…`) |
| `SLACK_SIGNING_SECRET` | App → Basic Information → App Credentials |
| `SLACK_APP_TOKEN` | App → Basic Information → App-Level Tokens (`xapp-…`, scope `connections:write`) |
| `GOOGLE_GENERATIVE_AI_API_KEY` | https://aistudio.google.com/apikey |
| `PROMETHEUS_URL` | your Prometheus base URL |

The Slack app is configured from [`manifest.json`](./manifest.json) (scopes, the
`/devops` command, Socket Mode, event subscriptions).

## Run

```bash
npm run dev      # starts the Bolt app (Socket Mode) + spawns the MCP server
```

### Deploy on a VM

One command on any small/free Linux VM (Docker):

```bash
cp .env.example .env   # fill in tokens
docker compose up -d --build
curl localhost:3000/healthz   # {"status":"ok",...}
```

Full runbook (Docker + systemd, single- vs multi-workspace, OAuth tunnel/TLS,
post-deploy checklist): [`docs/deploy.md`](./docs/deploy.md).

### Auth modes

- **Single-workspace** (default): set `SLACK_BOT_TOKEN` and go — simplest, ideal
  for the *New Slack Agent* track.
- **Multi-workspace OAuth**: set `SLACK_CLIENT_ID` + `SLACK_CLIENT_SECRET` +
  `SLACK_STATE_SECRET` (leave `SLACK_BOT_TOKEN` blank). The app auto-detects
  OAuth mode, serves an install flow at `/slack/install`, and serves every
  workspace from one process — install it into the 5 workspaces required for the
  *Slack Agent for Organizations* track. Full guide:
  [`docs/multi-workspace-oauth.md`](./docs/multi-workspace-oauth.md).

### Server dashboard (App Home)

Open the app's **Home** tab in Slack to manage the servers it monitors:

- **➕ Add Server** — name, host/IP, SSH port, username, auth method, optional tags,
  and an optional Prometheus `instance` label. Each row shows live **SSH
  connectivity** (🟢/🔴), **uptime**, and load, refreshed by a background monitor
  and re-published to your Home tab automatically.
- **Check now / Edit / Remove** buttons per server.

The registry is stored in `SERVERS_FILE` (default `data/servers.json`) and is the
source of truth for `/devops status <name>` and the `list_servers` MCP tool.

**SSH auth model.** By default the app's host public key is assumed to be deployed
on the target, so it connects with just **username + host** using the SSH agent
(`SSH_AUTH_SOCK`) or a default key in `~/.ssh`. Servers that need a **password**
store it encrypted at rest with `APP_SECRET` (AES-256-GCM); without `APP_SECRET`
passwords fall back to plaintext and a warning is logged. The monitor cadence,
timeout, and default user are configured via the `HEALTH_*` / `SSH_*` env vars in
`.env.example`.

Then in Slack:

- `/devops status <instance>` — health snapshot for a host (accepts a registered name)
- `/devops why is server-2 slow?` — natural-language triage
- `@DevOps Healer summarize cluster health` — mention in any channel
- DM the bot directly

### Demo without real Prometheus

A zero-dependency mock Prometheus is included. In a second terminal:

```bash
npm run mock:prom   # serves fake node_exporter metrics on :9090
```

Leave `PROMETHEUS_URL=http://localhost:9090` (the default) and `/devops status server-1`
will return stable, plausible numbers — no real Prometheus needed.

Run the MCP server standalone (e.g. to test with another MCP client):

```bash
npm run mcp
```

## Notes / TODO

- **Server command execution is allowlist-only.** The agent can run only the
  named playbooks in `src/health/playbooks.ts` (via the `list_playbooks` /
  `run_playbook` MCP tools) — never arbitrary shell. Playbook arguments (e.g. a
  systemd unit name) are strictly validated, so nothing can be injected through a
  parameter. Read-only playbooks run freely — storage (`disk_usage`), memory
  (`memory`), performance (`cpu_top`, `uptime`), ports (`listening_ports`,
  `port_check`), services (`service_status`, `service_logs`, `running_services`),
  and Docker (`docker_ps`, `docker_ps_all`, `docker_stats`, `docker_logs`).
  Mutating ones (`restart_service`, `start_service`, `stop_service`,
  `docker_restart`) respect `REMEDIATION_DRY_RUN` and the confirmation rules in
  the system prompt. Extend capabilities by adding entries to `PLAYBOOKS`.
- **The `remediation.ts` tools are still stubbed** (`execute()` throws unless
  dry-run). They can be pointed at `runCommand`/`runPlaybook` in `src/health/`
  now that SSH execution exists.
- **Health check history is in-memory only** — results reset on restart. Persisting
  a `checks` history (and a standalone web view) are natural next steps.
- **RTS** uses `assistant.search.context`; confirm the method name + required scope
  for your app's AI-app configuration. Toggle with `RTS_ENABLED`.
- **Pinned versions:** `ai@^4` + `@ai-sdk/google@^1` (the MCP-client + `maxSteps`
  API this code uses). If you bump to `ai@5`, expect API changes in `core.ts`/`client.ts`.
- Add telemetry sources (CloudWatch/Datadog/Syslog) as new MCP tools — the agent
  picks them up automatically.
```
