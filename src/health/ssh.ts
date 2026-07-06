import { createHash } from 'node:crypto';
import { Client } from 'ssh2';
import { config } from '../config.js';
import {
  getServerBotPrivateKey,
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
 * Auth is resolved per server (see buildAuth): a `botkey` server authenticates
 * with its OWN generated private key, whose public half the user authorized in
 * the host's authorized_keys; legacy botkey rows fall back to the app's global
 * identity key. Password / private-key servers use their decrypted stored
 * credentials (password auth also answers keyboard-interactive PAM prompts).
 *
 * Every connect verifies the host key (see openConnection): the fingerprint is
 * pinned on first use and a later mismatch aborts the connection, so a swapped
 * or MITM'd host is refused rather than silently trusted (trust-on-first-use).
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
  /** OpenSSH SHA256 fingerprint of the host key seen this connect (if we handshook). */
  hostFingerprint?: string;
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
  /** OpenSSH SHA256 fingerprint of the host key seen this connect (if we handshook). */
  hostFingerprint?: string;
}

/** OpenSSH-style SHA256 fingerprint of a raw SSH public-key blob (e.g. a host key). */
function fingerprintOf(hostKey: Buffer): string {
  const digest = createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '');
  return `SHA256:${digest}`;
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

  // botkey: authenticate deterministically with THIS server's own generated key,
  // whose public half the user authorized in the host's authorized_keys. Legacy
  // botkey rows created before per-server keys fall back to the app's global
  // identity key. We intentionally do NOT probe SSH_AUTH_SOCK or ~/.ssh/id_* on
  // the app host — that made auth depend on the host's ambient state and risked
  // presenting a different key than the one shown to the user.
  const perServerKey = getServerBotPrivateKey(server);
  return { privateKey: perServerKey ?? getAppPrivateKey() };
}

/**
 * Open an authenticated SSH connection. Resolves on `ready` with the connection
 * and the host-key fingerprint observed during the handshake; caller must `end()`.
 *
 * Host-key verification is trust-on-first-use: if the server has a pinned
 * fingerprint we refuse a mismatch (swapped host / MITM); otherwise we accept
 * and report the fingerprint so the caller can pin it.
 */
function openConnection(
  server: Server,
  timeoutMs: number,
): Promise<{ conn: Client; observedFingerprint: string | null }> {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    let settled = false;
    let observedFingerprint: string | null = null;
    let hostKeyMismatch = false;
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
      resolve({ conn, observedFingerprint });
    });
    // Also swallows post-ready errors (settled=true makes this a no-op) so ssh2
    // never throws on an unhandled 'error' event. A refused host key surfaces
    // here too — we translate it into an explicit, actionable message.
    conn.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(
        hostKeyMismatch
          ? new Error(
              `Host key verification failed for ${server.host}: the server's SSH key changed ` +
                `(pinned ${server.hostFingerprint}, saw ${observedFingerprint}). If this host was ` +
                `legitimately rebuilt, edit the server (its pin clears when the host changes) to re-pin.`,
            )
          : err,
      );
    });

    try {
      conn.connect({
        host: server.host,
        port: server.port,
        username: server.user,
        readyTimeout: timeoutMs,
        // Trust-on-first-use: record the fingerprint the first time, refuse a
        // later mismatch. `key` is the raw host public-key blob.
        hostVerifier: (key: Buffer, verify: (valid: boolean) => void) => {
          observedFingerprint = fingerprintOf(key);
          if (server.hostFingerprint && observedFingerprint !== server.hostFingerprint) {
            hostKeyMismatch = true;
            verify(false);
          } else {
            verify(true);
          }
        },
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
  let observedFingerprint: string | null = null;
  try {
    const opened = await openConnection(server, timeoutMs);
    conn = opened.conn;
    observedFingerprint = opened.observedFingerprint;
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
    const finish = (r: Omit<CommandResult, 'durationMs' | 'hostFingerprint'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        conn.end();
      } catch {
        /* ignore */
      }
      resolve({
        ...r,
        durationMs: Date.now() - start,
        ...(observedFingerprint ? { hostFingerprint: observedFingerprint } : {}),
      });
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
      ...(r.hostFingerprint ? { hostFingerprint: r.hostFingerprint } : {}),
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
    ...(r.hostFingerprint ? { hostFingerprint: r.hostFingerprint } : {}),
  };
}
