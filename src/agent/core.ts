import { google } from '@ai-sdk/google';
import { generateText } from 'ai';
import { config } from '../config.js';
import { connectMcp, type McpBridge } from '../mcp/client.js';
import { SYSTEM_PROMPT, withWorkspaceContext } from './prompts.js';

/**
 * The agent core: Gemini (via the Vercel AI SDK) reasoning over MCP tools.
 *
 * There is one MCP bridge per workspace — each is a child process bound to that
 * workspace's registry (WORKSPACE_ID), so the tools a request can call only ever
 * see that workspace's servers. Bridges are connected lazily and reused across
 * requests; spawning per message would be wasteful. Call shutdownAgent() on exit.
 */
const bridges = new Map<string, Promise<McpBridge>>();

function getBridge(workspace: string): Promise<McpBridge> {
  let bridge = bridges.get(workspace);
  if (!bridge) {
    bridge = connectMcp(workspace);
    bridges.set(workspace, bridge);
  }
  return bridge;
}

export interface AgentResult {
  text: string;
  /** Tool calls the model made this turn — useful for audit logging in Slack. */
  steps: { tool: string; args: unknown }[];
}

export interface AgentInput {
  userText: string;
  /** Workspace key — isolates which registry the tools resolve servers against. */
  workspace: string;
  /** Optional workspace context fetched via Real-Time Search. */
  workspaceContext?: string;
}

export async function runAgent({ userText, workspace, workspaceContext }: AgentInput): Promise<AgentResult> {
  const { tools } = await getBridge(workspace);

  const result = await generateText({
    model: google(config.GEMINI_MODEL),
    system: SYSTEM_PROMPT,
    prompt: withWorkspaceContext(userText, workspaceContext),
    tools,
    // Allow the model to chain tool calls (query -> reason -> query again).
    maxSteps: 6,
  });

  const steps = result.steps.flatMap((s) =>
    s.toolCalls.map((tc) => ({ tool: tc.toolName, args: tc.args })),
  );

  return { text: result.text, steps };
}

/**
 * Directly invoke a single MCP tool, bypassing the LLM. Used by the Slack
 * action handler when a user clicks "Confirm" on a proposed remediation — at
 * that point the action is already decided, so we execute it deterministically
 * (and auditably) rather than asking the model again.
 */
export async function callTool(
  workspace: string,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const { tools } = await getBridge(workspace);
  const tool = (tools as unknown as Record<string, { execute?: (a: unknown, o: unknown) => Promise<unknown> }>)[name];
  if (!tool?.execute) {
    throw new Error(`Unknown or non-executable tool: ${name}`);
  }
  const out = await tool.execute(args, {
    toolCallId: `manual-${name}`,
    messages: [],
  });

  // MCP tool results arrive as { content: [{ type:'text', text }] }.
  if (out && typeof out === 'object' && 'content' in out) {
    const content = (out as { content: { type: string; text?: string }[] }).content;
    return content.map((c) => c.text ?? '').join('\n').trim();
  }
  return typeof out === 'string' ? out : JSON.stringify(out);
}

export async function shutdownAgent(): Promise<void> {
  const pending = [...bridges.values()];
  bridges.clear();
  await Promise.all(
    pending.map(async (p) => {
      try {
        const bridge = await p;
        await bridge.close();
      } catch {
        /* ignore — best-effort shutdown */
      }
    }),
  );
}
