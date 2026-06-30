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
  SLACK_BOT_TOKEN: z.string().min(1, 'SLACK_BOT_TOKEN is required'),
  SLACK_SIGNING_SECRET: z.string().min(1, 'SLACK_SIGNING_SECRET is required'),
  SLACK_APP_TOKEN: z.string().optional(),
  SLACK_SOCKET_MODE: boolish(true),

  GOOGLE_GENERATIVE_AI_API_KEY: z
    .string()
    .min(1, 'GOOGLE_GENERATIVE_AI_API_KEY is required'),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),

  PROMETHEUS_URL: z.string().url().default('http://localhost:9090'),

  REMEDIATION_DRY_RUN: boolish(true),
  RTS_ENABLED: boolish(true),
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

if (env.SLACK_SOCKET_MODE && !env.SLACK_APP_TOKEN) {
  console.error(
    '\n✖ SLACK_SOCKET_MODE=true requires SLACK_APP_TOKEN (xapp-...).\n',
  );
  process.exit(1);
}

export const config = env;
export type Config = typeof env;
