import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { config } from '../../config.js';

/**
 * Remediation tools — these CAN change infrastructure. Two safety rails:
 *
 *   1. Dry-run gate: when REMEDIATION_DRY_RUN=true (default) every tool only
 *      describes what it WOULD do and returns without executing. Flip the env
 *      var to false to arm real execution.
 *   2. The agent is instructed (see prompts.ts) to require explicit Slack
 *      confirmation before invoking any of these, even when armed.
 *
 * Execution itself is intentionally stubbed behind `execute()` so you can plug
 * in SSH (ssh2), the Kubernetes client, or a job runner without touching the
 * tool contracts the LLM sees.
 */

interface ActionPlan {
  action: string;
  target: string;
  command: string;
  detail?: string;
}

async function execute(plan: ActionPlan) {
  if (config.REMEDIATION_DRY_RUN) {
    return {
      executed: false,
      mode: 'dry-run',
      plan,
      message:
        'DRY-RUN: no changes were made. Set REMEDIATION_DRY_RUN=false to arm execution.',
    };
  }

  // TODO: real execution. Wire one of:
  //   - SSH:  ssh2 client -> run `plan.command` on `plan.target`
  //   - K8s:  @kubernetes/client-node -> scale/rollout
  //   - HTTP: call an internal job runner / ticketing API
  // For now we refuse rather than pretend success.
  throw new Error(
    `Execution backend not yet wired for "${plan.action}". ` +
      'Implement execute() in src/mcp/tools/remediation.ts before disarming dry-run.',
  );
}

function ok(payload: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
}

export function registerRemediationTools(server: McpServer): void {
  server.tool(
    'restart_service',
    'Plan/execute a restart of a service. On Linux this maps to `systemctl restart <name>`; on Kubernetes to `kubectl rollout restart deploy/<name>`. Respects dry-run.',
    {
      target: z.string().describe('Host instance or cluster context the service runs on'),
      service: z.string().describe('Service / deployment name, e.g. "nginx" or "my-app"'),
      platform: z
        .enum(['linux', 'kubernetes'])
        .describe('Where the service runs'),
    },
    async ({ target, service, platform }) => {
      const command =
        platform === 'kubernetes'
          ? `kubectl rollout restart deploy/${service}`
          : `systemctl restart ${service}`;
      return ok(
        await execute({ action: 'restart_service', target, command, detail: `platform=${platform}` }),
      );
    },
  );

  server.tool(
    'scale_deployment',
    'Plan/execute scaling a Kubernetes deployment to a target replica count (`kubectl scale`). Respects dry-run.',
    {
      target: z.string().describe('Cluster context / namespace'),
      deployment: z.string().describe('Deployment name'),
      replicas: z.number().int().min(0).max(100).describe('Desired replica count'),
    },
    async ({ target, deployment, replicas }) => {
      const command = `kubectl scale deploy/${deployment} --replicas=${replicas}`;
      return ok(await execute({ action: 'scale_deployment', target, command }));
    },
  );

  server.tool(
    'open_ticket',
    'Open an incident ticket in the ticketing system (Jira/ServiceNow) for an unresolved or recurring issue. Respects dry-run.',
    {
      summary: z.string().describe('Short ticket title'),
      description: z.string().describe('Full incident detail, including affected systems and metrics'),
      priority: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
    },
    async ({ summary, description, priority }) => {
      const command = `POST /rest/api/issue {summary, priority=${priority}}`;
      return ok(
        await execute({ action: 'open_ticket', target: 'ticketing', command, detail: `${summary} :: ${description}` }),
      );
    },
  );
}
