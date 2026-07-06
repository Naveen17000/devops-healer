import type { KnownBlock } from '@slack/types';
import type { AlertEvent, AlertKind } from '../health/monitor.js';
import { getResult } from '../health/monitor.js';
import { listServers } from '../registry/store.js';

/**
 * Block Kit for proactive automation: the incident card the monitor posts to a
 * workspace's alert channel on a state change, and the daily fleet digest.
 *
 * Severity is conveyed with plain text labels (no decorative emoji), consistent
 * with the App Home style. A read-only diagnostic button is offered where one
 * applies — a safe "here's how to look into it" suggestion that never mutates
 * anything on its own.
 */

interface AlertCopy {
  severity: 'CRITICAL' | 'WARNING' | 'RESOLVED';
  title: string;
  detail: string;
  /** Read-only playbook to offer as a one-click diagnostic, if any. */
  diagnostic?: { label: string; playbook: string };
}

function copyFor(e: AlertEvent): AlertCopy {
  const { server, result } = e;
  switch (e.kind) {
    case 'down':
      return {
        severity: 'CRITICAL',
        title: `${server.name} is unreachable`,
        detail: `SSH probe failed — ${result.error ?? 'no response from host'}.`,
      };
    case 'recovered':
      return {
        severity: 'RESOLVED',
        title: `${server.name} recovered`,
        detail: `SSH is reachable again (${result.latencyMs}ms).`,
      };
    case 'high_load':
      return {
        severity: 'WARNING',
        title: `${server.name} — high load`,
        detail: `1-minute load average is *${result.load1}*.`,
        diagnostic: { label: 'Top processes', playbook: 'cpu_top' },
      };
    case 'high_disk':
      return {
        severity: 'WARNING',
        title: `${server.name} — disk almost full`,
        detail: `Root filesystem is *${result.diskPercent}%* used.`,
        diagnostic: { label: 'Disk usage', playbook: 'disk_usage' },
      };
  }
}

/** Short text fallback (notifications / screen readers). */
export function alertText(e: AlertEvent): string {
  const c = copyFor(e);
  return `[${c.severity}] ${c.title}`;
}

/** The incident card posted to a workspace's alert channel. */
export function incidentAlertBlocks(e: AlertEvent): KnownBlock[] {
  const c = copyFor(e);
  const { server } = e;
  const blocks: KnownBlock[] = [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*${c.severity} — ${c.title}*\n${c.detail}`,
      },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `\`${server.host}:${server.port}\`  ·  ${server.user || 'no user'}${
            server.tags?.length ? `  ·  ${server.tags.join(', ')}` : ''
          }`,
        },
      ],
    },
  ];

  // Resolved events are informational — no action row.
  if (e.kind === 'recovered') return blocks;

  blocks.push({
    type: 'actions',
    elements: [
      {
        type: 'button',
        style: 'primary',
        text: { type: 'plain_text', text: 'Diagnose' },
        action_id: 'incident_diagnose',
        value: server.name,
      },
      ...(c.diagnostic
        ? [
            {
              type: 'button' as const,
              text: { type: 'plain_text' as const, text: c.diagnostic.label },
              action_id: 'run_diagnostic',
              value: JSON.stringify({ server: server.name, playbook: c.diagnostic.playbook }),
            },
          ]
        : []),
      {
        type: 'button',
        text: { type: 'plain_text', text: 'Acknowledge' },
        action_id: 'incident_ack',
        value: server.name,
      },
    ],
  });
  return blocks;
}

// --- daily digest ------------------------------------------------------------

/** True if a digest has anything worth saying for this workspace. */
export function hasDigestContent(ws: string): boolean {
  return listServers(ws).length > 0;
}

/** A once-a-day fleet health summary for a workspace's alert channel. */
export function digestBlocks(ws: string): KnownBlock[] {
  const servers = listServers(ws);
  const rows = servers.map((s) => ({ s, r: getResult(ws, s.id) }));
  const up = rows.filter((x) => x.r?.reachable).length;
  const down = rows.filter((x) => x.r && !x.r.reachable);
  const hot = rows
    .filter((x) => x.r?.reachable && x.r.load1 != null)
    .sort((a, b) => (b.r!.load1 ?? 0) - (a.r!.load1 ?? 0))
    .slice(0, 3);
  const disk = rows
    .filter((x) => x.r?.reachable && x.r.diskPercent != null)
    .sort((a, b) => (b.r!.diskPercent ?? 0) - (a.r!.diskPercent ?? 0))
    .slice(0, 3);

  const lines: string[] = [
    `## Daily fleet health`,
    ``,
    `**${servers.length}** servers · **${up}** reachable · **${down.length}** unreachable`,
  ];
  if (down.length) {
    lines.push('', '**Unreachable**', ...down.map((x) => `- ${x.s.name} \`${x.s.host}\``));
  }
  if (hot.length) {
    lines.push('', '**Busiest hosts (1-min load)**', ...hot.map((x) => `- ${x.s.name} — ${x.r!.load1}`));
  }
  if (disk.length) {
    lines.push('', '**Fullest disks**', ...disk.map((x) => `- ${x.s.name} — ${x.r!.diskPercent}%`));
  }
  return [{ type: 'markdown', text: lines.join('\n') }];
}
