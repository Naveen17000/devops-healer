import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from '../config.js';
import { decryptSecret, encryptSecret } from './crypto.js';
import { generateKeypair } from './identity.js';
import { safeWorkspaceKey } from './workspace.js';

/**
 * The persistent registry of managed servers. Each workspace has its own JSON
 * file (`SERVERS_DIR/<key>.json`), so servers registered in one Slack workspace
 * are never visible to another — the registry is the isolation boundary the App
 * Home dashboard, the SSH health monitor, and the MCP tools all read from.
 *
 * The app runs as more than one process (the Bolt app plus the per-workspace
 * stdio MCP servers it spawns), so reads are cached by file mtime: we only
 * re-parse when the file actually changed on disk, which keeps cross-process
 * edits visible without a disk read on every call. Writes are atomic (temp file
 * + rename) so a crash mid-write can never truncate a registry.
 */

/**
 * How the app authenticates SSH to a server:
 *  - `password`   — a stored (encrypted) password.
 *  - `privatekey` — a stored (encrypted) private key the user pasted, for a
 *                   server the app doesn't otherwise have access to.
 *  - `botkey`     — the app's own generated key (user adds the bot's public key
 *                   to the server's authorized_keys); falls back to an SSH agent
 *                   or a default key on the host if present.
 * Legacy rows may carry `key`; treat it as `botkey` (see resolveAuthMethod).
 */
export type AuthMethod = 'password' | 'privatekey' | 'botkey';

export interface Server {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  authMethod: AuthMethod;
  /** Encrypted-at-rest password. Present only when authMethod === 'password'. */
  password?: string;
  /** Encrypted-at-rest private key (PEM). Present only for authMethod === 'privatekey'. */
  privateKey?: string;
  /** Encrypted-at-rest passphrase for the private key, if any. */
  passphrase?: string;
  /**
   * Per-server bot key (authMethod === 'botkey'). Each server gets its own
   * ed25519 keypair so one leaked key never exposes other servers. The public
   * key is stored in the clear (it's meant to be shown and authorized); the
   * private key is encrypted at rest like other secrets. Legacy botkey rows may
   * lack these — SSH falls back to the global identity key for them.
   */
  botPublicKey?: string;
  /** Encrypted-at-rest private key for this server's bot key. */
  botPrivateKey?: string;
  /**
   * Pinned SSH host-key fingerprint (e.g. `SHA256:…`), recorded on the first
   * successful connect (trust-on-first-use). Later connects verify against it
   * and refuse on a mismatch. Cleared when the host/IP changes.
   */
  hostFingerprint?: string;
  /** node_exporter `instance` label, if it differs from host. */
  prometheusInstance?: string;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

/** Fields accepted from the dashboard when creating/updating a server. */
export interface ServerInput {
  name: string;
  host: string;
  port?: number;
  user?: string;
  authMethod?: AuthMethod;
  /** Plaintext password; encrypted by the store before it touches disk. */
  password?: string;
  /** Plaintext private key (PEM); encrypted by the store before it touches disk. */
  privateKey?: string;
  /** Plaintext passphrase for the private key; encrypted before storage. */
  passphrase?: string;
  prometheusInstance?: string;
  tags?: string[];
}

/** Resolve a server's auth method, mapping the legacy `key` value to `botkey`. */
export function resolveAuthMethod(server: Server): AuthMethod {
  const m = server.authMethod as string;
  return m === 'password' || m === 'privatekey' || m === 'botkey' ? m : 'botkey';
}

const dir = resolve(config.SERVERS_DIR);

interface CacheEntry {
  servers: Server[];
  mtimeMs: number;
}
const cache = new Map<string, CacheEntry>();

function fileFor(ws: string): string {
  return join(dir, `${safeWorkspaceKey(ws)}.json`);
}

/**
 * One-time migration of the pre-isolation global registry into a workspace.
 * Runs at most once (guarded by the target file not yet existing), and only when
 * LEGACY_SERVERS_WORKSPACE names the workspace that should inherit it.
 */
let migrationChecked = false;
function migrateLegacyOnce(): void {
  if (migrationChecked) return;
  migrationChecked = true;
  const target = config.LEGACY_SERVERS_WORKSPACE;
  if (!target) return;
  const legacyPath = resolve(config.SERVERS_FILE);
  const targetPath = fileFor(target);
  if (!existsSync(legacyPath) || existsSync(targetPath)) return;
  try {
    const raw = readFileSync(legacyPath, 'utf8').trim();
    const parsed = raw ? (JSON.parse(raw) as Server[]) : [];
    if (!Array.isArray(parsed)) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(targetPath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
    renameSync(legacyPath, `${legacyPath}.migrated`);
    console.error(
      `[registry] migrated ${parsed.length} server(s) from ${legacyPath} into workspace "${target}".`,
    );
  } catch (e) {
    console.error('[registry] legacy migration failed:', (e as Error).message);
  }
}

function load(ws: string): Server[] {
  migrateLegacyOnce();
  const filePath = fileFor(ws);
  let mtimeMs: number;
  try {
    mtimeMs = statSync(filePath).mtimeMs;
  } catch {
    // No file yet for this workspace — treat as an empty registry.
    cache.set(ws, { servers: [], mtimeMs: -1 });
    return [];
  }

  const cached = cache.get(ws);
  if (cached && cached.mtimeMs === mtimeMs) return cached.servers;

  let servers: Server[] = [];
  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    const parsed = raw ? (JSON.parse(raw) as Server[]) : [];
    servers = Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error(`[registry] failed to read ${filePath}:`, (e as Error).message);
    servers = [];
  }
  cache.set(ws, { servers, mtimeMs });
  return servers;
}

function persist(ws: string, servers: Server[]): void {
  mkdirSync(dir, { recursive: true });
  const filePath = fileFor(ws);
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(servers, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath); // atomic on POSIX
  let mtimeMs = -1;
  try {
    mtimeMs = statSync(filePath).mtimeMs;
  } catch {
    /* keep -1 */
  }
  cache.set(ws, { servers, mtimeMs });
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'server'
  );
}

