/**
 * A workspace is the isolation boundary for the server registry and everything
 * downstream of it (health monitor, App Home dashboard, MCP tools). Under
 * multi-workspace OAuth each Slack team/enterprise gets its own set of servers;
 * nothing from one workspace is visible to another.
 *
 * The key scheme mirrors the installation store (`enterprise-<id>` / `team-<id>`)
 * so a workspace's servers and its OAuth installation line up 1:1 on disk.
 */

/** Fallback key for single-workspace mode when no team id is present. */
export const DEFAULT_WORKSPACE = 'default';

export interface WorkspaceRef {
  teamId?: string;
  enterpriseId?: string;
  isEnterpriseInstall?: boolean;
}

/** Derive a stable workspace key from a Slack context (or installation query). */
export function workspaceKey(ref: WorkspaceRef): string {
  if (ref.isEnterpriseInstall && ref.enterpriseId) return `enterprise-${ref.enterpriseId}`;
  if (ref.teamId) return `team-${ref.teamId}`;
  if (ref.enterpriseId) return `enterprise-${ref.enterpriseId}`;
  return DEFAULT_WORKSPACE;
}

/**
 * Sanitize a workspace key for use as a filename. Slack ids are already safe
 * (`team-T0…`, `enterprise-E0…`); this only defends against unexpected input so
 * a key can never escape the registry directory.
 */
export function safeWorkspaceKey(ws: string): string {
  const k = ws.replace(/[^A-Za-z0-9_-]/g, '_');
  return k || DEFAULT_WORKSPACE;
}
