import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { config } from '../config.js';

/**
 * Small helper for encrypting per-server SSH passwords at rest.
 *
 * When APP_SECRET is set we use AES-256-GCM with a random per-value salt + IV,
 * so the same password never serializes to the same ciphertext and the stored
 * value is tamper-evident (the GCM auth tag is verified on decrypt).
 *
 * When APP_SECRET is unset we degrade to plaintext and mark the value so
 * `decrypt` knows not to attempt an AES pass. This keeps the "just get started"
 * path working while making the weaker posture explicit on disk and in logs.
 */

const PLAINTEXT_PREFIX = 'plain:';
const ENCRYPTED_PREFIX = 'gcm:';

let warnedAboutPlaintext = false;

function deriveKey(salt: Buffer): Buffer {
  // APP_SECRET presence is checked by the caller via `hasSecret()`.
  return scryptSync(config.APP_SECRET as string, salt, 32);
}

export function hasSecret(): boolean {
  return typeof config.APP_SECRET === 'string' && config.APP_SECRET.length > 0;
}

/** Encrypt a secret for storage. Returns a self-describing, prefixed string. */
export function encryptSecret(plaintext: string): string {
  if (!hasSecret()) {
    if (!warnedAboutPlaintext) {
      console.error(
        '[registry] APP_SECRET is not set — SSH passwords are stored in PLAINTEXT. ' +
          'Set APP_SECRET in .env to encrypt them at rest.',
      );
      warnedAboutPlaintext = true;
    }
    return PLAINTEXT_PREFIX + plaintext;
  }

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveKey(salt), iv);
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  // salt.iv.tag.ciphertext, each base64, joined by ':'
  return (
    ENCRYPTED_PREFIX +
    [salt, iv, tag, ciphertext].map((b) => b.toString('base64')).join(':')
  );
}

/** Reverse `encryptSecret`. Throws if an encrypted value can't be authenticated. */
export function decryptSecret(stored: string): string {
  if (stored.startsWith(PLAINTEXT_PREFIX)) {
    return stored.slice(PLAINTEXT_PREFIX.length);
  }
  if (!stored.startsWith(ENCRYPTED_PREFIX)) {
    // Legacy / hand-edited value with no prefix: treat as plaintext.
    return stored;
  }
  if (!hasSecret()) {
    throw new Error(
      'Server password is encrypted but APP_SECRET is not set — cannot decrypt.',
    );
  }

  const body = stored.slice(ENCRYPTED_PREFIX.length);
  const parts = body.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted secret.');
  }
  const [salt, iv, tag, ciphertext] = parts.map((p) => Buffer.from(p, 'base64'));
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(salt), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
    'utf8',
  );
}