function uniqueId(base: string, existing: Server[]): string {
  const taken = new Set(existing.map((s) => s.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Every workspace that currently has a registry file on disk. */
export function listWorkspaces(): string[] {
  migrateLegacyOnce();
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -'.json'.length));
  } catch {
    return [];
  }
}

export function listServers(ws: string): Server[] {
  return load(ws).slice();
}

export function getServer(ws: string, id: string): Server | undefined {
  return load(ws).find((s) => s.id === id);
}

/** Resolve by id first, then by case-insensitive name — handy for `/devops status <name>`. */
export function resolveServer(ws: string, idOrName: string): Server | undefined {
  const servers = load(ws);
  const lower = idOrName.toLowerCase();
  return (
    servers.find((s) => s.id === idOrName) ??
    servers.find((s) => s.name.toLowerCase() === lower)
  );
}

interface NormalizedSecrets {
  authMethod: AuthMethod;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  botPublicKey?: string;
  botPrivateKey?: string;
}

function normalize(input: ServerInput, existing?: Server): NormalizedSecrets {
  const authMethod = input.authMethod ?? existing?.authMethod ?? 'botkey';

  if (authMethod === 'password') {
    // Encrypt a freshly provided password, else keep the existing (already
    // encrypted) one on an edit that left the field blank.
    const password =
      input.password && input.password.length > 0
        ? encryptSecret(input.password)
        : existing?.password;
    return { authMethod, password };
  }

  if (authMethod === 'privatekey') {
    const providedKey = Boolean(input.privateKey && input.privateKey.length > 0);
    const privateKey = providedKey ? encryptSecret(input.privateKey!) : existing?.privateKey;
    // A new passphrase replaces; blank-on-new-key clears; blank-on-edit keeps.
    const passphrase =
      input.passphrase && input.passphrase.length > 0
        ? encryptSecret(input.passphrase)
        : providedKey
          ? undefined
          : existing?.passphrase;
    return { authMethod, privateKey, passphrase };
  }

  // botkey — the app authenticates with a per-server generated key whose PUBLIC
  // half the user authorizes on their host. Reuse the existing keypair across
  // edits (so an already-authorized key keeps working); generate one only when
  // the server has none yet (new server, or an edit switching auth to botkey).
  if (existing?.botPublicKey && existing.botPrivateKey) {
    return {
      authMethod,
      botPublicKey: existing.botPublicKey,
      botPrivateKey: existing.botPrivateKey,
    };
  }
  const kp = generateKeypair(`devops-healer:${input.name.trim() || 'server'}`);
  return {
    authMethod,
    botPublicKey: kp.publicKey,
    botPrivateKey: encryptSecret(kp.privateKey),
  };
}

