import bolt from '@slack/bolt';
import type { WebClient } from '@slack/web-api';
import { config } from './config.js';
import { runAgent, callTool, shutdownAgent } from './agent/core.js';
import { searchWorkspaceContext } from './slack/rts.js';
import { answerBlocks } from './slack/blockkit.js';
import {
  HOME_ACTIONS,
  SERVER_MODAL_CALLBACK,
  buildServerModal,
  parseServerModal,
  publishHome,
} from './slack/home.js';
import {
  addServer,
  getServer,
  removeServer,
  updateServer,
} from './registry/store.js';
import {
  checkAll,
  checkNow,
  onUpdate,
  startMonitor,
  stopMonitor,
} from './health/monitor.js';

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

/** A Slack message payload: Block Kit blocks plus a plain-text fallback. */
type Reply = { blocks: ReturnType<typeof answerBlocks>; text: string };

/** Build a message with a `text` fallback (used for notifications / screen readers). */
function reply(markdown: string): Reply {
  // Slack's top-level `text` is shown where blocks can't render; keep it short.
  const flat = markdown.replace(/\s+/g, ' ').trim().slice(0, 200);
  return { blocks: answerBlocks(markdown), text: flat || 'DevOps Healer' };
}

/**
 * Shared pipeline: pull live workspace context via RTS, run the Gemini agent
 * over the MCP tools, return a Slack reply (blocks + text fallback). Errors
 * degrade to a readable message rather than a silent failure.
 */
async function answer(userText: string, client: WebClient): Promise<Reply> {
  try {
    const workspaceContext = await searchWorkspaceContext(client, userText);
    const result = await runAgent({ userText, workspaceContext });
    if (result.steps.length) {
      console.error('[audit] tools used:', JSON.stringify(result.steps));
    }
    return reply(result.text || '_(no response)_');
  } catch (err) {
    console.error('[agent] error:', err);
    return reply(`:x: Sorry — I hit an error: ${(err as Error).message}`);
  }
}

// --- Slash command -----------------------------------------------------------
app.command('/devops', async ({ command, ack, respond, client }) => {
  await ack();
  const text = command.text.trim();
  if (!text || text === 'help') {
    await respond(reply(HELP));
    return;
  }
  await respond(await answer(text, client));
});

// --- @mention ----------------------------------------------------------------
app.event('app_mention', async ({ event, client, say }) => {
  console.error(
    `[msg] app_mention channel=${event.channel} thread_ts=${event.thread_ts ?? 'none'}`,
  );
  const text = event.text.replace(/<@[^>]+>/g, '').trim();
  const res = await answer(text || 'help', client);
  // Reply in-channel; only stay in a thread if the mention was itself threaded.
  await say(event.thread_ts ? { ...res, thread_ts: event.thread_ts } : res);
});

// --- Direct messages ---------------------------------------------------------
app.message(async ({ message, client, say }) => {
  console.error(
    `[msg] message subtype=${(message as { subtype?: string }).subtype ?? 'none'} ` +
      `channel_type=${(message as { channel_type?: string }).channel_type} ` +
      `thread_ts=${(message as { thread_ts?: string }).thread_ts ?? 'none'}`,
  );
  // Only handle plain user DMs; ignore edits, joins, bot echoes, etc.
  if (message.subtype || message.channel_type !== 'im') return;
  const text = (message as { text?: string }).text?.trim();
  if (!text) return;
  const res = await answer(text, client);
  // Slack renders this app's DM as an assistant (Chat/History) thread. Reply
  // INTO the incoming thread so the answer shows in the Chat pane the user is
  // reading, instead of posting as a new top-level thread in History.
  const m = message as { ts: string; thread_ts?: string };
  await say({ ...res, thread_ts: m.thread_ts ?? m.ts });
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
    await respond(
      reply(`:white_check_mark: *Ran ${payload.title ?? payload.tool}*\n\`\`\`${result}\`\`\``),
    );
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
  await respond(await answer(`Diagnose the health of ${system} and explain likely causes.`, client));
});

// --- App Home dashboard: server registry + SSH health -----------------------

// Users who have opened the Home tab this session; we re-publish to them when
// the monitor produces fresh results so the dashboard updates on its own.
const homeUsers = new Set<string>();

app.event('app_home_opened', async ({ event, client }) => {
  console.error(`[home] app_home_opened tab=${event.tab} user=${event.user}`);
  // Publish for the Home tab. Some clients send tab=undefined; only the
  // explicit 'messages' tab should be skipped.
  if (event.tab === 'messages') return;
  homeUsers.add(event.user);
  await publishHome(client, event.user);
  console.error(`[home] published dashboard for ${event.user}`);
});

// Re-render every open Home tab whenever health results change.
onUpdate(() => {
  for (const userId of homeUsers) {
    void publishHome(app.client, userId);
  }
});

// Open the Add Server modal.
app.action(HOME_ACTIONS.add, async ({ ack, body, client }) => {
  await ack();
  await client.views.open({
    trigger_id: (body as { trigger_id: string }).trigger_id,
    view: buildServerModal(),
  });
});

// Open the Edit modal pre-filled for the chosen server.
app.action(HOME_ACTIONS.edit, async ({ ack, body, client }) => {
  await ack();
  const id = (body as { actions: { value: string }[] }).actions[0].value;
  const server = getServer(id);
  if (!server) return;
  await client.views.open({
    trigger_id: (body as { trigger_id: string }).trigger_id,
    view: buildServerModal(server),
  });
});

// Re-check one server immediately.
app.action(HOME_ACTIONS.check, async ({ ack, body }) => {
  await ack();
  const id = (body as { actions: { value: string }[] }).actions[0].value;
  const server = getServer(id);
  if (server) await checkNow(server); // onUpdate() re-publishes the home view
});

// Remove a server (button carries a confirm dialog).
app.action(HOME_ACTIONS.remove, async ({ ack, body, client }) => {
  await ack();
  const id = (body as { actions: { value: string }[] }).actions[0].value;
  removeServer(id);
  await publishHome(client, (body as { user: { id: string } }).user.id);
});

// Manual full refresh.
app.action(HOME_ACTIONS.refresh, async ({ ack, body, client }) => {
  await ack();
  await checkAll(); // onUpdate() re-publishes, but publish once now for responsiveness
  await publishHome(client, (body as { user: { id: string } }).user.id);
});

// Add/Edit modal submitted.
app.view(SERVER_MODAL_CALLBACK, async ({ ack, body, view, client }) => {
  const { id, input } = parseServerModal(view);

  const errors: Record<string, string> = {};
  if (!input.name) errors.f_name = 'Name is required.';
  if (!input.host) errors.f_host = 'Host / IP is required.';
  if (input.authMethod === 'password' && !input.password && !id) {
    errors.f_password = 'Password is required for password auth.';
  }
  if (Object.keys(errors).length) {
    await ack({ response_action: 'errors', errors });
    return;
  }

  await ack();
  let saved;
  try {
    saved = id ? updateServer(id, input) : addServer(input);
  } catch (e) {
    console.error('[home] save failed:', (e as Error).message);
    return;
  }
  // Re-check the affected server and refresh the submitter's Home tab.
  void checkNow(saved);
  await publishHome(client, body.user.id);
});

// --- Boot --------------------------------------------------------------------
(async () => {
  await app.start();
  startMonitor();
  console.error('⚡️ DevOps Healer is running' + (config.SLACK_SOCKET_MODE ? ' (Socket Mode)' : ''));
})();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    stopMonitor();
    await shutdownAgent().catch(() => {});
    process.exit(0);
  });
}
