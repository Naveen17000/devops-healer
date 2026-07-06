import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import type { InstallationStore, Installation, InstallationQuery } from '@slack/bolt';

/**
 * A file-backed InstallationStore for multi-workspace OAuth.
 *
 * When the app is distributed publicly, each workspace that installs it produces
 * its own {@link Installation} (with a per-workspace bot token). Bolt calls
 * `storeInstallation` after a successful install and `fetchInstallation` on every
 * inbound event to resolve the right token — so one running instance serves all
 * installs (true multi-tenancy). We persist each installation as a JSON file
 * keyed by enterprise id (org-wide install) or team id (single-workspace).
 *
 * File storage is intentionally simple and dependency-free — swap this for a DB
 * (Postgres/DynamoDB/Redis) in production; the interface is identical.
 */
export function fileInstallationStore(dir: string): InstallationStore {
  const root = resolve(dir);
  mkdirSync(root, { recursive: true });

  const fileFor = (id: string) => join(root, `${id}.json`);

  // Resolve a stable id from either an Installation (store) or a query (fetch).
  const idFromInstallation = (i: Installation): string => {
    if (i.isEnterpriseInstall && i.enterprise?.id) return `enterprise-${i.enterprise.id}`;
    if (i.team?.id) return `team-${i.team.id}`;
    throw new Error('Installation is missing both enterprise.id and team.id');
  };
  const idFromQuery = (q: InstallationQuery<boolean>): string => {
    if (q.isEnterpriseInstall && q.enterpriseId) return `enterprise-${q.enterpriseId}`;
    if (q.teamId) return `team-${q.teamId}`;
    if (q.enterpriseId) return `enterprise-${q.enterpriseId}`;
    throw new Error('Installation query is missing both enterpriseId and teamId');
  };

  return {
    async storeInstallation(installation) {
      const id = idFromInstallation(installation as Installation);
      writeFileSync(fileFor(id), JSON.stringify(installation, null, 2), 'utf8');
      console.error(`[oauth] stored installation ${id}`);
    },

    async fetchInstallation(query) {
      const id = idFromQuery(query);
      try {
        return JSON.parse(readFileSync(fileFor(id), 'utf8')) as Installation<'v1' | 'v2', boolean>;
      } catch {
        throw new Error(`No installation found for ${id} — the app is not installed there.`);
      }
    },

    async deleteInstallation(query) {
      const id = idFromQuery(query);
      rmSync(fileFor(id), { force: true });
      console.error(`[oauth] deleted installation ${id}`);
    },
  };
}
