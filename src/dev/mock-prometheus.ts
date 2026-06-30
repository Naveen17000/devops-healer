import { createServer } from 'node:http';

/**
 * Tiny mock Prometheus server for demos/tests — NO real Prometheus required.
 *
 * It speaks just enough of the /api/v1/query contract for our tools
 * (query_prometheus, server_status) to work. Values are deterministic per
 * instance so a demo looks stable across runs.
 *
 *   npm run mock:prom         # listens on :9090
 *   PROMETHEUS_URL=http://localhost:9090   (already the default)
 */

const PORT = Number(process.env.MOCK_PROM_PORT ?? 9090);

/** Stable pseudo-value in [0,1) derived from a string — no Math.random. */
function seeded(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

function instanceOf(query: string): string {
  return query.match(/instance="([^"]+)"/)?.[1] ?? 'default';
}

/** Map a PromQL expression to a plausible scalar for the demo. */
function fakeValue(query: string): number {
  const inst = instanceOf(query);
  const jitter = seeded(inst); // 0..1, stable per instance

  if (/node_cpu_seconds_total|idle/.test(query)) return 55 + jitter * 40; // CPU %
  if (/node_memory/.test(query)) return 50 + jitter * 45; // Memory %
  if (/node_filesystem/.test(query)) return 40 + jitter * 50; // Disk %
  if (/node_boot_time_seconds/.test(query)) return Math.round((3 + jitter * 20) * 86400); // uptime s
  return Math.round(jitter * 100);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  if (url.pathname === '/-/healthy') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('Prometheus is Healthy.\n');
    return;
  }

  if (url.pathname === '/api/v1/query') {
    const query = url.searchParams.get('query') ?? '';
    const value = fakeValue(query);
    const body = {
      status: 'success',
      data: {
        resultType: 'vector',
        result: [
          {
            metric: { __name__: 'mock', instance: instanceOf(query) },
            value: [Math.floor(Date.parse('2026-06-27T12:00:00Z') / 1000), String(value)],
          },
        ],
      },
    };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
    return;
  }

  res.writeHead(404);
  res.end('not found');
});

server.listen(PORT, () => {
  console.error(`[mock-prom] listening on http://localhost:${PORT}`);
});
