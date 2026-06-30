import type { WebClient } from '@slack/web-api';
import { config } from '../config.js';

/**
 * Real-Time Search (RTS) integration.
 *
 * Slack's `assistant.search.context` method surfaces fresh, in-workspace
 * context (recent messages relevant to a query) for an agent to reason over.
 * We call it via the generic `apiCall` so this works even if the installed
 * @slack/web-api typings don't yet include the method signature.
 *
 * RTS requires the app to be set up as an AI app/assistant with the appropriate
 * scope. If it isn't enabled (or the call fails for any reason), we return
 * undefined and the agent simply proceeds without extra context — never a hard
 * failure, so monitoring/remediation keep working regardless.
 *
 * NOTE: verify the exact method name + required scope against current Slack docs
 * for your app's configuration; toggle with RTS_ENABLED in .env.
 */

interface RtsMessage {
  text?: string;
  content?: { text?: string };
  channel?: { name?: string; id?: string };
}

interface RtsResponse {
  ok: boolean;
  error?: string;
  results?: { messages?: RtsMessage[] };
}

export async function searchWorkspaceContext(
  client: WebClient,
  query: string,
  limit = 8,
): Promise<string | undefined> {
  if (!config.RTS_ENABLED) return undefined;

  try {
    const res = (await client.apiCall('assistant.search.context', {
      query,
      limit,
    })) as unknown as RtsResponse;

    if (!res.ok || !res.results?.messages?.length) return undefined;

    const lines = res.results.messages
      .map((m) => {
        const text = m.content?.text ?? m.text ?? '';
        const where = m.channel?.name ? `#${m.channel.name}` : '';
        return text ? `${where ? where + ': ' : ''}${text}`.trim() : '';
      })
      .filter(Boolean);

    return lines.length ? lines.join('\n') : undefined;
  } catch (err) {
    console.error('[rts] search failed (continuing without context):', (err as Error).message);
    return undefined;
  }
}
