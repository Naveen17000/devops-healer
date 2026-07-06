import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { listServers } from '../../registry/store.js';
import { DEFAULT_WORKSPACE } from '../../registry/workspace.js';

/** Workspace this MCP child serves, injected by the agent when it spawns us. */
const WORKSPACE = process.env.WORKSPACE_ID || DEFAULT_WORKSPACE;

/**
 * Registry read tool. Lets the agent discover which servers are configured in
 * the dashboard (so it can resolve a friendly name to a host and reason about
 * scope) without ever exposing stored credentials. Scoped to this child's
 * workspace, so it never lists another workspace's infrastructure.
 */
export function registerServerTools(server: McpServer): void {
  server.tool(
    'list_servers',
    'List the servers registered in the DevOps Healer dashboard: name, host, port, SSH user, auth method, tags, and Prometheus instance label. Never returns passwords. Use this to resolve a friendly server name to its host or to enumerate managed infrastructure.',
    {},
    async () => {
      const servers = listServers(WORKSPACE).map((s) => ({
        id: s.id,
        name: s.name,
        host: s.host,
        port: s.port,
        user: s.user,
        authMethod: s.authMethod,
        prometheusInstance: s.prometheusInstance ?? s.host,
        tags: s.tags ?? [],
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify(servers, null, 2) }],
      };
    },
  );
}
