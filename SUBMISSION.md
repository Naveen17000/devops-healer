# DevOps Healer — Hackathon Submission

**One line:** A Slack-native SRE agent that monitors your infrastructure, explains
what's wrong in plain English, and runs confirmation-gated remediation — all
inside Slack.

---

## Track

**Primary: New Slack Agent.** A brand-new Slack agent that automates DevOps
workflows, connects systems (Prometheus, SSH-managed servers, ticketing), and
surfaces intelligent insights inside Slack.

**Stretch: Slack Agent for Organizations.** The app is distribution-ready
(org-deployable manifest, per-workspace registry). To qualify for this track it
must be published to the Slack Marketplace and installed in **5 active
workspaces** — see [Multi-workspace install](#qualifying-for-organizations-5-workspaces)
below.

---

## Eligible technologies used — all three

The hackathon requires **at least one** of {Slack AI, MCP server integration,
Real-Time Search}. DevOps Healer uses **all three**:

| Technology | Where it lives | What it does |
| --- | --- | --- |
| **MCP server integration** | `src/mcp/server.ts`, `src/mcp/tools/*`, `src/mcp/client.ts` | A standalone MCP server exposes infra capabilities as 8 tools (`list_servers`, `query_prometheus`, `server_status`, `list_playbooks`, `run_playbook`, `restart_service`, `scale_deployment`, `open_ticket`). The agent — or any MCP client — discovers and calls them over the open protocol. |
| **Real-Time Search API** | `src/slack/rts.ts` | Before answering, the agent pulls fresh, in-workspace context via Slack's `assistant.search.context` so triage reflects what teammates just said in incident channels. Fails open (never blocks monitoring). |
| **Slack AI capabilities** | `src/app.ts`, `src/slack/*` | Bolt for JS/TS app: slash command (`/devops`), @mentions, assistant DM thread, Block Kit answers, interactive Confirm/Dismiss buttons, and an **App Home** dashboard to add servers and watch live SSH health. |

Reasoning is powered by **Google Gemini** via the **Vercel AI SDK**, which calls
the MCP tools in a multi-step loop.

---

## What it does

- **Ask in natural language:** `/devops why is server-2 slow?` — the agent reads
  live Prometheus metrics + SSH playbook output, then explains root cause with
  exact numbers.
- **Health at a glance:** `/devops status <server>` and an **App Home** dashboard
  showing per-server SSH connectivity (🟢/🔴), uptime, and load, auto-refreshed by
  a background monitor.
- **Safe remediation:** the agent can *propose* a fix (restart a unit, scale a
  deployment, open a ticket) but **never executes** a state-changing action
  without an explicit Slack **Confirm** click. Two rails: `REMEDIATION_DRY_RUN`
  (default on) and the confirmation gate.
- **Allowlist-only command execution:** the agent can run only the named,
  argument-validated playbooks in `src/health/playbooks.ts` over SSH — never
  arbitrary shell.

---

## 2-minute demo script (no real infrastructure needed)

A zero-dependency mock Prometheus ships with the repo, so the full read path
works without any real infra.

```bash
npm install
cp .env.example .env      # fill in Slack tokens + GOOGLE_GENERATIVE_AI_API_KEY

# Terminal 1 — fake node_exporter metrics on :9090
npm run mock:prom

# Terminal 2 — the Slack agent (Socket Mode; no public URL needed)
npm run dev
```

Then, in Slack:

1. **Open the App Home tab** → click **➕ Add Server** (e.g. `server-1`,
   host `localhost`). Watch the live SSH/uptime row render.
2. `/devops status server-1` → health snapshot grounded in real metric values.
3. `/devops why is server-2 slow?` → the agent queries Prometheus, reasons, and
   answers with before/after numbers.
4. `@DevOps Healer summarize cluster health` in any channel → cross-server summary.
5. Ask it to restart a service → it **proposes** and stops, showing a **Confirm**
   button. Nothing runs until you click.

**Prove the MCP layer independently** (great for judges):

```bash
npm run mcp        # standalone MCP server on stdio — connect any MCP client
```

---

## Architecture

```
Slack (slash cmd / @mention / DM / App Home)
        │
        ▼
   Bolt app (src/app.ts) ──RTS──▶ live workspace context (assistant.search.context)
        │
        ▼
  Agent core (src/agent/core.ts)  ── Gemini decides which MCP tools to call
        │
        ▼
   MCP server (src/mcp/server.ts) ── spawned over stdio
        ├── read-only: list_servers, query_prometheus, server_status, list_playbooks, run_playbook(read)
        └── gated:     restart_service, scale_deployment, open_ticket, run_playbook(mutating)
```

**Safety model:** [SSH is allowlist-only](./README.md) (validated playbooks, no
arbitrary shell); mutating actions require both dry-run-off **and** an explicit
Slack confirmation; per-server SSH passwords are encrypted at rest (AES-256-GCM)
when `APP_SECRET` is set.

---

## Qualifying for Organizations (5 workspaces)

The Organizations track additionally requires a **Slack Marketplace listing** and
**installation in 5 active production workspaces**. The app now ships with
**multi-workspace OAuth built in** — one running instance serves every install
(true multi-tenancy). Path to qualify:

1. **Switch to OAuth mode** — set `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, and
   `SLACK_STATE_SECRET` in `.env` (leave `SLACK_BOT_TOKEN` blank). The app
   auto-detects OAuth mode and serves an install flow at
   `http://localhost:3000/slack/install`. See [`docs/multi-workspace-oauth.md`](./docs/multi-workspace-oauth.md).
2. **Enable public distribution** — Slack app config → *Manage Distribution* →
   activate. Register your public redirect URL (`…/slack/oauth_redirect`). The
   manifest already sets `org_deploy_enabled: true`.
3. **Install into 5 workspaces** — open the install link once per workspace
   (free workspaces count). Each install is persisted by the file installation
   store (`data/installations/…`) with its own bot token; the single running
   process handles all 5.
4. **Submit to the Marketplace** — see the listing pack in
   [`docs/marketplace-listing.md`](./docs/marketplace-listing.md) (listing copy,
   scope justifications, privacy/support pointers).

**Multi-tenancy status:** OAuth install + per-workspace token resolution + the
App Home dashboard are fully multi-tenant. One known scope for full production
isolation: the **server registry and MCP layer are currently shared** across
workspaces (the agent's `list_servers` sees a global registry). Scoping infra
data per team is the documented next step before public Marketplace launch — see
[`docs/multi-workspace-oauth.md`](./docs/multi-workspace-oauth.md).

> Note: the primary **New Slack Agent** submission has **no** distribution
> requirement — the working agent + demo above is sufficient.

---

## Pre-submission checklist

- [x] New Slack agent, not a modified existing app
- [x] Uses ≥1 eligible technology (uses all 3: MCP, RTS, Slack AI)
- [x] Builds clean (`npm run build`, `npm run typecheck` — both pass)
- [x] MCP server boots and exposes tools (`npm run mcp`)
- [x] Demo works without real infra (`npm run mock:prom`)
- [x] Secrets git-ignored (`.env`, `data/` never committed)
- [x] Manifest defines scopes, slash command, events, App Home, Socket Mode
- [x] Multi-workspace OAuth wired in (auto-detected; single-workspace mode still works)
- [x] VM-deployable: Dockerfile + compose + systemd unit + `/healthz` (see [`docs/deploy.md`](./docs/deploy.md))
- [ ] Slack tokens + Gemini key filled into `.env` (per-judge / per-deploy)
- [ ] Recording of the demo flow attached to the submission
- [ ] *(Organizations only)* Public distribution on + installed in 5 workspaces + Marketplace listing submitted
- [ ] *(Organizations only)* Per-workspace infra-data isolation (documented next step)