export function addServer(ws: string, input: ServerInput): Server {
  const servers = load(ws).slice();
  const now = new Date().toISOString();
  const { authMethod, password, privateKey, passphrase, botPublicKey, botPrivateKey } =
    normalize(input);
  const server: Server = {
    id: uniqueId(slugify(input.name), servers),
    name: input.name.trim(),
    host: input.host.trim(),
    port: input.port ?? 22,
    user: (input.user || config.SSH_DEFAULT_USER || '').trim(),
    authMethod,
    ...(password ? { password } : {}),
    ...(privateKey ? { privateKey } : {}),
    ...(passphrase ? { passphrase } : {}),
    ...(botPublicKey ? { botPublicKey } : {}),
    ...(botPrivateKey ? { botPrivateKey } : {}),
    ...(input.prometheusInstance
      ? { prometheusInstance: input.prometheusInstance.trim() }
      : {}),
    ...(input.tags && input.tags.length ? { tags: input.tags } : {}),
    createdAt: now,
    updatedAt: now,
  };
  servers.push(server);
  persist(ws, servers);
  return server;
}

export function updateServer(ws: string, id: string, input: ServerInput): Server {
  const servers = load(ws).slice();
  const idx = servers.findIndex((s) => s.id === id);
  if (idx === -1) throw new Error(`No server with id "${id}".`);

  const existing = servers[idx];
  const { authMethod, password, privateKey, passphrase, botPublicKey, botPrivateKey } =
    normalize(input, existing);
  const newHost = input.host.trim();
  const updated: Server = {
    ...existing,
    name: input.name.trim(),
    host: newHost,
    port: input.port ?? existing.port,
    user: (input.user || config.SSH_DEFAULT_USER || existing.user || '').trim(),
    authMethod,
    prometheusInstance: input.prometheusInstance?.trim() || undefined,
    tags: input.tags && input.tags.length ? input.tags : undefined,
    updatedAt: new Date().toISOString(),
  };
  // Assign secrets explicitly so switching auth method clears the unused ones.
  if (password) updated.password = password;
  else delete updated.password;
  if (privateKey) updated.privateKey = privateKey;
  else delete updated.privateKey;
  if (passphrase) updated.passphrase = passphrase;
  else delete updated.passphrase;
  if (botPublicKey) updated.botPublicKey = botPublicKey;
  else delete updated.botPublicKey;
  if (botPrivateKey) updated.botPrivateKey = botPrivateKey;
  else delete updated.botPrivateKey;
  // A changed host/IP invalidates the pinned host key — drop it so the next
  // connect re-pins (trust-on-first-use) instead of hard-failing on a mismatch.
  if (newHost !== existing.host) delete updated.hostFingerprint;

  servers[idx] = updated;
  persist(ws, servers);
  return updated;
}

export function removeServer(ws: string, id: string): boolean {
  const servers = load(ws);
  const next = servers.filter((s) => s.id !== id);
  if (next.length === servers.length) return false;
  persist(ws, next);
  return true;
}

/** Decrypt a server's stored password for use by the SSH client. */
export function getServerPassword(server: Server): string | undefined {
  if (server.authMethod !== 'password' || !server.password) return undefined;
  return decryptSecret(server.password);
}

/** Decrypt a server's stored private key (PEM) for use by the SSH client. */
export function getServerPrivateKey(server: Server): string | undefined {
  if (!server.privateKey) return undefined;
  return decryptSecret(server.privateKey);
}

/** Decrypt a server's stored private-key passphrase, if any. */
export function getServerPassphrase(server: Server): string | undefined {
  if (!server.passphrase) return undefined;
  return decryptSecret(server.passphrase);
}

/** Decrypt a server's per-server bot private key (botkey auth), if present. */
export function getServerBotPrivateKey(server: Server): string | undefined {
  if (!server.botPrivateKey) return undefined;
  return decryptSecret(server.botPrivateKey);
}

/**
 * Pin a server's SSH host-key fingerprint (trust-on-first-use). No-op if the
 * server is gone or the fingerprint is already what we have. Called from the
 * SSH callers (monitor / playbooks) after the first successful connect.
 */
export function setHostFingerprint(ws: string, id: string, fingerprint: string): void {
  const servers = load(ws).slice();
  const idx = servers.findIndex((s) => s.id === id);
  if (idx === -1 || servers[idx].hostFingerprint === fingerprint) return;
  servers[idx] = { ...servers[idx], hostFingerprint: fingerprint };
  persist(ws, servers);
}
