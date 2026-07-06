import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'ssh2';
import { config } from '../config.js';
import {
  getServerPassphrase,
  getServerPassword,
  getServerPrivateKey,
  resolveAuthMethod,
  type Server,
} from '../registry/store.js';
import { getAppPrivateKey } from '../registry/identity.js';

/**
 * SSH access to managed servers: a low-level `runCommand` (used by the allowlist
 * playbooks) and a `checkServer` liveness probe built on top of it.
 *
 * Default auth is credential-less to us: the app host's public key is already
 * deployed on the target, so ssh2 authenticates via the running SSH agent
 * (SSH_AUTH_SOCK) or a default private key on disk. A server configured for
 * password auth uses its decrypted stored password, including answering
 * keyboard-interactive (PAM) prompts the way the `ssh` CLI does.
 *
 * Everything is bounded by SSH_TIMEOUT_MS so a black-holed host can't wedge a
 * caller. Command output is capped so we never dump megabytes into the LLM.
 */

const MAX_OUTPUT_CHARS = 8_000;

export interface CommandResult {
  /** True only when the remote command exited 0. */
  ok: boolean;
  /** Remote exit code, or null if the command never ran (connect/timeout error). */
  code: number | null;
  stdout: string;
  stderr: string;
  /** Connection/auth/timeout-level failure (distinct from a non-zero exit code). */
  error?: string;
  durationMs: number;
}

export interface SshCheckResult {
  reachable: boolean;
  latencyMs: number;
  /** Seconds since boot, from /proc/uptime. Null if it couldn't be read. */
  uptimeSeconds: number | null;
  /** 1-minute load average, if parseable. */
  load1: number | null;
  /** Root-filesystem usage %, from `df -P /`. Null if it couldn't be read. */
  diskPercent: number | null;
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
  const method = resolveAuthMethod(server);

  if (method === 'password') {
    const password = getServerPassword(server);
    if (!password) {
      throw new Error('Password auth is configured but no password is stored.');
    }
    // tryKeyboard lets us also satisfy servers that offer keyboard-interactive
    // (PAM) instead of the plain `password` method.
    return { password, tryKeyboard: true };
  }

  if (method === 'privatekey') {
    const privateKey = getServerPrivateKey(server);
    if (!privateKey) {
      throw new Error('Private-key auth is configured but no key is stored.');
    }
    const passphrase = getServerPassphrase(server);
    return { privateKey, ...(passphrase ? { passphrase } : {}) };
  }

  // botkey: prefer a host SSH agent or default key if present, otherwise use the
  // app's own generated identity key (whose public key the user authorized on
  // their server). This never throws — the identity key is always available.
  if (process.env.SSH_AUTH_SOCK) {
    return { agent: process.env.SSH_AUTH_SOCK };
  }
  const key = defaultPrivateKey();
  if (key) return { privateKey: key };
  return { privateKey: getAppPrivateKey() };
}

