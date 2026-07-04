import { config } from '../config.js';
import { listServers, type Server } from '../registry/store.js';
import { checkServer, type SshCheckResult } from './ssh.js';

/**
 * Background SSH health monitor. Polls every registered server on a fixed
 * cadence, caches the latest result per server in memory, and notifies
 * subscribers (e.g. the App Home view) whenever results change so the
 * dashboard can re-render without the user reopening it.
 *
 * Results are in-memory only — there is no history persistence in v1.
 */

const results = new Map<string, SshCheckResult>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;

/** Latest cached result for a server, if it has been checked this session. */
export function getResult(id: string): SshCheckResult | undefined {
  return results.get(id);
}

export function getResults(): Map<string, SshCheckResult> {
  return results;
}

/** Subscribe to result updates. Returns an unsubscribe function. */
export function onUpdate(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error('[monitor] listener error:', (e as Error).message);
    }
  }
}

async function runCheck(server: Server, shouldNotify: boolean): Promise<SshCheckResult> {
  const result = await checkServer(server);
  results.set(server.id, result);
  if (shouldNotify) notify();
  return result;
}

/** Check a single server on demand (e.g. the "Check now" button). Notifies subscribers. */
export function checkNow(server: Server): Promise<SshCheckResult> {
  return runCheck(server, true);
}

/** Check every registered server. Prunes cache entries for deleted servers. */
export async function checkAll(): Promise<void> {
  if (running) return; // don't overlap slow sweeps
  running = true;
  try {
    const servers = listServers();
    const ids = new Set(servers.map((s) => s.id));
    for (const id of results.keys()) {
      if (!ids.has(id)) results.delete(id);
    }
    await Promise.all(servers.map((s) => runCheck(s, false)));
    notify();
  } finally {
    running = false;
  }
}

export function startMonitor(): void {
  if (!config.HEALTH_MONITOR_ENABLED) {
    console.error('[monitor] disabled (HEALTH_MONITOR_ENABLED=false)');
    return;
  }
  if (timer) return;
  // Kick off an immediate sweep, then repeat on the configured interval.
  void checkAll();
  timer = setInterval(() => void checkAll(), config.HEALTH_CHECK_INTERVAL);
  console.error(
    `[monitor] started — polling every ${config.HEALTH_CHECK_INTERVAL}ms`,
  );
}

export function stopMonitor(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
