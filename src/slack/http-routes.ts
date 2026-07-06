import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { ServerResponse } from 'node:http';

/**
 * Plain HTTP routes served alongside Slack. Bolt starts an HTTP listener (on
 * SLACK_OAUTH_PORT) whenever custom routes are present — even in Socket Mode —
 * so these work in every auth mode:
 *
 *   GET /healthz   — liveness probe for Docker/systemd/uptime monitors (JSON 200)
 *   GET /          — a branded landing page; in OAuth mode it shows an "Add to
 *                    Slack" button linking to the install flow.
 *   GET /logo.png  — the full DevOps Healer lockup (for in-app image blocks)
 *   GET /icon.png  — the square app mark
 *
 * Kept dependency-free and pure so the handlers are unit-testable.
 */

type Route = {
  path: string;
  method: string[];
  handler: (req: unknown, res: ServerResponse) => void;
};

// Brand palette, sampled from logo.png.
const BRAND = { blue: '#0454bb', green: '#1aa564', navy: '#00102e', ink: '#1a1d21' };

const assetsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../assets');
// Read brand assets once at module load; tolerate absence so the app still boots.
function loadAsset(name: string): Buffer | null {
  try {
    return readFileSync(resolve(assetsDir, name));
  } catch {
    return null;
  }
}
const LOGO = loadAsset('logo-512.png');
const ICON = loadAsset('icon-512.png');

export function landingHtml(oauthEnabled: boolean): string {
  const cta = oauthEnabled
    ? `<a class="btn" href="/slack/install">Add to Slack</a>
       <p class="hint">One click installs DevOps Healer into your workspace.</p>`
    : `<p class="hint">Running in single-workspace mode.</p>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DevOps Healer</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, -apple-system, sans-serif; margin: 0; display: grid;
         place-items: center; min-height: 100vh; background: ${BRAND.ink}; color: #e8e8e8; }
  .card { max-width: 34rem; padding: 2.5rem; text-align: center; }
  img.logo { width: 128px; height: 128px; border-radius: 24px; background: #fff;
             padding: 12px; box-sizing: border-box; box-shadow: 0 8px 30px rgba(0,0,0,.35); }
  h1 { margin: 1.25rem 0 .25rem; font-size: 1.6rem;
       background: linear-gradient(90deg, ${BRAND.blue}, ${BRAND.green});
       -webkit-background-clip: text; background-clip: text; color: transparent; }
  p { color: #b9bbbe; }
  .btn { display: inline-block; margin-top: 1rem; padding: .7rem 1.4rem; border-radius: 10px;
         background: ${BRAND.blue}; color: #fff; text-decoration: none; font-weight: 600; }
  .btn:hover { background: ${BRAND.green}; }
  .hint { font-size: .9rem; margin-top: .75rem; }
</style></head>
<body><div class="card">
  <img class="logo" src="/icon.png" alt="DevOps Healer logo">
  <h1>DevOps Healer</h1>
  <p>Monitoring, alerting, and confirmation-gated remediation for your infrastructure — inside Slack.</p>
  ${cta}
</div></body></html>`;
}

function imageRoute(path: string, buf: Buffer | null): Route {
  return {
    path,
    method: ['GET'],
    handler: (_req, res) => {
      if (!buf) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, {
        'content-type': 'image/png',
        'cache-control': 'public, max-age=86400',
      });
      res.end(buf);
    },
  };
}

export function healthRoutes(opts: { oauthEnabled: boolean; version: string }): Route[] {
  return [
    {
      path: '/healthz',
      method: ['GET'],
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            oauth: opts.oauthEnabled,
            version: opts.version,
          }),
        );
      },
    },
    {
      path: '/',
      method: ['GET'],
      handler: (_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(landingHtml(opts.oauthEnabled));
      },
    },
    imageRoute('/logo.png', LOGO),
    imageRoute('/icon.png', ICON),
  ];
}
