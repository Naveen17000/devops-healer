# Deploy to Fly.io — stable judging URL

Goal: an always-on `https://<app>.fly.dev` that judges can install and use for the
whole judging window (Jul 14 – Aug 6). Replaces the ephemeral cloudflared tunnel.

## 0. One-time setup

```bash
# Install the CLI (Linux)
curl -L https://fly.io/install.sh | sh
export PATH="$HOME/.fly/bin:$PATH"

# Sign in (opens a browser)
fly auth login
```

## 1. Create the app (no deploy yet)

```bash
cd ~/Desktop/devops-healer
# Uses fly.toml. If the name "devops-healer" is taken, pass a unique one:
fly apps create devops-healer            # or: fly apps create devops-healer-<you>
# If you changed the name, update `app = ` in fly.toml to match.

# Persistent volume for data/ (installations + per-workspace registries)
fly volumes create healer_data --region bom --size 1 --yes
```

## 2. Set secrets (config → env vars in the container)

Copy from your local `.env`. One command (fill the values):

```bash
fly secrets set \
  SLACK_SIGNING_SECRET="…" \
  SLACK_APP_TOKEN="xapp-…" \
  SLACK_SOCKET_MODE="true" \
  SLACK_CLIENT_ID="11458822441621.11460153966150" \
  SLACK_CLIENT_SECRET="…" \
  SLACK_STATE_SECRET="ebfbe37596c8f833b55652cbf313b707ee49b6e78fbc31b4e9d177730f0dba34" \
  GOOGLE_GENERATIVE_AI_API_KEY="…" \
  GEMINI_MODEL="gemini-2.5-flash" \
  APP_SECRET="…" \
  SSH_DEFAULT_USER="root" \
  REMEDIATION_DRY_RUN="true" \
  RTS_ENABLED="false"
```

Leave `SLACK_BOT_TOKEN` unset (OAuth mode). Don't set `LEGACY_SERVERS_WORKSPACE`
in the cloud — the volume starts clean, so there's nothing to migrate.

## 3. First deploy + pin to one machine

```bash
fly deploy
# Socket Mode = exactly one instance. Ensure no HA second machine slipped in:
fly scale count 1
fly status          # confirm a single machine, health check passing
```

## 4. Wire the public URL

```bash
# Now the hostname is known — point the app's asset/branding + OAuth at it:
fly secrets set APP_BASE_URL="https://<app>.fly.dev"
```

Then in the Slack app config (api.slack.com/apps → your app):
- **OAuth & Permissions → Redirect URLs**: add `https://<app>.fly.dev/slack/oauth_redirect`
- Reinstall to each workspace via `https://<app>.fly.dev/slack/install`

## 5. Verify

```bash
curl -s https://<app>.fly.dev/healthz          # {"status":"ok",...}
open https://<app>.fly.dev/                     # branded landing + Add to Slack
fly logs                                        # watch events / installs
```

The install URL `https://<app>.fly.dev/slack/install` is what goes in the Devpost
submission's "test access" field.

## Notes
- **Never scale >1** (`fly scale count 1`). Multiple machines double-process Slack
  events and split in-memory state.
- Redeploys are zero-config: `fly deploy` after any code change.
- Logs: `fly logs`. Shell: `fly ssh console`. Restart: `fly apps restart <app>`.
