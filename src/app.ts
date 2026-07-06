import bolt from '@slack/bolt';
import type { WebClient } from '@slack/web-api';
import { config } from './config.js';
import { runAgent, callTool, shutdownAgent } from './agent/core.js';
import { searchWorkspaceContext } from './slack/rts.js';
import { answerBlocks } from './slack/blockkit.js';
import {
  HOME_ACTIONS,
  SERVER_MODAL_CALLBACK,
  REMOVE_MODAL_CALLBACK,
  buildServerModal,
  buildRemoveModal,
  parseServerModal,
  parseMenuValue,
  publishHome,
} from './slack/home.js';
import {
  addServer,
  getServer,
  removeServer,
  updateServer,
} from './registry/store.js';
import { workspaceKey, type WorkspaceRef } from './registry/workspace.js';
import {
  checkAll,
  checkNow,
  onUpdate,
  startMonitor,
  stopMonitor,
} from './health/monitor.js';
import { fileInstallationStore } from './slack/installation-store.js';
import { healthRoutes } from './slack/http-routes.js';
import { SUGGESTED_PROMPTS, THINKING_STATUS, welcomeBlocks } from './slack/assistant.js';

const { App, Assistant, LogLevel } = bolt;

const VERSION = '0.1.0';

// Bot scopes requested at install time (must match manifest.json oauth_config).
const BOT_SCOPES = [
  'app_mentions:read',
  'assistant:write',
  'channels:history',
  'chat:write',
  'commands',
  'groups:history',
  'im:history',
  'im:write',
  'users:read',
];

// In multi-workspace OAuth mode the app has no static bot token — it runs an
// install flow and resolves a per-workspace token for each event via the
// installation store. In single-workspace mode it uses one bot token from .env.
const authConfig = config.SLACK_OAUTH_ENABLED
  ? {
      clientId: config.SLACK_CLIENT_ID,
      clientSecret: config.SLACK_CLIENT_SECRET,
      stateSecret: config.SLACK_STATE_SECRET,
      scopes: BOT_SCOPES,
      installationStore: fileInstallationStore(config.INSTALLATIONS_DIR),
    }
  : { token: config.SLACK_BOT_TOKEN };

