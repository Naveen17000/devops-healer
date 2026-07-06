import type { WebClient } from '@slack/web-api';
import type { KnownBlock, HomeView, ModalView } from '@slack/types';
import { config } from '../config.js';
import {
  listServers,
  resolveAuthMethod,
  type AuthMethod,
  type Server,
  type ServerInput,
} from '../registry/store.js';
import { getAppPublicKey } from '../registry/identity.js';
import { DEFAULT_SETTINGS, getSettings, type WorkspaceSettings } from '../registry/settings.js';
import { getResult } from '../health/monitor.js';
import type { SshCheckResult } from '../health/ssh.js';

/**
 * The App Home tab is DevOps Healer's server dashboard: add/configure servers
 * and see live SSH connectivity + uptime. This module builds the Block Kit
 * views (home + add/edit modal) and publishes the home view for a user.
 *
 * Action / callback ids used by the handlers in app.ts:
 */
export const HOME_ACTIONS = {
  add: 'server_add',
  refresh: 'server_refresh_all',
  check: 'server_check',
  // Opens the "Authorize access" modal (one-liner + Test access) for a botkey server.
  authorize: 'server_authorize',
  // Per-row "⋮" overflow menu; its selected value encodes `edit:<id>` / `remove:<id>`.
  menu: 'server_menu',
  settings: 'open_monitoring_settings',
} as const;

export const SERVER_MODAL_CALLBACK = 'server_modal';
export const REMOVE_MODAL_CALLBACK = 'server_remove_confirm';
export const SETTINGS_MODAL_CALLBACK = 'monitoring_settings_modal';
export const CHECK_MODAL_CALLBACK = 'check_server_modal';
export const AUTHORIZE_MODAL_CALLBACK = 'authorize_access_modal';
/** The "Test access" button inside the authorize modal. */
export const AUTHORIZE_TEST_ACTION = 'authorize_test';

/** Encode/decode the overflow menu option value (`action:serverId`). */
export function menuValue(action: 'edit' | 'remove', id: string): string {
  return `${action}:${id}`;
}
export function parseMenuValue(value: string): { action: string; id: string } {
  const i = value.indexOf(':');
  return { action: value.slice(0, i), id: value.slice(i + 1) };
}

// Block ids for the modal inputs, so view_submission can read them back.
const F = {
  name: 'f_name',
  host: 'f_host',
  port: 'f_port',
  user: 'f_user',
  auth: 'f_auth',
  password: 'f_password',
  privatekey: 'f_privatekey',
  passphrase: 'f_passphrase',
  prom: 'f_prom',
  tags: 'f_tags',
} as const;

const AUTH_LABELS: Record<AuthMethod, string> = {
  botkey: 'Bot SSH key (add the bot key to your server)',
  privatekey: 'Private key (paste below)',
  password: 'Password',
};

// --- formatting helpers ------------------------------------------------------

