import type { WebClient } from '@slack/web-api';
import type { KnownBlock, HomeView, ModalView } from '@slack/types';
import { listServers, type Server, type ServerInput } from '../registry/store.js';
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
  edit: 'server_edit',
  remove: 'server_remove',
} as const;

export const SERVER_MODAL_CALLBACK = 'server_modal';

// Block ids for the modal inputs, so view_submission can read them back.
const F = {
  name: 'f_name',
  host: 'f_host',
  port: 'f_port',
  user: 'f_user',
  auth: 'f_auth',
  password: 'f_password',
  prom: 'f_prom',
  tags: 'f_tags',
} as const;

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

function statusEmoji(r: SshCheckResult | undefined): string {
  if (!r) return '⚪'; // not checked yet this session
  return r.reachable ? '🟢' : '🔴';
}

function serverStatusLine(r: SshCheckResult | undefined): string {
  if (!r) return '⚪ _not checked yet_';
  if (!r.reachable) {
    return `🔴 *SSH unreachable* · ${r.error ?? 'unknown error'} · checked ${fmtAgo(
      r.checkedAt,
    )}`;
  }
  const load = r.load1 === null ? '' : ` · load ${r.load1}`;
  return `🟢 *SSH reachable* · up ${fmtUptime(r.uptimeSeconds)}${load} · ${
    r.latencyMs
  }ms · checked ${fmtAgo(r.checkedAt)}`;
}

// --- home view ---------------------------------------------------------------

function serverBlocks(server: Server): KnownBlock[] {
  const r = getResult(server.id);
  const auth = server.authMethod === 'password' ? 'password' : 'key';
  const tags = server.tags?.length ? `  ·  🏷️ ${server.tags.join(', ')}` : '';
  return [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text:
          `*${server.name}*  \`${server.host}:${server.port}\`  _${
            server.user || 'no-user'
          }_ (${auth})${tags}\n${serverStatusLine(r)}`,
      },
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
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Edit' },
          action_id: HOME_ACTIONS.edit,
          value: server.id,
        },
        {
          type: 'button',
          style: 'danger',
          text: { type: 'plain_text', text: 'Remove' },
          action_id: HOME_ACTIONS.remove,
          value: server.id,
          confirm: {
            title: { type: 'plain_text', text: 'Remove server' },
            text: { type: 'mrkdwn', text: `Remove *${server.name}* from the registry?` },
            confirm: { type: 'plain_text', text: 'Remove' },
            deny: { type: 'plain_text', text: 'Cancel' },
          },
        },
      ],
    },
    { type: 'divider' },
  ];
}

export function buildHomeView(): HomeView {
  const servers = listServers();
  const results = servers.map((s) => getResult(s.id));
  const up = results.filter((r) => r?.reachable).length;
  const down = results.filter((r) => r && !r.reachable).length;
  const unknown = servers.length - up - down;

  const summary =
    servers.length === 0
      ? 'No servers configured yet. Add one to start monitoring SSH connectivity.'
      : `🟢 ${up} up   🔴 ${down} down   ⚪ ${unknown} unchecked   ·   ${servers.length} total`;

  const blocks: KnownBlock[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: '🩺 DevOps Healer — Servers' },
    },
    { type: 'context', elements: [{ type: 'mrkdwn', text: summary }] },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          style: 'primary',
          text: { type: 'plain_text', text: '➕ Add Server' },
          action_id: HOME_ACTIONS.add,
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: '🔄 Refresh all' },
          action_id: HOME_ACTIONS.refresh,
        },
      ],
    },
    { type: 'divider' },
    ...servers.flatMap(serverBlocks),
  ];

  return { type: 'home', blocks };
}

/** Publish the home view for one user. Errors are logged, never thrown. */
export async function publishHome(client: WebClient, userId: string): Promise<void> {
  try {
    await client.views.publish({ user_id: userId, view: buildHomeView() });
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

/** Build the add-or-edit modal. Pass a server to pre-fill for editing. */
export function buildServerModal(server?: Server): ModalView {
  const editing = Boolean(server);
  const authInitial = server?.authMethod ?? 'key';
  const authOption = (v: 'key' | 'password', label: string) => ({
    text: { type: 'plain_text' as const, text: label },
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
          initial_option: authOption(
            authInitial,
            authInitial === 'password' ? 'Password' : 'SSH key (agent / default key)',
          ),
          options: [
            authOption('key', 'SSH key (agent / default key)'),
            authOption('password', 'Password'),
          ],
        },
      },
      textInput({
        blockId: F.password,
        label: 'Password',
        optional: true,
        hint: editing
          ? 'Only for password auth. Leave blank to keep the current password.'
          : 'Only required when auth method is Password.',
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

/**
 * Slack view_submission state shape we read from. Every input in this modal uses
 * `action_id: 'value'`, so a field lives at `values[blockId].value`.
 */
type Cell = { value?: string | null; selected_option?: { value?: string } | null };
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
    (cell(F.auth)?.selected_option?.value as 'key' | 'password' | undefined) ??
    'key';

  const input: ServerInput = {
    name: str(F.name),
    host: str(F.host),
    port: port !== undefined && Number.isFinite(port) && port > 0 ? port : undefined,
    user: str(F.user) || undefined,
    authMethod,
    password: str(F.password) || undefined,
    prometheusInstance: str(F.prom) || undefined,
    tags: tagsRaw
      ? tagsRaw.split(',').map((t) => t.trim()).filter(Boolean)
      : undefined,
  };
  return { id: view.private_metadata ?? '', input };
}
