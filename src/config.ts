import 'dotenv/config';
import { z } from 'zod';

/**
 * Central, validated configuration. Fails fast at startup if required
 * secrets are missing so we never half-boot with a broken Slack/LLM client.
 */
const boolish = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined ? def : v.toLowerCase() === 'true'));

const schema = z.object({
  // Single-workspace mode: a bot token installed into one workspace. Optional
  // because multi-workspace OAuth mode resolves per-workspace tokens instead.
  SLACK_BOT_TOKEN: z.string().optional(),
  SLACK_SIGNING_SECRET: z.string().min(1, 'SLACK_SIGNING_SECRET is required'),
  SLACK_APP_TOKEN: z.string().optional(),
  SLACK_SOCKET_MODE: boolish(true),

  // --- Multi-workspace OAuth (Slack Marketplace distribution) ---
  // Presence of BOTH client id + secret switches the app into OAuth mode: it
  // serves an install flow and resolves a per-workspace bot token for every
  // event via the installation store. Leave blank for single-workspace mode.
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  // Signs the OAuth `state` parameter (CSRF protection during install).
  SLACK_STATE_SECRET: z.string().optional(),
  // HTTP port for the OAuth install routes (/slack/install, /slack/oauth_redirect).
  SLACK_OAUTH_PORT: z.coerce.number().int().positive().default(3000),
  // Public HTTPS base URL of this app (e.g. the tunnel/ingress). Used to build
  // absolute URLs for served brand assets (logo) referenced from Block Kit
  // image elements, which require a public URL. Optional; branding degrades
  // gracefully to text when unset.
  APP_BASE_URL: z.string().url().optional(),
  // Directory where per-workspace installations are persisted.
  INSTALLATIONS_DIR: z.string().default('data/installations'),

  GOOGLE_GENERATIVE_AI_API_KEY: z
    .string()
    .min(1, 'GOOGLE_GENERATIVE_AI_API_KEY is required'),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),

  PROMETHEUS_URL: z.string().url().default('http://localhost:9090'),

  REMEDIATION_DRY_RUN: boolish(true),
  RTS_ENABLED: boolish(true),

  // --- Server registry + SSH health monitoring ---
  // Directory holding one JSON registry per workspace: `<key>.json`, keyed the
  // same way as installations (team-<id> / enterprise-<id>). This is the
  // isolation boundary — servers in one workspace are invisible to another.
  SERVERS_DIR: z.string().default('data/servers'),
  // Legacy single-file registry (pre per-workspace isolation). If this file
  // exists and SERVERS_DIR has no entry for LEGACY_SERVERS_WORKSPACE yet, its
  // rows are migrated into that workspace once on startup.
  SERVERS_FILE: z.string().default('data/servers.json'),
  // Workspace key that inherits the legacy global registry on first run.
  LEGACY_SERVERS_WORKSPACE: z.string().optional(),
  // Per-workspace monitoring settings (alert channel, thresholds, digest).
  SETTINGS_DIR: z.string().default('data/settings'),
  // The app's own SSH identity (ed25519). Generated on first use; its public key
  // is shown in the dashboard so users can authorize the bot on their servers.
  IDENTITY_FILE: z.string().default('data/identity.json'),
  // Secret used to encrypt per-server passwords at rest (AES-256-GCM). If unset,
  // passwords are stored in plaintext and a warning is logged.
  APP_SECRET: z.string().optional(),
  // Default SSH username applied when a server row leaves it blank.
  SSH_DEFAULT_USER: z.string().optional(),
  // Per-connection SSH timeout in milliseconds.
  SSH_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  // Background health monitor: poll every server on this cadence.
  HEALTH_MONITOR_ENABLED: boolish(true),
  HEALTH_CHECK_INTERVAL: z.coerce.number().int().positive().default(60_000),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
    .join('\n');
  console.error(`\n✖ Invalid configuration:\n${issues}\n`);
  console.error('Copy .env.example to .env and fill in the values.\n');
  process.exit(1);
}

const env = parsed.data;

// OAuth (multi-workspace) mode is enabled when both client credentials are set.
const SLACK_OAUTH_ENABLED = Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET);

if (env.SLACK_SOCKET_MODE && !env.SLACK_APP_TOKEN) {
  console.error(
    '\n✖ SLACK_SOCKET_MODE=true requires SLACK_APP_TOKEN (xapp-...).\n',
  );
  process.exit(1);
}

if (SLACK_OAUTH_ENABLED) {
  // OAuth mode: no static bot token; tokens are resolved per workspace. We do
  // need a state secret to sign the install flow.
  if (!env.SLACK_STATE_SECRET) {
    console.error(
      '\n✖ Multi-workspace OAuth requires SLACK_STATE_SECRET (any random string).\n' +
        '  Generate one with: openssl rand -hex 32\n',
    );
    process.exit(1);
  }
} else if (!env.SLACK_BOT_TOKEN) {
  // Single-workspace mode needs a bot token to talk to Slack.
  console.error(
    '\n✖ Set SLACK_BOT_TOKEN (xoxb-...) for single-workspace mode,\n' +
      '  or SLACK_CLIENT_ID + SLACK_CLIENT_SECRET (+ SLACK_STATE_SECRET) for\n' +
      '  multi-workspace OAuth. See .env.example.\n',
  );
  process.exit(1);
}

export const config = { ...env, SLACK_OAUTH_ENABLED };
export type Config = typeof config;
