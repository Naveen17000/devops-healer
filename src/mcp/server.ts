import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registerPrometheusTools } from './tools/prometheus.js';
import { registerRemediationTools } from './tools/remediation.js';
import { registerServerTools } from './tools/servers.js';
import { registerExecTools } from './tools/exec.js';

/**
 * Standalone MCP server exposing DevOps Healer's tools over stdio.
 *
 * This is the "MCP" leg of the hackathon stack: infrastructure capabilities
 * (telemetry reads + remediation actions) are published as MCP tools, so the
 * agent — or any other MCP client — can discover and call them through the
 * open protocol rather than bespoke wiring.
 *
 * Run directly with `npm run mcp`, or let the agent spawn it (see mcp/client.ts).
 */
export function buildServer(): McpServer {
  const server = new McpServer({
    name: 'devops-healer',
    version: '0.1.0',
  });

  registerPrometheusTools(server);
  registerRemediationTools(server);
  registerServerTools(server);
  registerExecTools(server);

  return server;
}

async function main() {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stderr is safe for logs; stdout is reserved for the MCP protocol stream.
  console.error('[mcp] devops-healer server up on stdio');
}

main().catch((err) => {
  console.error('[mcp] fatal:', err);
  process.exit(1);
});
