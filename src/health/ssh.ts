import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'ssh2';
import { config } from '../config.js';
import { getServerPassword, type Server } from '../registry/store.js';

/**
 * SSH reachability + liveness check for a managed server.
 *
 * Default auth is credential-less to us: the app host's public key is already
 * deployed on the target, so we let ssh2 authenticate via the running SSH agent
 * (SSH_AUTH_SOCK) or a default private key on disk. A server configured for
 * password auth uses its decrypted stored password instead.
 *
 * The check opens a connection and runs `cat /proc/uptime` (uptime seconds) plus
 * a `uptime` parse for load average — cheap, read-only, and universally present
 * on Linux hosts. Everything is bounded by SSH_TIMEOUT_MS so a black-holed host
 * can't wedge the monitor loop.
 */

export interface SshCheckResult {
  reachable: boolean;
  latencyMs: number;
  /** Seconds since boot, from /proc/uptime. Null if it couldn't be read. */
  uptimeSeconds: number | null;
  /** 1-minute load average, if parseable. */
  load1: number | null;
  error?: string;
  checkedAt: string;
}

/** Read the first default private key we can find, for agent-less environments. */
function defaultPrivateKey(): Buffer | undefined {
  const candidates = ['id_ed25519', 'id_ecdsa', 'id_rsa'];
  for (const name of candidates) {
    try {
      return readFileSync(join(homedir(), '.ssh', name));
    } catch {
      // keep looking
    }
  }
  return undefined;
}

function buildAuth(server: Server): Record<string, unknown> {
  if (server.authMethod === 'password') {
    const password = getServerPassword(server);
    if (!password) {
      throw new Error('Password auth configured but no password is stored.');
    }
    // tryKeyboard lets us also satisfy servers that offer keyboard-interactive
    // (PAM) instead of the plain `password` method — the same path the `ssh`
    // CLI uses when it prompts you for a password. The interactive prompts are
    // answered in checkServer's keyboard-interactive handler.
    return { password, tryKeyboard: true };
  }

  // Key auth: prefer the SSH agent, fall back to a default private key file.
  if (process.env.SSH_AUTH_SOCK) {
    return { agent: process.env.SSH_AUTH_SOCK };
  }
  const key = defaultPrivateKey();
  if (key) return { privateKey: key };
  throw new Error(
    'No SSH agent (SSH_AUTH_SOCK) and no default key in ~/.ssh — cannot authenticate.',
  );
}

function parseLoad1(uptimeOutput: string): number | null {
  const m = uptimeOutput.match(/load average[s]?:\s*([\d.]+)/i);
  return m ? Number(m[1]) : null;
}

function parseUptimeSeconds(procUptime: string): number | null {
  const first = parseFloat(procUptime.trim().split(/\s+/)[0]);
  return Number.isFinite(first) ? Math.round(first) : null;
}

export function checkServer(server: Server): Promise<SshCheckResult> {
  const startedAt = Date.now();
  const timeoutMs = config.SSH_TIMEOUT_MS;

  return new Promise<SshCheckResult>((resolvePromise) => {
    const conn = new Client();
    let settled = false;

    const finish = (partial: Omit<SshCheckResult, 'latencyMs' | 'checkedAt'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        conn.end();
      } catch {
        /* already closing */
      }
      resolvePromise({
        ...partial,
        latencyMs: Date.now() - startedAt,
        checkedAt: new Date().toISOString(),
      });
    };

    const fail = (message: string) =>
      finish({ reachable: false, uptimeSeconds: null, load1: null, error: message });

    const timer = setTimeout(
      () => fail(`Timed out after ${timeoutMs}ms`),
      timeoutMs,
    );

    conn.on('ready', () => {
      // Run both reads in one shell invocation to keep it to a single channel.
      conn.exec(
        'cat /proc/uptime; echo "---"; uptime',
        (err, stream) => {
          if (err) return fail(`exec failed: ${err.message}`);
          let out = '';
          stream
            .on('close', () => {
              const [procUptime = '', uptimeOut = ''] = out.split('---');
              finish({
                reachable: true,
                uptimeSeconds: parseUptimeSeconds(procUptime),
                load1: parseLoad1(uptimeOut),
              });
            })
            .on('data', (d: Buffer) => {
              out += d.toString();
            });
          // stderr is non-fatal here; ignore it.
          stream.stderr.on('data', () => {});
        },
      );
    });

    conn.on('error', (err) => fail(err.message));

    let auth: Record<string, unknown>;
    try {
      auth = buildAuth(server);
    } catch (e) {
      return fail((e as Error).message);
    }

    // Answer keyboard-interactive prompts with the stored password so PAM-based
    // servers authenticate the same way the `ssh` CLI does.
    if (auth.tryKeyboard && typeof auth.password === 'string') {
      const pw = auth.password;
      conn.on(
        'keyboard-interactive',
        (_name, _instr, _lang, prompts, finish) => {
          finish(prompts.map(() => pw));
        },
      );
    }

    try {
      conn.connect({
        host: server.host,
        port: server.port,
        username: server.user,
        readyTimeout: timeoutMs,
        ...auth,
      });
    } catch (e) {
      fail((e as Error).message);
    }
  });
}
