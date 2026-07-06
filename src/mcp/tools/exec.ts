import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { PLAYBOOKS, playbookList, runPlaybook } from '../../health/playbooks.js';
import { DEFAULT_WORKSPACE } from '../../registry/workspace.js';

/** Workspace this MCP child serves, injected by the agent when it spawns us. */
const WORKSPACE = process.env.WORKSPACE_ID || DEFAULT_WORKSPACE;

/**
 * Command-execution tools, constrained to the playbook allowlist. The agent can
 * discover what's runnable (`list_playbooks`) and run one against a registered
 * server (`run_playbook`). Arbitrary shell is intentionally NOT exposed.
 */
export function registerExecTools(server: McpServer): void {
  server.tool(
    'list_playbooks',
    'List the allowlisted commands (playbooks) the agent may run on managed servers: id, description, whether it changes state, and required arguments. Only these ids can be run — arbitrary shell is not permitted.',
    {},
    async () => ({
      content: [{ type: 'text', text: JSON.stringify(playbookList(), null, 2) }],
    }),
  );

  const ids = Object.keys(PLAYBOOKS) as [string, ...string[]];
  server.tool(
    'run_playbook',
    'Run ONE allowlisted playbook on a registered server over SSH and return its output (stdout, stderr, exit code). Only ids from list_playbooks are accepted; arbitrary commands are refused. Mutating playbooks (restart/start/stop) respect REMEDIATION_DRY_RUN and must follow the confirmation rules in the system prompt.',
    {
      server: z
        .string()
        .describe('Registered server name or id (see list_servers)'),
      playbook: z.enum(ids).describe('Playbook id from list_playbooks'),
      service: z
        .string()
        .optional()
        .describe('systemd unit name; required by the service_* / *_service playbooks'),
      port: z
        .string()
        .optional()
        .describe('Port number (1-65535); required by the port_check playbook'),
      container: z
        .string()
        .optional()
        .describe('Docker container name or id; required by docker_logs / docker_restart'),
    },
    async ({ server: serverRef, playbook, service, port, container }) => {
      try {
        const outcome = await runPlaybook(WORKSPACE, serverRef, playbook, { service, port, container });
        return {
          content: [{ type: 'text', text: JSON.stringify(outcome, null, 2) }],
          isError: outcome.result ? !outcome.result.ok && Boolean(outcome.result.error) : false,
        };
      } catch (e) {
        return {
          content: [{ type: 'text', text: `ERROR: ${(e as Error).message}` }],
          isError: true,
        };
      }
    },
  );
}
