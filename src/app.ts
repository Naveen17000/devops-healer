import bolt from '@slack/bolt';
import type { WebClient } from '@slack/web-api';
import { config } from './config.js';
import { runAgent, callTool, shutdownAgent } from './agent/core.js';
import { searchWorkspaceContext } from './slack/rts.js';
import { answerBlocks } from './slack/blockkit.js';

const { App, LogLevel } = bolt;

const app = new App({
  token: config.SLACK_BOT_TOKEN,
  signingSecret: config.SLACK_SIGNING_SECRET,
  socketMode: config.SLACK_SOCKET_MODE,
  appToken: config.SLACK_APP_TOKEN,
  logLevel: LogLevel.INFO,
});

const HELP = [
  '*DevOps Healer* — monitoring + remediation in Slack.',
  '',
  '• `/devops status <instance>` — health snapshot for a host',
  '• `/devops <anything>` — ask in natural language, e.g. "why is server-2 slow?"',
  '• Mention me or DM me to chat. I read live metrics before answering.',
  '',
  'I never run a state-changing action without your explicit confirmation.',
].join('\n');

/**
 * Shared pipeline: pull live workspace context via RTS, run the Gemini agent
 * over the MCP tools, return Block Kit blocks. Errors degrade to a readable
 * message rather than a silent failure.
 */
async function answer(userText: string, client: WebClient) {
  try {
    const workspaceContext = await searchWorkspaceContext(client, userText);
    const result = await runAgent({ userText, workspaceContext });
    if (result.steps.length) {
      console.error('[audit] tools used:', JSON.stringify(result.steps));
    }
    return answerBlocks(result.text || '_(no response)_');
  } catch (err) {
    console.error('[agent] error:', err);
    return answerBlocks(`:x: Sorry — I hit an error: ${(err as Error).message}`);
  }
}

// --- Slash command -----------------------------------------------------------
app.command('/devops', async ({ command, ack, respond, client }) => {
  await ack();
  const text = command.text.trim();
  if (!text || text === 'help') {
    await respond({ blocks: answerBlocks(HELP) });
    return;
  }
  await respond({ blocks: await answer(text, client) });
});

// --- @mention ----------------------------------------------------------------
app.event('app_mention', async ({ event, client, say }) => {
  const text = event.text.replace(/<@[^>]+>/g, '').trim();
  const blocks = await answer(text || 'help', client);
  await say({ blocks, thread_ts: event.thread_ts ?? event.ts });
});

// --- Direct messages ---------------------------------------------------------
app.message(async ({ message, client, say }) => {
  // Only handle plain user DMs; ignore edits, joins, bot echoes, etc.
  if (message.subtype || message.channel_type !== 'im') return;
  const text = (message as { text?: string }).text?.trim();
  if (!text) return;
  await say({ blocks: await answer(text, client) });
});

// --- Remediation confirm / dismiss ------------------------------------------
app.action('remediation_confirm', async ({ ack, body, respond }) => {
  await ack();
  const value = (body as { actions: { value: string }[] }).actions[0].value;
  let payload: { tool: string; args: Record<string, unknown>; title?: string };
  try {
    payload = JSON.parse(value);
  } catch {
    await respond({ text: ':x: Could not parse the remediation payload.' });
    return;
  }
  try {
    const result = await callTool(payload.tool, payload.args);
    await respond({
      blocks: answerBlocks(
        `:white_check_mark: *Ran ${payload.title ?? payload.tool}*\n\`\`\`${result}\`\`\``,
      ),
    });
  } catch (err) {
    await respond({ text: `:x: Action failed: ${(err as Error).message}` });
  }
});

app.action('remediation_dismiss', async ({ ack, respond }) => {
  await ack();
  await respond({ text: ':wave: Dismissed — no action taken.' });
});

// --- Incident buttons --------------------------------------------------------
app.action('incident_ack', async ({ ack, respond }) => {
  await ack();
  await respond({ text: ':eyes: Acknowledged.' });
});

app.action('incident_diagnose', async ({ ack, body, respond, client }) => {
  await ack();
  const system = (body as { actions: { value: string }[] }).actions[0].value;
  await respond({ blocks: await answer(`Diagnose the health of ${system} and explain likely causes.`, client) });
});

// --- Boot --------------------------------------------------------------------
(async () => {
  await app.start();
  console.error('⚡️ DevOps Healer is running' + (config.SLACK_SOCKET_MODE ? ' (Socket Mode)' : ''));
})();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await shutdownAgent().catch(() => {});
    process.exit(0);
  });
}
