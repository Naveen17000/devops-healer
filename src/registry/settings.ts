import {
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from '../config.js';
import { safeWorkspaceKey } from './workspace.js';

/**
 * Per-workspace monitoring settings: where proactive alerts go, the thresholds
 * that trigger them, and the daily digest schedule. Scoped per workspace exactly
 * like the server registry (one file per workspace under SETTINGS_DIR), so one
 * org's alert routing is never visible to another.
 */

export interface WorkspaceSettings {
  /** Post proactive incident alerts when true and a channel is set. */
  alertsEnabled: boolean;
  /** Slack channel id alerts are posted to. */
  alertChannel?: string;
  /** 1-minute load average above which a host is "high load". */
  loadThreshold: number;
  /** Root-filesystem usage % above which a host is "disk full". */
  diskThreshold: number;
  /** Post a once-a-day fleet health digest. */
  digestEnabled: boolean;
  /** Hour (UTC, 0–23) the digest is posted. */
  digestHourUtc: number;
}

export const DEFAULT_SETTINGS: WorkspaceSettings = {
  alertsEnabled: false,
  loadThreshold: 8,
  diskThreshold: 90,
  digestEnabled: false,
  digestHourUtc: 9,
};

const dir = resolve(config.SETTINGS_DIR);

interface CacheEntry {
  settings: WorkspaceSettings;
  mtimeMs: number;
}
const cache = new Map<string, CacheEntry>();

function fileFor(ws: string): string {
  return join(dir, `${safeWorkspaceKey(ws)}.json`);
}

export function getSettings(ws: string): WorkspaceSettings {
  const filePath = fileFor(ws);
  let mtimeMs: number;
  try {
    mtimeMs = statSync(filePath).mtimeMs;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
  const cached = cache.get(ws);
  if (cached && cached.mtimeMs === mtimeMs) return cached.settings;

  let settings = { ...DEFAULT_SETTINGS };
  try {
    const raw = readFileSync(filePath, 'utf8').trim();
    if (raw) settings = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<WorkspaceSettings>) };
  } catch (e) {
    console.error(`[settings] failed to read ${filePath}:`, (e as Error).message);
  }
  cache.set(ws, { settings, mtimeMs });
  return settings;
}

export function updateSettings(ws: string, patch: Partial<WorkspaceSettings>): WorkspaceSettings {
  const next = { ...getSettings(ws), ...patch };
  mkdirSync(dir, { recursive: true });
  const filePath = fileFor(ws);
  const tmp = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  renameSync(tmp, filePath);
  let mtimeMs = -1;
  try {
    mtimeMs = statSync(filePath).mtimeMs;
  } catch {
    /* keep -1 */
  }
  cache.set(ws, { settings: next, mtimeMs });
  return next;
}
