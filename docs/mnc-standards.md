# DevOps Healer — enterprise ("MNC") Slack app standards

Benchmark: first-class Slack apps (Jira, Claude, and similar AI assistants). This
tracks what we've shipped and what remains to reach that bar.

## Phase 1 — shipped

| Area | What changed |
| --- | --- |
| **Markdown outputs** | Agent replies now render through Slack `markdown` blocks (standard GFM, translated by Slack) with paragraph-aware chunking, so headings, **bold**, lists, tables, fenced code and links render correctly instead of leaking raw syntax. `src/slack/blockkit.ts` |
| **Native Assistant** | The app is wired as a Slack AI assistant (`Assistant` from Bolt): a branded welcome + suggested starter prompts on thread start, a "thinking" status while the agent works, and thread-scoped replies. This is the Claude-style side-panel experience. `src/slack/assistant.ts`, `src/app.ts` |
| **Per-workspace isolation** | Server registry, health monitor, App Home, and MCP tools are all scoped per workspace (`team-<id>` / `enterprise-<id>`). One MCP child per workspace via `WORKSPACE_ID`. See `multi-workspace-oauth.md`. |
| **Branding** | Logo served over HTTP (`/logo.png`, `/icon.png`); App Home header and landing page use the mark and brand palette (blue `#0454bb`, green `#1aa564`, navy `#00102e`). Square app icon prepared at `app-icon.png` / `assets/icon-512.png`. |
| **App Home UX** | Emoji-free, status-word rows, greyed meta, `Check now` + `⋮` overflow (Edit/Remove), remove-confirmation modal, problems sorted to top. `src/slack/home.ts` |

### Required Slack-side config for the Assistant (one-time)

The code is live, but the assistant panel only appears once the app is configured
for it. On **api.slack.com/apps → your app**:

1. **Agents & Assistants** → enable the assistant.
2. **OAuth & Permissions** → confirm the `assistant:write` scope (already in the
   manifest); reinstall to each workspace so the new scope is granted.
3. **App Manifest** → the repo `manifest.json` already has `assistant_view`, the
   `assistant:write` scope, and the `assistant_thread_started` /
   `assistant_thread_context_changed` events — paste it in if you configure via UI.
4. **Basic Information → Display Information** → upload `app-icon.png` as the app
   icon, and set `APP_BASE_URL` (already pointed at the tunnel) so the Home header
   shows the logo.

Until then, `@mentions` and `/devops` work unchanged, and DMs fall back to the
plain message handler.

## Phase 2 — hardening (proposed)

- **Streaming replies** — swap the agent to `streamText` + Bolt `sayStream` so
  answers stream token-by-token like Claude.
- **Structured audit log** — JSON audit events (who ran which playbook, where,
  outcome) to a sink, not just stderr. Enterprise compliance need.
- **Rate-limit & retry** — centralized Slack Web API 429 handling / backoff.
- **Error boundaries** — user-facing ephemeral errors with a correlation id;
  never a silent failure.
- **Per-workspace settings** — dry-run toggle, allowed playbooks, and default SSH
  user configurable per workspace from the App Home.

## Phase 3 — platform polish (proposed)

- **Onboarding checklist** in App Home for first run (add a server → run a check).
- **Link unfurling** for host/incident references.
- **Enterprise Grid** admin surface (org-default config, per-team overrides).
- **Test suite** (unit + a Block Kit snapshot test) and CI.
- **Observability** — `/metrics` endpoint, request tracing.