function fmtUptime(sec: number | null): string {
  if (sec === null) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function fmtAgo(iso: string): string {
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** One-word status, no color/emoji — the bold word carries the weight. */
function statusWord(r: SshCheckResult | undefined): string {
  if (!r) return 'Not checked';
  return r.reachable ? 'Reachable' : 'Unreachable';
}

/** The secondary detail line under the status (uptime/load/latency, or the error). */
function statusDetail(r: SshCheckResult | undefined): string {
  if (!r) return '_No health data yet — press Check now._';
  if (!r.reachable) {
    return `${r.error ?? 'unknown error'} · checked ${fmtAgo(r.checkedAt)}`;
  }
  const load = r.load1 === null ? '' : ` · load ${r.load1}`;
  const disk = r.diskPercent === null ? '' : ` · disk ${r.diskPercent}%`;
  return `up ${fmtUptime(r.uptimeSeconds)}${load}${disk} · ${r.latencyMs}ms · checked ${fmtAgo(
    r.checkedAt,
  )}`;
}

/** Sort weight so problems surface first: unreachable → unchecked → reachable. */
function statusRank(r: SshCheckResult | undefined): number {
  if (!r) return 1;
  return r.reachable ? 2 : 0;
}

// --- home view ---------------------------------------------------------------

function serverBlocks(ws: string, server: Server): KnownBlock[] {
  const r = getResult(ws, server.id);
  const auth = server.authMethod === 'password' ? 'password' : 'key';
  const meta = [`\`${server.host}:${server.port}\``, server.user || 'no user', auth];
  if (server.tags?.length) meta.push(server.tags.join(', '));

  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${server.name}*   —   *${statusWord(r)}*\n${statusDetail(r)}`,
      },
    },
    {
      type: 'context',
      elements: [{ type: 'mrkdwn', text: meta.join('  ·  ') }],
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Check now' },
          action_id: HOME_ACTIONS.check,
          value: server.id,
        },
        // Only botkey servers have a key to authorize; password/private-key
        // servers already carry their own credential.
        ...(resolveAuthMethod(server) === 'botkey'
          ? [
              {
                type: 'button' as const,
                text: { type: 'plain_text' as const, text: 'Authorize access' },
                action_id: HOME_ACTIONS.authorize,
                value: server.id,
              },
            ]
          : []),
        {
          type: 'overflow',
          action_id: HOME_ACTIONS.menu,
          options: [
            { text: { type: 'plain_text', text: 'Edit' }, value: menuValue('edit', server.id) },
            { text: { type: 'plain_text', text: 'Remove' }, value: menuValue('remove', server.id) },
          ],
        },
      ],
    },
    { type: 'divider' },
  ];
}

export function buildHomeView(ws: string): HomeView {
  // Sort problems to the top: unreachable → unchecked → reachable, then by name.
  const servers = listServers(ws)
    .slice()
    .sort((a, b) => {
      const d = statusRank(getResult(ws, a.id)) - statusRank(getResult(ws, b.id));
      return d !== 0 ? d : a.name.localeCompare(b.name);
    });

  const results = servers.map((s) => getResult(ws, s.id));
  const up = results.filter((r) => r?.reachable).length;
  const down = results.filter((r) => r && !r.reachable).length;
  const unknown = servers.length - up - down;

  const summary =
    servers.length === 0
      ? 'No servers configured yet. Add one to start monitoring SSH connectivity.'
      : [
          `${servers.length} server${servers.length === 1 ? '' : 's'}`,
          `${up} reachable`,
          `${down} unreachable`,
          ...(unknown ? [`${unknown} unchecked`] : []),
        ].join('  ·  ');

  // Masthead: a bold title header with the logo as a small chip leading the
  // summary line. Block Kit can't center images and a section-accessory image
  // floats awkwardly to the corner, so the icon rides inline in the context row
  // (and is simply omitted when no public asset URL is configured).
  const brandContext: KnownBlock = {
    type: 'context',
    elements: config.APP_BASE_URL
      ? [
          { type: 'image', image_url: `${config.APP_BASE_URL}/icon.png`, alt_text: 'DevOps Healer' },
          { type: 'mrkdwn', text: summary },
        ]
      : [{ type: 'mrkdwn', text: summary }],
  };

  const blocks: KnownBlock[] = [
    { type: 'header', text: { type: 'plain_text', text: 'DevOps Healer · Servers' } },
    brandContext,
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          style: 'primary',
          text: { type: 'plain_text', text: 'Add Server' },
          action_id: HOME_ACTIONS.add,
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Refresh all' },
          action_id: HOME_ACTIONS.refresh,
        },
      ],
    },
    monitoringBlock(ws),
    { type: 'divider' },
    ...servers.flatMap((s) => serverBlocks(ws, s)),
  ];

  return { type: 'home', blocks };
}

/** A one-line summary of this workspace's monitoring config + a Configure button. */
function monitoringBlock(ws: string): KnownBlock {
  const s = getSettings(ws);
  const on = s.alertsEnabled && s.alertChannel;
  const alerts = on ? `on → <#${s.alertChannel}>` : 'off';
  const digest =
    s.digestEnabled && s.alertChannel ? `on · ${String(s.digestHourUtc).padStart(2, '0')}:00 UTC` : 'off';
  return {
    type: 'section',
    text: {
      type: 'mrkdwn',
      text: `*Monitoring*   Alerts: ${alerts}   ·   Digest: ${digest}   ·   thresholds: load > ${s.loadThreshold}, disk > ${s.diskThreshold}%`,
    },
    accessory: {
      type: 'button',
      text: { type: 'plain_text', text: 'Configure' },
      action_id: HOME_ACTIONS.settings,
    },
  };
}

/** Publish the home view for one user, scoped to their workspace. Errors are logged, never thrown. */
export async function publishHome(
  client: WebClient,
  userId: string,
  ws: string,
): Promise<void> {
  try {
    await client.views.publish({ user_id: userId, view: buildHomeView(ws) });
  } catch (e) {
    console.error(`[home] publish failed for ${userId}:`, (e as Error).message);
  }
}

// --- add / edit modal --------------------------------------------------------

function textInput(opts: {
  blockId: string;
  label: string;
  initial?: string;
  placeholder?: string;
  optional?: boolean;
  hint?: string;
}): KnownBlock {
  return {
    type: 'input',
    block_id: opts.blockId,
    optional: opts.optional ?? false,
    label: { type: 'plain_text', text: opts.label },
    ...(opts.hint ? { hint: { type: 'plain_text', text: opts.hint } } : {}),
    element: {
      type: 'plain_text_input',
      action_id: 'value',
      ...(opts.initial ? { initial_value: opts.initial } : {}),
      ...(opts.placeholder
        ? { placeholder: { type: 'plain_text', text: opts.placeholder } }
        : {}),
    },
  };
}

/**
 * Confirmation modal for removing a server. The row's "⋮ → Remove" opens this
 * (an overflow menu can't carry a per-option confirm dialog, so we confirm here).
 */
export function buildRemoveModal(server: Server): ModalView {
  return {
    type: 'modal',
    callback_id: REMOVE_MODAL_CALLBACK,
    private_metadata: server.id,
    title: { type: 'plain_text', text: 'Remove server' },
    submit: { type: 'plain_text', text: 'Remove' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `Remove *${server.name}* (\`${server.host}:${server.port}\`) from this workspace's registry?\n\nThis stops monitoring it and deletes its stored credentials. It can't be undone.`,
        },
      },
    ],
  };
}

