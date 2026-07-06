import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { instantQuery, scalarQuery } from '../../telemetry/prometheus.js';
import { resolveServer } from '../../registry/store.js';
import { DEFAULT_WORKSPACE } from '../../registry/workspace.js';

/** Workspace this MCP child serves, injected by the agent when it spawns us. */
const WORKSPACE = process.env.WORKSPACE_ID || DEFAULT_WORKSPACE;

/** Strip characters that could break out of a PromQL label matcher. */
function safeLabel(value: string): string {
  return value.replace(/["\\{}]/g, '');
}

/**
 * Read-only telemetry tools. These never mutate infrastructure — they only
 * query Prometheus — so they are always safe for the agent to call freely.
 */
export function registerPrometheusTools(server: McpServer): void {
  server.tool(
    'query_prometheus',
    'Run an instant PromQL query against Prometheus and return the raw result vector as JSON. Use for any metric: CPU, memory, disk, network, pod status, uptime.',
    {
      query: z
        .string()
        .describe(
          'A valid PromQL expression, e.g. `100 - (avg by(instance)(rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)`',
        ),
    },
    async ({ query }) => {
      try {
        const result = await instantQuery(query);
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
        };
      } catch (e) {
        return {
          content: [{ type: 'text', text: `ERROR: ${(e as Error).message}` }],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'server_status',
    'Health snapshot for one host as seen by Prometheus node_exporter: CPU %, memory %, root-disk %, and uptime in seconds. Returns compact JSON.',
    {
      instance: z
        .string()
        .describe(
          'A registered server name/id, or a raw node_exporter instance label, e.g. "web-1" or "10.0.0.5:9100"',
        ),
    },
    async ({ instance }) => {
      // If this matches a registered server, use its Prometheus label (falling
      // back to its host); otherwise treat the argument as a raw label.
      const server = resolveServer(WORKSPACE, instance);
      const label = server?.prometheusInstance ?? server?.host ?? instance;
      const i = safeLabel(label);
      try {
        const [cpu, mem, disk, uptime] = await Promise.all([
          scalarQuery(
            `100 - (avg(rate(node_cpu_seconds_total{mode="idle",instance="${i}"}[5m])) * 100)`,
          ),
          scalarQuery(
            `100 * (1 - (node_memory_MemAvailable_bytes{instance="${i}"} / node_memory_MemTotal_bytes{instance="${i}"}))`,
          ),
          scalarQuery(
            `100 * (1 - (node_filesystem_avail_bytes{instance="${i}",mountpoint="/"} / node_filesystem_size_bytes{instance="${i}",mountpoint="/"}))`,
          ),
          scalarQuery(`time() - node_boot_time_seconds{instance="${i}"}`),
        ]);

        const round = (n: number | null) =>
          n === null ? null : Math.round(n * 10) / 10;

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  instance: i,
                  cpu_percent: round(cpu),
                  memory_percent: round(mem),
                  disk_percent: round(disk),
                  uptime_seconds: uptime === null ? null : Math.round(uptime),
                },
                null,
                2,
              ),
            },
          ],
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
