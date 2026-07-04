import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { config } from '../config.js';
import { decryptSecret, encryptSecret } from './crypto.js';

/**
 * The persistent registry of managed servers, backed by a single JSON file
 * (`SERVERS_FILE`). This is the source of truth the App Home dashboard, the SSH
 * health monitor, and the MCP tools all read from.
 *
 * The app runs as more than one process (the Bolt app plus the stdio MCP server
 * it spawns), so reads are cached by file mtime: we only re-parse when the file
 * actually changed on disk, which keeps cross-process edits visible without a
 * disk read on every call. Writes are atomic (temp file + rename) so a crash
 * mid-write can never truncate the registry.
 */

export type AuthMethod = 'key' | 'password';

export interface Server {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  authMethod: AuthMethod;
  /** Encrypted-at-rest form (prefixed). Present only when authMethod === 'password'. */
  password?: string;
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
  prometheusInstance?: string;
  tags?: string[];
}

const filePath = resolve(config.SERVERS_FILE);

let cache: Server[] = [];
let cacheMtimeMs = -1;
let loaded = false;

function load(): Server[] {
  let mtimeMs: number;
  try {
    mtimeMs = statSync(filePath).mtimeMs;
  } catch {
    // No file yet — treat as an empty registry.
    cache = [];
    cacheMtimeMs = -1;
    loaded = true;
    return cache;
  }

  if (loaded && mtimeMs === cacheMtimeMs) return cache;

  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    const parsed = raw ? (JSON.parse(raw) as Server[]) : [];
    cache = Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error(`[registry] failed to read ${filePath}:`, (e as Error).message);
    cache = [];
  }
  cacheMtimeMs = mtimeMs;
  loaded = true;
  return cache;
}

function persist(servers: Server[]): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(servers, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath); // atomic on POSIX
  cache = servers;
  try {
    cacheMtimeMs = statSync(filePath).mtimeMs;
  } catch {
    cacheMtimeMs = -1;
  }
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

export function listServers(): Server[] {
  return load().slice();
}

export function getServer(id: string): Server | undefined {
  return load().find((s) => s.id === id);
}

/** Resolve by id first, then by case-insensitive name — handy for `/devops status <name>`. */
export function resolveServer(idOrName: string): Server | undefined {
  const servers = load();
  const lower = idOrName.toLowerCase();
  return (
    servers.find((s) => s.id === idOrName) ??
    servers.find((s) => s.name.toLowerCase() === lower)
  );
}

function normalize(input: ServerInput, existing?: Server): {
  authMethod: AuthMethod;
  password?: string;
} {
  const authMethod = input.authMethod ?? existing?.authMethod ?? 'key';
  if (authMethod !== 'password') {
    return { authMethod, password: undefined };
  }
  // Password auth: encrypt a freshly provided password, otherwise keep the
  // existing (already-encrypted) one on an edit that left the field blank.
  const password =
    input.password && input.password.length > 0
      ? encryptSecret(input.password)
      : existing?.password;
  return { authMethod, password };
}

export function addServer(input: ServerInput): Server {
  const servers = load().slice();
  const now = new Date().toISOString();
  const { authMethod, password } = normalize(input);
  const server: Server = {
    id: uniqueId(slugify(input.name), servers),
    name: input.name.trim(),
    host: input.host.trim(),
    port: input.port ?? 22,
    user: (input.user || config.SSH_DEFAULT_USER || '').trim(),
    authMethod,
    ...(password ? { password } : {}),
    ...(input.prometheusInstance
      ? { prometheusInstance: input.prometheusInstance.trim() }
      : {}),
    ...(input.tags && input.tags.length ? { tags: input.tags } : {}),
    createdAt: now,
    updatedAt: now,
  };
  servers.push(server);
  persist(servers);
  return server;
}

export function updateServer(id: string, input: ServerInput): Server {
  const servers = load().slice();
  const idx = servers.findIndex((s) => s.id === id);
  if (idx === -1) throw new Error(`No server with id "${id}".`);

  const existing = servers[idx];
  const { authMethod, password } = normalize(input, existing);
  const updated: Server = {
    ...existing,
    name: input.name.trim(),
    host: input.host.trim(),
    port: input.port ?? existing.port,
    user: (input.user || config.SSH_DEFAULT_USER || existing.user || '').trim(),
    authMethod,
    prometheusInstance: input.prometheusInstance?.trim() || undefined,
    tags: input.tags && input.tags.length ? input.tags : undefined,
    updatedAt: new Date().toISOString(),
  };
  // Assign password explicitly so switching to key-auth clears it.
  if (password) updated.password = password;
  else delete updated.password;

  servers[idx] = updated;
  persist(servers);
  return updated;
}

export function removeServer(id: string): boolean {
  const servers = load();
  const next = servers.filter((s) => s.id !== id);
  if (next.length === servers.length) return false;
  persist(next);
  return true;
}

/** Decrypt a server's stored password for use by the SSH client. */
export function getServerPassword(server: Server): string | undefined {
  if (server.authMethod !== 'password' || !server.password) return undefined;
  return decryptSecret(server.password);
}