/** Build the add-or-edit modal. Pass a server to pre-fill for editing. */
export function buildServerModal(server?: Server): ModalView {
  const editing = Boolean(server);
  const authInitial: AuthMethod = server ? resolveAuthMethod(server) : 'botkey';
  const authOpt = (v: AuthMethod) => ({
    text: { type: 'plain_text' as const, text: AUTH_LABELS[v] },
    value: v,
  });

  return {
    type: 'modal',
    callback_id: SERVER_MODAL_CALLBACK,
    private_metadata: server?.id ?? '',
    title: { type: 'plain_text', text: editing ? 'Edit Server' : 'Add Server' },
    submit: { type: 'plain_text', text: editing ? 'Save' : 'Add' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      textInput({
        blockId: F.name,
        label: 'Name',
        initial: server?.name,
        placeholder: 'web-1',
      }),
      textInput({
        blockId: F.host,
        label: 'Host / IP',
        initial: server?.host,
        placeholder: '10.0.0.5',
      }),
      textInput({
        blockId: F.port,
        label: 'SSH port',
        initial: server ? String(server.port) : '22',
        optional: true,
      }),
      textInput({
        blockId: F.user,
        label: 'SSH username',
        initial: server?.user,
        placeholder: 'deploy',
        optional: true,
        hint: 'Defaults to SSH_DEFAULT_USER if left blank.',
      }),
      {
        type: 'input',
        block_id: F.auth,
        label: { type: 'plain_text', text: 'Auth method' },
        element: {
          type: 'static_select',
          action_id: 'value',
          initial_option: authOpt(authInitial),
          options: [authOpt('botkey'), authOpt('privatekey'), authOpt('password')],
        },
      },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text:
            editing && server?.botPublicKey
              ? `*Bot SSH key* — authorize this server by running on the host:\n\`\`\`${authorizeOneLiner(server.botPublicKey)}\`\`\`\nOr use *Authorize access → Test access* on the server row.`
              : '*Bot SSH key* (recommended) — the app authenticates with its own key, so nothing secret leaves your host. After you add the server, click *Authorize access* on its row for a one-line command that grants the bot access.',
        },
      },
      textInput({
        blockId: F.password,
        label: 'Password',
        optional: true,
        hint: editing
          ? 'Only for Password auth. Leave blank to keep the current password.'
          : 'Only required when auth method is Password.',
      }),
      {
        type: 'input',
        block_id: F.privatekey,
        optional: true,
        label: { type: 'plain_text', text: 'Private key (PEM)' },
        hint: {
          type: 'plain_text',
          text: editing
            ? 'Only for Private key auth. Leave blank to keep the current key.'
            : 'Only for Private key auth. Paste the full OpenSSH private key.',
        },
        element: {
          type: 'plain_text_input',
          action_id: 'value',
          multiline: true,
          placeholder: { type: 'plain_text', text: '-----BEGIN OPENSSH PRIVATE KEY-----' },
        },
      },
      textInput({
        blockId: F.passphrase,
        label: 'Key passphrase',
        optional: true,
        hint: 'Only if your private key is passphrase-protected.',
      }),
      textInput({
        blockId: F.prom,
        label: 'Prometheus instance label',
        initial: server?.prometheusInstance,
        placeholder: '10.0.0.5:9100',
        optional: true,
        hint: 'Ties this server to node_exporter metrics. Defaults to the host.',
      }),
      textInput({
        blockId: F.tags,
        label: 'Tags',
        initial: server?.tags?.join(', '),
        placeholder: 'prod, web',
        optional: true,
        hint: 'Comma-separated.',
      }),
    ],
  };
}

