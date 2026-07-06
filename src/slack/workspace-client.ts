import { WebClient } from '@slack/web-api';
import type { InstallationQuery } from '@slack/bolt';
import { config } from '../config.js';
import { fileInstallationStore } from './installation-store.js';

/**
 * Resolve a Slack bot client for a workspace *outside* of an event context —
 * used by background jobs (proactive alerts, the daily digest) that need to post
 * without an incoming request to borrow a client from.
 *
 * In OAuth mode the per-workspace bot token comes from the installation store;
 * in single-workspace mode it's the static bot token.
 */

const store = fileInstallationStore(config.INSTALLATIONS_DIR);

/** Turn a workspace key (`team-<id>` / `enterprise-<id>`) into an installation query. */
function queryFor(ws: string): InstallationQuery<boolean> {
  const sep = ws.indexOf('-');
  const kind = ws.slice(0, sep);
  const id = ws.slice(sep + 1);
  if (kind === 'enterprise') {
    return { enterpriseId: id, isEnterpriseInstall: true } as InstallationQuery<boolean>;
  }
  return { teamId: id, isEnterpriseInstall: false } as InstallationQuery<boolean>;
}

export async function botTokenForWorkspace(ws: string): Promise<string | undefined> {
  if (!config.SLACK_OAUTH_ENABLED) return config.SLACK_BOT_TOKEN;
  try {
    const inst = await store.fetchInstallation(queryFor(ws));
    return inst.bot?.token;
  } catch {
    return undefined;
  }
}

export async function clientForWorkspace(ws: string): Promise<WebClient | undefined> {
  const token = await botTokenForWorkspace(ws);
  return token ? new WebClient(token) : undefined;
}