/** Open an authenticated SSH connection. Resolves on `ready`; caller must `end()`. */
function openConnection(server: Server, timeoutMs: number): Promise<Client> {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        conn.end();
      } catch {
        /* ignore */
      }
      reject(new Error(`Timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    let auth: Record<string, unknown>;
    try {
      auth = buildAuth(server);
    } catch (e) {
      clearTimeout(timer);
      return reject(e as Error);
    }

    if (auth.tryKeyboard && typeof auth.password === 'string') {
      const pw = auth.password;
      conn.on('keyboard-interactive', (_n, _i, _l, prompts, finish) =>
        finish(prompts.map(() => pw)),
      );
    }

    conn.on('ready', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(conn);
    });
    // Also swallows post-ready errors (settled=true makes this a no-op) so ssh2
    // never throws on an unhandled 'error' event.
    conn.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    try {
      conn.connect({
        host: server.host,
        port: server.port,
        username: server.user,
        readyTimeout: timeoutMs,
        ...auth,
      });
    } catch (e) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e as Error);
    }
  });
}

function cap(s: string): string {
  return s.length > MAX_OUTPUT_CHARS
    ? s.slice(0, MAX_OUTPUT_CHARS) + `\n…[truncated, ${s.length} chars total]`
    : s;
}

/** Run one command on a server over SSH and capture stdout/stderr/exit code. */
export async function runCommand(
  server: Server,
  command: string,
  timeoutMs: number = config.SSH_TIMEOUT_MS,
): Promise<CommandResult> {
  const start = Date.now();
  let conn: Client;
  try {
    conn = await openConnection(server, timeoutMs);
  } catch (e) {
    return {
      ok: false,
      code: null,
      stdout: '',
      stderr: '',
      error: (e as Error).message,
      durationMs: Date.now() - start,
    };
  }

  return new Promise<CommandResult>((resolve) => {
    let settled = false;
    const finish = (r: Omit<CommandResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        conn.end();
      } catch {
        /* ignore */
      }
      resolve({ ...r, durationMs: Date.now() - start });
    };
    const timer = setTimeout(
      () =>
        finish({
          ok: false,
          code: null,
          stdout: '',
          stderr: '',
          error: `Command timed out after ${timeoutMs}ms`,
        }),
      timeoutMs,
    );

    conn.on('error', (err) =>
      finish({ ok: false, code: null, stdout: '', stderr: '', error: err.message }),
    );

    conn.exec(command, (err, stream) => {
      if (err) {
        return finish({
          ok: false,
          code: null,
          stdout: '',
          stderr: '',
          error: `exec failed: ${err.message}`,
        });
      }
      let stdout = '';
      let stderr = '';
      stream
        .on('close', (code: number | null) => {
          finish({
            ok: (code ?? 1) === 0,
            code: code ?? null,
            stdout: cap(stdout),
            stderr: cap(stderr),
          });
        })
        .on('data', (d: Buffer) => {
          stdout += d.toString();
        });
      stream.stderr.on('data', (d: Buffer) => {
        stderr += d.toString();
      });
    });
  });
}

function parseLoad1(uptimeOutput: string): number | null {
  const m = uptimeOutput.match(/load average[s]?:\s*([\d.]+)/i);
  return m ? Number(m[1]) : null;
}

function parseUptimeSeconds(procUptime: string): number | null {
  const first = parseFloat(procUptime.trim().split(/\s+/)[0]);
  return Number.isFinite(first) ? Math.round(first) : null;
}

/** Root-fs usage % from a `df -P /` last line, e.g. "... 90% /" -> 90. */
function parseDiskPercent(dfOutput: string): number | null {
  const m = dfOutput.match(/(\d{1,3})%/);
  return m ? Number(m[1]) : null;
}

/** SSH reachability + liveness probe: connects and reads uptime, load, and disk. */
export async function checkServer(server: Server): Promise<SshCheckResult> {
  const r = await runCommand(
    server,
    'cat /proc/uptime; echo "---"; uptime; echo "---"; df -P / | tail -1',
    config.SSH_TIMEOUT_MS,
  );
  const checkedAt = new Date().toISOString();

  // A connection-level error means SSH itself is unreachable. A non-zero exit
  // code with output still means we authenticated, so the host is reachable.
  if (r.error) {
    return {
      reachable: false,
      latencyMs: r.durationMs,
      uptimeSeconds: null,
      load1: null,
      diskPercent: null,
      error: r.error,
      checkedAt,
    };
  }

  const [procUptime = '', uptimeOut = '', dfOut = ''] = r.stdout.split('---');
  return {
    reachable: true,
    latencyMs: r.durationMs,
    uptimeSeconds: parseUptimeSeconds(procUptime),
    load1: parseLoad1(uptimeOut),
    diskPercent: parseDiskPercent(dfOut),
    checkedAt,
  };
}