// --- authorize-access modal --------------------------------------------------

/** The copy-paste command that grants the bot key access on a host. */
export function authorizeOneLiner(publicKey: string): string {
  return `mkdir -p ~/.ssh && echo "${publicKey}" >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
}

/**
 * The public key to authorize for a server: its own per-server key, or (for
 * legacy botkey rows created before per-server keys) the app's global identity
 * key, which is what those hosts actually trust.
 */
function authorizeKeyFor(server: Server): string {
  return server.botPublicKey ?? getAppPublicKey();
}

/**
 * The "Authorize access" modal: shows the one-line command that adds this
 * server's bot key to the host's authorized_keys, plus a Test-access button.
 * `testResult` renders the outcome of the last test (via views.update) so the
 * user gets an in-place ✅/❌ without leaving the modal.
 */
export function buildAuthorizeModal(
  server: Server,
  testResult?: { ok: boolean; message: string },
): ModalView {
  const blocks: KnownBlock[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text:
          `*Authorize the bot on ${server.name}*  (\`${server.host}:${server.port}\`, user \`${server.user || '—'}\`)\n\n` +
          `Run this on the host as the \`${server.user || 'SSH'}\` user — it adds the bot's public key to \`authorized_keys\`. No private key ever leaves your server.`,
      },
    },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `\`\`\`${authorizeOneLiner(authorizeKeyFor(server))}\`\`\`` },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          style: 'primary',
          text: { type: 'plain_text', text: 'Test access' },
          action_id: AUTHORIZE_TEST_ACTION,
          value: server.id,
        },
      ],
    },
  ];
  if (testResult) {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `${testResult.ok ? ':white_check_mark:' : ':x:'} ${testResult.message}`,
        },
      ],
    });
  }
  return {
    type: 'modal',
    callback_id: AUTHORIZE_MODAL_CALLBACK,
    private_metadata: server.id,
    title: { type: 'plain_text', text: 'Authorize access' },
    close: { type: 'plain_text', text: 'Done' },
    blocks,
  };
}

/**
 * Slack view_submission state shape we read from. Every input in this modal uses
 * `action_id: 'value'`, so a field lives at `values[blockId].value`.
 */
type Cell = {
  value?: string | null;
  selected_option?: { value?: string } | null;
  selected_options?: { value?: string }[] | null;
  selected_conversation?: string | null;
};
type ViewState = { values: Record<string, Record<string, Cell>> };

/** Parse a submitted server modal into a ServerInput. Returns the edited id too. */
export function parseServerModal(view: {
  state: ViewState;
  private_metadata?: string;
}): { id: string; input: ServerInput } {
  const v = view.state.values;
  const cell = (block: string): Cell | undefined => v[block]?.value;
  const str = (block: string) => cell(block)?.value?.trim() ?? '';

  const portRaw = str(F.port);
  const port = portRaw ? Number(portRaw) : undefined;
  const tagsRaw = str(F.tags);
  const authMethod =
    (cell(F.auth)?.selected_option?.value as AuthMethod | undefined) ?? 'botkey';
  // Preserve the private key exactly (only strip if entirely blank).
  const rawKey = cell(F.privatekey)?.value;

  const input: ServerInput = {
    name: str(F.name),
    host: str(F.host),
    port: port !== undefined && Number.isFinite(port) && port > 0 ? port : undefined,
    user: str(F.user) || undefined,
    authMethod,
    password: str(F.password) || undefined,
    privateKey: rawKey && rawKey.trim() ? rawKey : undefined,
    passphrase: str(F.passphrase) || undefined,
    prometheusInstance: str(F.prom) || undefined,
    tags: tagsRaw
      ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean)
      : undefined,
  };
  return { id: view.private_metadata ?? '', input };
}

// --- monitoring settings modal -----------------------------------------------

const SF = { channel: 's_channel', toggles: 's_toggles', load: 's_load', disk: 's_disk', hour: 's_hour' } as const;

