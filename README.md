# DevOps Healer

A Slack-driven DevOps agent: monitoring + automated remediation in a conversational interface.

- **Reasoning:** Google **Gemini** via the **Vercel AI SDK** (`ai` + `@ai-sdk/google`)
- **Tools:** infrastructure capabilities exposed over **MCP** (Model Context Protocol)
- **Context:** live workspace context via Slack **Real-Time Search** (RTS)
- **UI:** Slack **Block Kit** + **Bolt for JavaScript/TypeScript**

Built for the *Slack Agent for Organizations* hackathon track.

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

Then in Slack:

- `/devops status <instance>` — health snapshot for a host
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

- **Remediation execution is stubbed** (`src/mcp/tools/remediation.ts`). Wire SSH
  (`ssh2`) and/or `@kubernetes/client-node` in `execute()` before disarming dry-run.
- **RTS** uses `assistant.search.context`; confirm the method name + required scope
  for your app's AI-app configuration. Toggle with `RTS_ENABLED`.
- **Pinned versions:** `ai@^4` + `@ai-sdk/google@^1` (the MCP-client + `maxSteps`
  API this code uses). If you bump to `ai@5`, expect API changes in `core.ts`/`client.ts`.
- Add telemetry sources (CloudWatch/Datadog/Syslog) as new MCP tools — the agent
  picks them up automatically.
```
