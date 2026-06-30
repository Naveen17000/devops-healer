import { config } from '../config.js';

/**
 * Minimal Prometheus HTTP API client. Uses the built-in fetch (Node 20+).
 * We keep this dependency-free so the MCP tools stay easy to audit.
 */

export interface PromInstantResult {
  metric: Record<string, string>;
  value: [number, string]; // [unix_ts, sample_value]
}

interface PromResponse {
  status: 'success' | 'error';
  error?: string;
  data?: {
    resultType: string;
    result: PromInstantResult[];
  };
}

async function promFetch(path: string, params: Record<string, string>) {
  const url = new URL(`/api/v1/${path}`, config.PROMETHEUS_URL);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) {
    throw new Error(`Prometheus HTTP ${res.status} ${res.statusText}`);
  }
  const body = (await res.json()) as PromResponse;
  if (body.status !== 'success') {
    throw new Error(`Prometheus query error: ${body.error ?? 'unknown'}`);
  }
  return body.data!;
}

/** Run an instant PromQL query and return the raw result vector. */
export async function instantQuery(query: string): Promise<PromInstantResult[]> {
  const data = await promFetch('query', { query });
  return data.result;
}

/** Convenience: run a query that should yield a single scalar number. */
export async function scalarQuery(query: string): Promise<number | null> {
  const result = await instantQuery(query);
  if (result.length === 0) return null;
  const raw = result[0].value[1];
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** Liveness check for the Prometheus endpoint. */
export async function ping(): Promise<boolean> {
  try {
    const res = await fetch(new URL('/-/healthy', config.PROMETHEUS_URL), {
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
