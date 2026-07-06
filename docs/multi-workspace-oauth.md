# Multi-workspace OAuth — install DevOps Healer into N workspaces

DevOps Healer supports two auth modes, auto-detected from `.env`:

| Mode | When | How tokens work |
| --- | --- | --- |
| **Single-workspace** | `SLACK_BOT_TOKEN` set, OAuth vars blank | One bot token for one workspace. Simplest; fine for the *New Slack Agent* track. |
| **Multi-workspace OAuth** | `SLACK_CLIENT_ID` + `SLACK_CLIENT_SECRET` set | The app runs an install flow; each workspace that installs gets its own bot token, resolved per event. One running process serves all installs. Needed to install into 5 workspaces / list on the Marketplace. |

The switch is automatic: set both client credentials and the app enters OAuth
mode (and ignores `SLACK_BOT_TOKEN`).

## How it works

```
Workspace A ─┐                        ┌─ fetchInstallation(teamId=A) → bot token A
Workspace B ─┼─▶ /slack/install ─▶ OAuth ─▶ storeInstallation(...)   data/installations/team-*.json
   …         │                        └─ every inbound event resolves the token for its workspace
Workspace E ─┘
```

- `src/slack/installation-store.ts` — a file-backed `InstallationStore`. Each
  install is saved as `data/installations/{team-<id>|enterprise-<id>}.json`.
  Bolt calls `storeInstallation` after OAuth completes and `fetchInstallation` on
  every event to pick the right per-workspace token.
- `src/app.ts` — when OAuth is enabled, the Bolt `App` is built with
  `clientId/clientSecret/stateSecret/scopes/installationStore` instead of a
  static `token`, and starts an HTTP listener on `SLACK_OAUTH_PORT` for the
  install routes. The App Home dashboard captures each user's per-workspace
  client so the background monitor can refresh dashboards in every workspace.

Swap the file store for a database in production — the interface is identical
(Bolt also ships `FileInstallationStore` / `MemoryInstallationStore`).

## Step-by-step: install into 5 workspaces

1. **Slack app config → Basic Information** — copy the **Client ID** and **Client
   Secret**.
2. **`.env`:**
   ```bash
   SLACK_BOT_TOKEN=                 # leave blank in OAuth mode
   SLACK_CLIENT_ID=<your client id>
   SLACK_CLIENT_SECRET=<your client secret>
   SLACK_STATE_SECRET=$(openssl rand -hex 32)
   SLACK_APP_TOKEN=xapp-...         # still needed for Socket Mode events
   SLACK_SIGNING_SECRET=...
   SLACK_OAUTH_PORT=3000
   ```
3. **Expose the OAuth port publicly.** Slack must redirect back to a public
   HTTPS URL. For a hackathon, a tunnel works:
   ```bash
   ngrok http 3000     # or cloudflared tunnel --url http://localhost:3000
   ```
   Note the public URL, e.g. `https://abc123.ngrok.app`.
4. **Slack app config → OAuth & Permissions → Redirect URLs** — add
   `https://abc123.ngrok.app/slack/oauth_redirect` and save.
5. **Manage Distribution → Activate Public Distribution** — complete the
   checklist (no hardcoded tokens; the app has none in OAuth mode).
6. **Run it:** `npm run dev`. The console prints the install URL.
7. **Install into each workspace:** open
   `https://abc123.ngrok.app/slack/install` while signed into each of the 5
   workspaces (or share the link with each workspace's admin) and click
   **Allow**. Each install writes a file under `data/installations/`.
8. **Verify:** in each workspace, run `/devops help` or open the App Home tab.
   All 5 are served by the one running process.

> Free workspaces count toward the "5 active workspaces" requirement, but the
> Marketplace listing itself must be submitted from a **production** workspace,
> not a developer sandbox.

## Per-workspace isolation (implemented)

OAuth install, per-workspace token resolution, the App Home dashboard, **and the
infrastructure registry + MCP tools** are all multi-tenant. Servers added in one
workspace are invisible to every other workspace, end to end:

- **Registry** (`src/registry/store.ts`) is keyed by workspace: one file per
  workspace at `SERVERS_DIR/<team-id>.json` (mirrors `data/installations/`).
  Every store function takes a workspace key derived by
  `src/registry/workspace.ts` (`team-<id>` / `enterprise-<id>`).
- **Workspace id is threaded** from each Slack event (`context.teamId`) →
  `runAgent` / `callTool` → the MCP layer, and through the health monitor and
  App Home rendering.
- **One MCP child per workspace**: the agent spawns a stdio MCP server per
  workspace with `WORKSPACE_ID` in its env (`src/mcp/client.ts`). The
  registry-backed tools (`list_servers`, `run_playbook`, `server_status`) read
  that env var, so a request can only ever resolve servers in its own workspace
  — the model never supplies (or can spoof) the workspace id.
- **Health monitor** caches results per `(workspace, server)` and sweeps every
  workspace's registry.

### Migrating an existing single-registry install

Older versions stored everything in one global `data/servers.json`. Set
`LEGACY_SERVERS_WORKSPACE=team-<id>` and start the app once: the rows are moved
into that workspace's registry and the old file is renamed to `.migrated`. New
installs can leave it blank.

The Prometheus telemetry tools query by node_exporter instance label rather than
the registry, so they aren't a config-leak surface; a raw label passed directly
still resolves, by design.
