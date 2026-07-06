import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { experimental_createMCPClient as createMCPClient } from 'ai';
import { Experimental_StdioMCPTransport as StdioMCPTransport } from 'ai/mcp-stdio';

/**
 * Spawns the DevOps Healer MCP server as a child process and exposes its tools
 * in the shape the Vercel AI SDK expects. The returned `tools` object is passed
 * straight into generateText({ tools }) so Gemini can call them.
 *
 * Whether we're running from src (tsx) or dist (node) is detected from this
 * module's own path, so the same code works in dev and after `npm run build`.
 */
const here = dirname(fileURLToPath(import.meta.url));
const runningCompiled = here.includes(`${'/'}dist${'/'}`) || here.endsWith('/dist/mcp');

function serverLaunch(): { command: string; args: string[] } {
  if (runningCompiled) {
    return { command: 'node', args: [resolve(here, 'server.js')] };
  }
  // dev: run the TypeScript entry through tsx
  return { command: 'npx', args: ['tsx', resolve(here, 'server.ts')] };
}

export type McpBridge = {
  tools: Awaited<ReturnType<Awaited<ReturnType<typeof createMCPClient>>['tools']>>;
  close: () => Promise<void>;
};

/**
 * Connect an MCP child scoped to one workspace. The workspace key is passed as
 * WORKSPACE_ID in the child's env; the registry-backed tools (`list_servers`,
 * `run_playbook`) read it so they only ever see that workspace's servers.
 */
export async function connectMcp(workspace: string): Promise<McpBridge> {
  const { command, args } = serverLaunch();

  const client = await createMCPClient({
    transport: new StdioMCPTransport({
      command,
      args,
      // Inherit env so the server sees PROMETHEUS_URL, REMEDIATION_DRY_RUN, etc.,
      // plus the workspace this child is bound to.
      env: { ...(process.env as Record<string, string>), WORKSPACE_ID: workspace },
    }),
  });

  const tools = await client.tools();

  return {
    tools,
    close: () => client.close(),
  };
}