/** Build the monitoring settings modal, pre-filled from the workspace's settings. */
export function buildSettingsModal(s: WorkspaceSettings): ModalView {
  const toggleOptions = [
    { text: { type: 'plain_text' as const, text: 'Post incident alerts to the channel' }, value: 'alerts' },
    { text: { type: 'plain_text' as const, text: 'Post a daily health digest' }, value: 'digest' },
  ];
  const initial = toggleOptions.filter(
    (o) => (o.value === 'alerts' && s.alertsEnabled) || (o.value === 'digest' && s.digestEnabled),
  );
  return {
    type: 'modal',
    callback_id: SETTINGS_MODAL_CALLBACK,
    title: { type: 'plain_text', text: 'Monitoring' },
    submit: { type: 'plain_text', text: 'Save' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: 'Proactive monitoring for *this workspace*. The bot posts incident alerts and an optional daily digest to the channel you choose.',
        },
      },
      {
        type: 'input',
        block_id: SF.channel,
        optional: true,
        label: { type: 'plain_text', text: 'Alert channel' },
        hint: { type: 'plain_text', text: 'Invite the bot to this channel so it can post there.' },
        element: {
          type: 'conversations_select',
          action_id: 'value',
          ...(s.alertChannel ? { initial_conversation: s.alertChannel } : {}),
          filter: { include: ['public', 'private'], exclude_bot_users: true },
          placeholder: { type: 'plain_text', text: 'Pick a channel' },
        },
      },
      {
        type: 'input',
        block_id: SF.toggles,
        optional: true,
        label: { type: 'plain_text', text: 'What to post' },
        element: {
          type: 'checkboxes',
          action_id: 'value',
          ...(initial.length ? { initial_options: initial } : {}),
          options: toggleOptions,
        },
      },
      textInput({
        blockId: SF.load,
        label: 'High-load threshold (1-min load average)',
        initial: String(s.loadThreshold),
        optional: true,
      }),
      textInput({
        blockId: SF.disk,
        label: 'Disk-full threshold (%)',
        initial: String(s.diskThreshold),
        optional: true,
      }),
      textInput({
        blockId: SF.hour,
        label: 'Daily digest hour (UTC, 0–23)',
        initial: String(s.digestHourUtc),
        optional: true,
      }),
    ],
  };
}

// --- "Check a server" global-shortcut modal ----------------------------------

/** Modal for the global "Check a server" shortcut: pick a registered server. */
export function buildCheckModal(servers: Server[]): ModalView {
  if (!servers.length) {
    return {
      type: 'modal',
      callback_id: CHECK_MODAL_CALLBACK,
      title: { type: 'plain_text', text: 'Check a server' },
      close: { type: 'plain_text', text: 'Close' },
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: 'No servers are registered in this workspace yet. Add one from the *DevOps Healer* Home tab first.',
          },
        },
      ],
    };
  }
  return {
    type: 'modal',
    callback_id: CHECK_MODAL_CALLBACK,
    title: { type: 'plain_text', text: 'Check a server' },
    submit: { type: 'plain_text', text: 'Check' },
    close: { type: 'plain_text', text: 'Cancel' },
    blocks: [
      {
        type: 'input',
        block_id: 'c_server',
        label: { type: 'plain_text', text: 'Server' },
        element: {
          type: 'static_select',
          action_id: 'value',
          options: servers.map((s) => ({
            text: { type: 'plain_text', text: `${s.name} (${s.host})`.slice(0, 75) },
            value: s.id,
          })),
        },
      },
    ],
  };
}

/** The server id chosen in the check modal, or '' if none. */
export function parseCheckModal(view: { state: ViewState }): string {
  return view.state.values.c_server?.value?.selected_option?.value ?? '';
}

/** Parse the settings modal submission into a settings patch. */
export function parseSettingsModal(view: { state: ViewState }): Partial<WorkspaceSettings> {
  const v = view.state.values;
  const cell = (block: string): Cell | undefined => v[block]?.value;
  const num = (block: string, def: number, min: number, max: number): number => {
    const raw = cell(block)?.value?.trim();
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  const toggles = (cell(SF.toggles)?.selected_options ?? []).map((o) => o.value);
  return {
    alertChannel: cell(SF.channel)?.selected_conversation ?? undefined,
    alertsEnabled: toggles.includes('alerts'),
    digestEnabled: toggles.includes('digest'),
    loadThreshold: num(SF.load, DEFAULT_SETTINGS.loadThreshold, 0.1, 1000),
    diskThreshold: num(SF.disk, DEFAULT_SETTINGS.diskThreshold, 1, 100),
    digestHourUtc: Math.round(num(SF.hour, DEFAULT_SETTINGS.digestHourUtc, 0, 23)),
  };
}
