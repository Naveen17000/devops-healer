import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import ssh2 from 'ssh2';
import { config } from '../config.js';

/**
 * The app's own SSH identity — an ed25519 keypair generated once and persisted.
 *
 * Users who don't want to hand us a private key can instead add the bot's PUBLIC
 * key to their server's `~/.ssh/authorized_keys` and choose "Bot SSH key" auth;
 * the app then connects with the matching private key. The public key is surfaced
 * in the Add-Server modal so it's copy-paste ready.
 */

const { utils } = ssh2;

let cached: { privateKey: string; publicKey: string } | null = null;

function load(): { privateKey: string; publicKey: string } {
  if (cached) return cached;
  const path = resolve(config.IDENTITY_FILE);
  try {
    cached = JSON.parse(readFileSync(path, 'utf8')) as { privateKey: string; publicKey: string };
    return cached;
  } catch {
    const kp = utils.generateKeyPairSync('ed25519', { comment: 'devops-healer' });
    cached = { privateKey: kp.private, publicKey: kp.public };
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(cached, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
    console.error(`[identity] generated bot SSH keypair at ${path}`);
    return cached;
  }
}

/** The bot's public key in `authorized_keys` format. */
export function getAppPublicKey(): string {
  return load().publicKey.trim();
}

/** The bot's private key (OpenSSH PEM) for the ssh2 client. */
export function getAppPrivateKey(): string {
  return load().privateKey;
}

/**
 * Generate a fresh, standalone ed25519 keypair — used for per-server bot keys so
 * each managed server has its own credential (least privilege / small blast
 * radius) rather than sharing the one global identity above. The caller stores
 * the public key (to show the user) and the private key (encrypted at rest).
 */
export function generateKeypair(comment = 'devops-healer'): {
  privateKey: string;
  publicKey: string;
} {
  const kp = utils.generateKeyPairSync('ed25519', { comment });
  return { privateKey: kp.private, publicKey: kp.public.trim() };
}

/** Force generation at boot so the keypair exists before any SSH attempt / MCP child. */
export function ensureIdentity(): void {
  load();
}
