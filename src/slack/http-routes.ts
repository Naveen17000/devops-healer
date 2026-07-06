import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import type { ServerResponse } from 'node:http';

/**
 * Plain HTTP routes served alongside Slack. Bolt starts an HTTP listener (on
 * SLACK_OAUTH_PORT) whenever custom routes are present — even in Socket Mode —
 * so these work in every auth mode:
 *
 *   GET /healthz   — liveness probe (JSON 200)
 *   GET /          — branded landing page + "Add to Slack" (the install landing page)
 *   GET /privacy   — privacy policy (required for Slack Marketplace / submission)
 *   GET /support   — support / contact page
 *   GET /logo.png  — the full DevOps Healer lockup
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
const SUPPORT_EMAIL = 'sachiniyyappan@gmail.com';
const GITHUB_URL = 'https://github.com/cmd-sachin';

const assetsDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../assets');
function loadAsset(name: string): Buffer | null {
  try {
    return readFileSync(resolve(assetsDir, name));
  } catch {
    return null;
  }
}
const LOGO = loadAsset('logo-512.png');
const ICON = loadAsset('icon-512.png');

/** Shared page shell: brand styling for the centered landing card and the docs. */
function shell(title: string, inner: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; margin: 0;
         background: ${BRAND.ink}; color: #e8e8e8; }
  a { color: #7fb0ff; } a:hover { color: ${BRAND.green}; }
  .center { display: grid; place-items: center; min-height: 100vh; }
  .card { max-width: 34rem; padding: 2.5rem; text-align: center; }
  img.logo { width: 120px; height: 120px; border-radius: 24px; background: #fff;
             padding: 12px; box-shadow: 0 8px 30px rgba(0,0,0,.35); }
  h1 { margin: 1.25rem 0 .25rem; font-size: 1.6rem;
       background: linear-gradient(90deg, ${BRAND.blue}, ${BRAND.green});
       -webkit-background-clip: text; background-clip: text; color: transparent; }
  p { color: #b9bbbe; }
  .btn { display: inline-block; margin-top: 1rem; padding: .7rem 1.4rem; border-radius: 10px;
         background: ${BRAND.blue}; color: #fff; text-decoration: none; font-weight: 600; }
  .btn:hover { background: ${BRAND.green}; }
  .hint { font-size: .9rem; margin-top: .75rem; }
  .doc { max-width: 46rem; margin: 0 auto; padding: 3rem 1.5rem 4rem; }
  .doc h1 { font-size: 1.9rem; }
  .doc h2 { color: #fff; font-size: 1.15rem; margin: 2rem 0 .5rem; }
  .doc .updated { font-size: .85rem; color: #8b8f96; margin-top: -.25rem; }
  .doc ul { padding-left: 1.2rem; } .doc li { margin: .3rem 0; }
  .doc .back { display: inline-block; margin-bottom: 1.5rem; font-size: .9rem; }
</style></head>
<body>${inner}</body></html>`;
}

export function landingHtml(oauthEnabled: boolean): string {
  const cta = oauthEnabled
    ? `<a class="btn" href="/slack/install">Add to Slack</a>
       <p class="hint">One click installs DevOps Healer into your workspace.</p>
       <p class="hint"><a href="/privacy">Privacy</a> · <a href="/support">Support</a></p>`
    : `<p class="hint">Running in single-workspace mode.</p>`;
  return shell(
    'DevOps Healer',
    `<div class="center"><div class="card">
      <img class="logo" src="/icon.png" alt="DevOps Healer logo">
      <h1>DevOps Healer</h1>
      <p>An AI SRE for Slack: monitor your servers, get proactive incident alerts, and run
         confirmation-gated remediation — without leaving your channels.</p>
      ${cta}
    </div></div>`,
  );
}

function privacyHtml(): string {
  return shell(
    'DevOps Healer — Privacy Policy',
    `<div class="doc">
      <a class="back" href="/">← DevOps Healer</a>
      <h1>Privacy Policy</h1>
      <p class="updated">Last updated: July 2026</p>
      <p>DevOps Healer is an SRE assistant that runs inside Slack. This policy explains what it
         stores, why, and how to remove it.</p>

      <h2>What we store</h2>
      <ul>
        <li><strong>Slack identifiers</strong> — your workspace and user IDs and the bot token
            issued at install, used to authenticate API calls and route responses (one record
            per workspace).</li>
        <li><strong>Server registry</strong> — the servers you add (name, host, port, user, tags)
            and any credentials you provide (password or private key), <strong>encrypted at rest
            with AES-256-GCM</strong>.</li>
        <li><strong>Health data</strong> — SSH reachability, uptime, load and disk metrics
            collected on a schedule; held in memory, not archived.</li>
        <li><strong>Message content</strong> — only messages in which you interact with the bot
            (mentions, DMs, slash commands) are processed to answer your request. We do not
            archive channel history.</li>
      </ul>

      <h2>What we don't do</h2>
      <ul>
        <li>We never sell or share your data with third parties.</li>
        <li>We never run a state-changing action on your servers without your explicit in-Slack
            confirmation.</li>
      </ul>

      <h2>Data isolation &amp; retention</h2>
      <ul>
        <li>Each Slack workspace's servers and settings are isolated from every other workspace.</li>
        <li>Data lives on the operator's own server instance. Removing a server in the dashboard
            deletes its record; uninstalling the app removes its installation record.</li>
      </ul>

      <h2>AI processing</h2>
      <p>Your requests and the metrics gathered to answer them are sent to Google Gemini to
         generate responses. Your data is not used to train models.</p>

      <h2>Contact</h2>
      <p>Questions or data requests: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></p>
    </div>`,
  );
}

function supportHtml(): string {
  return shell(
    'DevOps Healer — Support',
    `<div class="doc">
      <a class="back" href="/">← DevOps Healer</a>
      <h1>Support</h1>
      <p>Need help with DevOps Healer? We're happy to assist.</p>

      <h2>Getting started</h2>
      <ul>
        <li><a href="/slack/install">Add DevOps Healer to your workspace</a>.</li>
        <li>Open the app's <strong>Home</strong> tab and choose <strong>Add Server</strong>.</li>
        <li>Pick an auth method (Bot SSH key, private key, or password) and add a host.</li>
        <li>Ask in a DM or with <code>/devops</code>, e.g. "how is web-1 doing?"</li>
      </ul>

      <h2>Contact</h2>
      <ul>
        <li>Email: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a></li>
        <li>GitHub: <a href="${GITHUB_URL}">github.com/cmd-sachin</a></li>
      </ul>

      <h2>Safety</h2>
      <p>DevOps Healer only runs allow-listed commands, and every state-changing action requires
         an explicit confirmation in Slack. See our <a href="/privacy">Privacy Policy</a>.</p>
    </div>`,
  );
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
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' });
      res.end(buf);
    },
  };
}

function htmlRoute(path: string, body: () => string): Route {
  return {
    path,
    method: ['GET'],
    handler: (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(body());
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
        res.end(JSON.stringify({ status: 'ok', oauth: opts.oauthEnabled, version: opts.version }));
      },
    },
    htmlRoute('/', () => landingHtml(opts.oauthEnabled)),
    htmlRoute('/privacy', privacyHtml),
    htmlRoute('/support', supportHtml),
    imageRoute('/logo.png', LOGO),
    imageRoute('/icon.png', ICON),
  ];
}