const app = new App({
  ...authConfig,
  // Serve /healthz + a landing page on SLACK_OAUTH_PORT in every mode. In OAuth
  // mode this same HTTP server also hosts /slack/install and /slack/oauth_redirect.
  customRoutes: healthRoutes({ oauthEnabled: config.SLACK_OAUTH_ENABLED, version: VERSION }),
  installerOptions: {
    port: config.SLACK_OAUTH_PORT,
    directInstall: config.SLACK_OAUTH_ENABLED,
  },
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

/** Derive the workspace isolation key from a Bolt handler `context`. */
function wsFromContext(context: WorkspaceRef): string {
  return workspaceKey({
    teamId: context.teamId,
    enterpriseId: context.enterpriseId,
    isEnterpriseInstall: context.isEnterpriseInstall,
  });
}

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
async function answer(userText: string, client: WebClient, ws: string): Promise<Reply> {
  try {
    const workspaceContext = await searchWorkspaceContext(client, userText);
    const result = await runAgent({ userText, workspace: ws, workspaceContext });
    if (result.steps.length) {
      console.error('[audit] tools used:', JSON.stringify(result.steps));
    }
    return reply(result.text || '_(no response)_');
  } catch (err) {
    console.error('[agent] error:', err);
    return reply(`:x: Sorry — I hit an error: ${(err as Error).message}`);
  }
}

// --- Native Slack Assistant (AI-apps side panel) -----------------------------
// The first-class AI experience (as in Claude's Slack app): a welcome + starter
// prompts when a thread opens, a "thinking" status while the agent runs, and
// thread-scoped replies. Bolt's Assistant intercepts assistant-thread messages
// and stops propagation, so the plain DM handler below remains a graceful
// fallback for workspaces where the assistant feature isn't enabled yet.
const assistant = new Assistant({
  threadStarted: async ({ say, setSuggestedPrompts }) => {
    await say({
      blocks: welcomeBlocks(),
      text: 'DevOps Healer — your infrastructure copilot.',
    });
    await setSuggestedPrompts({ title: 'Try one of these', prompts: SUGGESTED_PROMPTS });
  },
  userMessage: async ({ message, client, context, setStatus, say }) => {
    const text = (message as { text?: string }).text?.trim();
    if (!text) return;
    await setStatus(THINKING_STATUS);
    const res = await answer(text, client, wsFromContext(context));
    await say(res);
  },
});
app.assistant(assistant);

// --- Slash command -----------------------------------------------------------
app.command('/devops', async ({ command, ack, respond, client, context }) => {
  await ack();
  const text = command.text.trim();
  if (!text || text === 'help') {
    await respond(reply(HELP));
    return;
  }
  await respond(await answer(text, client, wsFromContext(context)));
});

// --- @mention ----------------------------------------------------------------
app.event('app_mention', async ({ event, client, say, context }) => {
  console.error(
    `[msg] app_mention channel=${event.channel} thread_ts=${event.thread_ts ?? 'none'}`,
  );
  const text = event.text.replace(/<@[^>]+>/g, '').trim();
  const res = await answer(text || 'help', client, wsFromContext(context));
  // Reply in-channel; only stay in a thread if the mention was itself threaded.
  await say(event.thread_ts ? { ...res, thread_ts: event.thread_ts } : res);
});

// --- Direct messages ---------------------------------------------------------
app.message(async ({ message, client, say, context }) => {
  console.error(
    `[msg] message subtype=${(message as { subtype?: string }).subtype ?? 'none'} ` +
      `channel_type=${(message as { channel_type?: string }).channel_type} ` +
      `thread_ts=${(message as { thread_ts?: string }).thread_ts ?? 'none'}`,
  );
  // Only handle plain user DMs; ignore edits, joins, bot echoes, etc.
  if (message.subtype || message.channel_type !== 'im') return;
  const text = (message as { text?: string }).text?.trim();
  if (!text) return;
  const res = await answer(text, client, wsFromContext(context));
  // Slack renders this app's DM as an assistant (Chat/History) thread. Reply
  // INTO the incoming thread so the answer shows in the Chat pane the user is
  // reading, instead of posting as a new top-level thread in History.
  const m = message as { ts: string; thread_ts?: string };
  await say({ ...res, thread_ts: m.thread_ts ?? m.ts });
});

// --- Remediation confirm / dismiss ------------------------------------------
app.action('remediation_confirm', async ({ ack, body, respond, context }) => {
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
    const result = await callTool(wsFromContext(context), payload.tool, payload.args);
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

app.action('incident_diagnose', async ({ ack, body, respond, client, context }) => {
  await ack();
  const system = (body as { actions: { value: string }[] }).actions[0].value;
  await respond(
    await answer(
      `Diagnose the health of ${system} and explain likely causes.`,
      client,
      wsFromContext(context),
    ),
  );
});

// --- App Home dashboard: server registry + SSH health -----------------------

// Users who have opened the Home tab this session; we re-publish to them when
// the monitor produces fresh results so the dashboard updates on its own. We
// store the per-workspace authorized WebClient alongside the user id: under
// multi-workspace OAuth there is no single global bot token, so the background
// monitor must publish with the client for that user's workspace. Keyed by
// team:user so the same user id in different workspaces doesn't collide.
const homeUsers = new Map<string, { userId: string; client: WebClient; ws: string }>();

app.event('app_home_opened', async ({ event, client, context }) => {
  console.error(`[home] app_home_opened tab=${event.tab} user=${event.user}`);
  // Publish for the Home tab. Some clients send tab=undefined; only the
  // explicit 'messages' tab should be skipped.
  if (event.tab === 'messages') return;
  const ws = wsFromContext(context);
  homeUsers.set(`${context.teamId ?? 'unknown'}:${event.user}`, {
    userId: event.user,
    client,
    ws,
  });
  await publishHome(client, event.user, ws);
  console.error(`[home] published dashboard for ${event.user}`);
});

// Re-render every open Home tab whenever health results change, each with the
// client authorized for — and the registry scoped to — that user's workspace.
onUpdate(() => {
  for (const { userId, client, ws } of homeUsers.values()) {
    void publishHome(client, userId, ws);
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

// Re-check one server immediately.
app.action(HOME_ACTIONS.check, async ({ ack, body, context }) => {
  await ack();
  const id = (body as { actions: { value: string }[] }).actions[0].value;
  const ws = wsFromContext(context);
  const server = getServer(ws, id);
  if (server) await checkNow(ws, server); // onUpdate() re-publishes the home view
});

// Per-row "⋮" overflow menu: Edit → edit modal, Remove → confirm modal.
app.action(HOME_ACTIONS.menu, async ({ ack, body, client, context }) => {
  await ack();
  const selected = (body as { actions: { selected_option?: { value: string } }[] })
    .actions[0].selected_option?.value;
  if (!selected) return;
  const { action, id } = parseMenuValue(selected);
  const ws = wsFromContext(context);
  const server = getServer(ws, id);
  if (!server) return;
  const trigger_id = (body as { trigger_id: string }).trigger_id;
  if (action === 'edit') {
    await client.views.open({ trigger_id, view: buildServerModal(server) });
  } else if (action === 'remove') {
    await client.views.open({ trigger_id, view: buildRemoveModal(server) });
  }
});

// Remove confirmed from the modal.
app.view(REMOVE_MODAL_CALLBACK, async ({ ack, body, view, client, context }) => {
  await ack();
  const ws = wsFromContext(context);
  removeServer(ws, view.private_metadata);
  await publishHome(client, body.user.id, ws);
});

// Manual full refresh.
app.action(HOME_ACTIONS.refresh, async ({ ack, body, client, context }) => {
  await ack();
  await checkAll(); // onUpdate() re-publishes, but publish once now for responsiveness
  await publishHome(client, (body as { user: { id: string } }).user.id, wsFromContext(context));
});

// Add/Edit modal submitted.
app.view(SERVER_MODAL_CALLBACK, async ({ ack, body, view, client, context }) => {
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
  const ws = wsFromContext(context);
  let saved;
  try {
    saved = id ? updateServer(ws, id, input) : addServer(ws, input);
  } catch (e) {
    console.error('[home] save failed:', (e as Error).message);
    return;
  }
  // Re-check the affected server and refresh the submitter's Home tab.
  void checkNow(ws, saved);
  await publishHome(client, body.user.id, ws);
});

// --- Boot --------------------------------------------------------------------
(async () => {
  await app.start();
  startMonitor();
  console.error('⚡️ DevOps Healer is running' + (config.SLACK_SOCKET_MODE ? ' (Socket Mode)' : ''));
  console.error(`[http] health check at http://localhost:${config.SLACK_OAUTH_PORT}/healthz`);
  if (config.SLACK_OAUTH_ENABLED) {
    console.error(
      `[oauth] multi-workspace mode — install workspaces at ` +
        `http://localhost:${config.SLACK_OAUTH_PORT}/slack/install ` +
        `(expose this port publicly and register the redirect URL in your Slack app).`,
    );
  }
})();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    stopMonitor();
    await shutdownAgent().catch(() => {});
    process.exit(0);
  });
}
