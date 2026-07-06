# Slack Marketplace listing pack — DevOps Healer

Everything needed to submit DevOps Healer to the Slack Marketplace for the
*Slack Agent for Organizations* track. Copy each field into the App Directory
submission form. Marketplace review also requires the app be **installed in 5
active workspaces** and deployed to a **production** workspace (not a dev sandbox).

---

## Listing copy

**Name:** DevOps Healer

**Short description (≤ 140 chars):**
Monitoring, alerting, and confirmation-gated remediation for your infrastructure — inside Slack.

**Long description:**
DevOps Healer unifies metrics and logs into a conversational Slack interface. It
summarizes server and container health on demand, alerts incident channels on
events (OOM, crashes, high load), and runs confirmation-gated remediation
playbooks (restart, scale, open a ticket) to reduce MTTR. Ask it "why is
server-2 slow?" and it reads live Prometheus metrics and SSH playbook output,
then explains the root cause with exact numbers. Reasoning is powered by Gemini;
infrastructure actions are exposed as MCP tools; live workspace context is pulled
via Real-Time Search. Every state-changing action requires an explicit in-Slack
confirmation, and command execution is restricted to a validated playbook
allowlist — never arbitrary shell.

**Category:** Developer Tools / Analytics / IT Operations

---

## How users interact

- `/devops status <server>` — health snapshot for a host
- `/devops <natural language>` — e.g. "why is server-2 slow?"
- `@DevOps Healer …` in any channel, or DM the bot
- **App Home** dashboard — add/configure servers, watch live SSH health

---

## OAuth scopes & justification

Requested bot scopes (from `manifest.json`) and why each is needed:

| Scope | Why |
| --- | --- |
| `commands` | Register and receive the `/devops` slash command. |
| `chat:write` | Post health snapshots, incident alerts, and remediation proposals. |
| `app_mentions:read` | Respond when a user @mentions the agent in a channel. |
| `im:history` | Read the user's DMs to the bot to answer follow-ups in the assistant thread. |
| `im:write` | Open/continue a DM thread with the user. |
| `channels:history` | Read recent public-channel messages the agent replies within (threaded context). |
| `groups:history` | Same as above for private channels the app is invited to. |
| `users:read` | Resolve user IDs to names for readable audit/attribution. |

**Real-Time Search / Assistant:** the app calls `assistant.search.context` to pull
in-workspace context. Enable the app as an AI app/assistant and grant the
associated scope in the Slack app config; the call fails open if unavailable.

**No `chat:write.public`, no `files:*`, no admin scopes** — least privilege.

---

## Data handling / privacy (for the review form)

- **What data is accessed:** message text in channels the app is invited to and in
  DMs with the bot (for context + answering); infra metrics from the customer's
  own Prometheus; SSH command output from the customer's own servers.
- **Where it goes:** prompts (including any RTS context) are sent to Google Gemini
  for reasoning. No message content is sold or shared with third parties beyond
  the LLM provider used to generate responses.
- **Storage:** the server registry (`data/servers.json`) holds host connection
  details; SSH passwords are encrypted at rest with AES-256-GCM (`APP_SECRET`).
  Health-check results are in-memory only.
- **Secrets:** Slack tokens and API keys live in environment variables, never in
  the repo (`.env` is git-ignored).

Provide these on the listing:
- **Privacy policy URL:** _<host a privacy policy and link it here>_
- **Support URL / email:** _<support contact>_
- **Terms of service URL:** _<if required>_

---

## Distribution setup

1. Slack app config → **Manage Distribution** → activate **Public Distribution**
   (checklist: redirect URLs, no hardcoded tokens/IDs).
2. Manifest already sets `org_deploy_enabled: true` (Enterprise Grid org-wide
   deploy) and `socket_mode_enabled: true`.
3. **Multi-tenant OAuth is built in** — set `SLACK_CLIENT_ID` /
   `SLACK_CLIENT_SECRET` / `SLACK_STATE_SECRET` and one running instance serves
   all installs via the file installation store. Register the
   `…/slack/oauth_redirect` URL. Full steps in
   [`multi-workspace-oauth.md`](./multi-workspace-oauth.md).
4. **Before public launch:** scope the infra registry per workspace (documented
   in `multi-workspace-oauth.md` → *Known limitation*).

---

## Assets to prepare

- [ ] App icon (512×512 PNG, transparent-safe on `#1a1d21`)
- [ ] 1–3 screenshots (App Home dashboard, a `/devops` answer, a Confirm prompt)
- [ ] 30–90s demo video
- [ ] Privacy policy + support pages live at public URLs
