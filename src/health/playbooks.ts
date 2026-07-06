import { config } from '../config.js';
import { resolveServer, setHostFingerprint } from '../registry/store.js';
import { runCommand, type CommandResult } from './ssh.js';

/**
 * The **allowlist**: the only commands the agent may run on managed servers.
 * Each playbook maps a stable id to a real shell command. Arbitrary shell is
 * never accepted — the agent picks a playbook id and (where needed) a strictly
 * validated argument, so nothing can be injected through a parameter.
 *
 * Add capabilities by extending PLAYBOOKS, not by widening the input.
 */

export interface PlaybookParam {
  name: 'service' | 'port' | 'container';
  required: boolean;
  description: string;
}

export interface PlaybookArgs {
  service?: string;
  port?: string;
  container?: string;
}

export interface Playbook {
  id: string;
  description: string;
  /** Whether the command changes state (gated by REMEDIATION_DRY_RUN). */
  mutating: boolean;
  params: PlaybookParam[];
  build(args: PlaybookArgs): string;
}

// Parameter validators. Each rejects anything outside a tight character set, so
// a parameter can never smuggle shell syntax into the built command.
const SERVICE_RE = /^[A-Za-z0-9._@:+-]+$/;
const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/; // docker name or id

function service(args: PlaybookArgs): string {
  const s = args.service?.trim() ?? '';
  if (!s) throw new Error('This playbook requires a "service" argument.');
  if (!SERVICE_RE.test(s)) {
    throw new Error(
      `Invalid service name "${s}" — allowed characters: letters, digits and . _ @ : + -`,
    );
  }
  return s;
}

function port(args: PlaybookArgs): string {
  const p = args.port?.trim() ?? '';
  if (!p) throw new Error('This playbook requires a "port" argument.');
  if (!/^\d{1,5}$/.test(p) || Number(p) < 1 || Number(p) > 65535) {
    throw new Error(`Invalid port "${p}" — must be a number between 1 and 65535.`);
  }
  return p;
}

function container(args: PlaybookArgs): string {
  const c = args.container?.trim() ?? '';
  if (!c) throw new Error('This playbook requires a "container" argument.');
  if (!CONTAINER_RE.test(c)) {
    throw new Error(
      `Invalid container name "${c}" — allowed characters: letters, digits and _ . -`,
    );
  }
  return c;
}

export const PLAYBOOKS: Record<string, Playbook> = {
  // --- read-only diagnostics ---
  uptime: {
    id: 'uptime',
    description: 'System uptime and load average',
    mutating: false,
    params: [],
    build: () => 'uptime',
  },
  disk_usage: {
    id: 'disk_usage',
    description: 'Disk usage of mounted filesystems (df -h)',
    mutating: false,
    params: [],
    build: () => 'df -h',
  },
  memory: {
    id: 'memory',
    description: 'Memory and swap usage (free -h)',
    mutating: false,
    params: [],
    build: () => 'free -h',
  },
  cpu_top: {
    id: 'cpu_top',
    description: 'Top 15 processes by CPU usage',
    mutating: false,
    params: [],
    build: () => 'ps -eo pid,ppid,user,%cpu,%mem,cmd --sort=-%cpu | head -n 16',
  },
  running_services: {
    id: 'running_services',
    description: 'List running systemd services',
    mutating: false,
    params: [],
    build: () =>
      'systemctl list-units --type=service --state=running --no-pager --no-legend | head -n 50',
  },
  service_status: {
    id: 'service_status',
    description: 'Status of a specific systemd service',
    mutating: false,
    params: [{ name: 'service', required: true, description: 'systemd unit name, e.g. nginx' }],
    build: (a) => `systemctl status ${service(a)} --no-pager`,
  },
  service_logs: {
    id: 'service_logs',
    description: 'Last 100 journal lines for a service',
    mutating: false,
    params: [{ name: 'service', required: true, description: 'systemd unit name' }],
    build: (a) => `journalctl -u ${service(a)} -n 100 --no-pager`,
  },
  who: {
    id: 'who',
    description: 'Currently logged-in users',
    mutating: false,
    params: [],
    build: () => 'who',
  },

  // --- ports / network ---
  listening_ports: {
    id: 'listening_ports',
    description: 'All listening TCP/UDP ports and the owning processes (ss -tulnp)',
    mutating: false,
    params: [],
    build: () => 'ss -tulnp',
  },
  port_check: {
    id: 'port_check',
    description: 'Check whether a specific TCP/UDP port is listening',
    mutating: false,
    params: [{ name: 'port', required: true, description: 'Port number, 1-65535' }],
    build: (a) => {
      const p = port(a);
      return `ss -Htuln | awk '{print $5}' | grep -Eq ':${p}$' && echo "port ${p}: LISTENING" || echo "port ${p}: not listening"`;
    },
  },

  // --- docker ---
  docker_ps: {
    id: 'docker_ps',
    description: 'Running Docker containers (docker ps)',
    mutating: false,
    params: [],
    build: () => 'docker ps',
  },
  docker_ps_all: {
    id: 'docker_ps_all',
    description: 'All Docker containers including stopped (docker ps -a)',
    mutating: false,
    params: [],
    build: () => 'docker ps -a',
  },
  docker_stats: {
    id: 'docker_stats',
    description: 'Live CPU/memory/IO per container, one snapshot (docker stats --no-stream)',
    mutating: false,
    params: [],
    build: () => 'docker stats --no-stream',
  },
  docker_logs: {
    id: 'docker_logs',
    description: 'Last 100 log lines for a Docker container',
    mutating: false,
    params: [{ name: 'container', required: true, description: 'Container name or id' }],
    build: (a) => `docker logs --tail 100 ${container(a)}`,
  },

  // --- mutating (respect REMEDIATION_DRY_RUN) ---
  restart_service: {
    id: 'restart_service',
    description: 'Restart a systemd service',
    mutating: true,
    params: [{ name: 'service', required: true, description: 'systemd unit name' }],
    build: (a) => `systemctl restart ${service(a)}`,
  },
  start_service: {
    id: 'start_service',
    description: 'Start a systemd service',
    mutating: true,
    params: [{ name: 'service', required: true, description: 'systemd unit name' }],
    build: (a) => `systemctl start ${service(a)}`,
  },
  stop_service: {
    id: 'stop_service',
    description: 'Stop a systemd service',
    mutating: true,
    params: [{ name: 'service', required: true, description: 'systemd unit name' }],
    build: (a) => `systemctl stop ${service(a)}`,
  },
  docker_restart: {
    id: 'docker_restart',
    description: 'Restart a Docker container',
    mutating: true,
    params: [{ name: 'container', required: true, description: 'Container name or id' }],
    build: (a) => `docker restart ${container(a)}`,
  },
};

/** Catalog for the `list_playbooks` tool (no build functions). */
export function playbookList() {
  return Object.values(PLAYBOOKS).map((p) => ({
    id: p.id,
    description: p.description,
    mutating: p.mutating,
    params: p.params,
  }));
}

export interface RunPlaybookOutcome {
  server: string;
  playbook: string;
  command: string;
  executed: boolean;
  mode?: 'dry-run';
  message?: string;
  result?: CommandResult;
}

/**
 * Resolve a server + playbook, validate args, and run it (unless it's a mutating
 * playbook and REMEDIATION_DRY_RUN is on, in which case we only report the plan).
 *
 * `ws` scopes server resolution to one workspace so a playbook can only ever run
 * against a host registered in that workspace.
 */
export async function runPlaybook(
  ws: string,
  serverRef: string,
  id: string,
  args: PlaybookArgs = {},
  opts: { force?: boolean } = {},
): Promise<RunPlaybookOutcome> {
  const pb = PLAYBOOKS[id];
  if (!pb) {
    throw new Error(
      `Unknown playbook "${id}". Allowed: ${Object.keys(PLAYBOOKS).join(', ')}.`,
    );
  }
  const srv = resolveServer(ws, serverRef);
  if (!srv) throw new Error(`No server named "${serverRef}" in the registry.`);

  const command = pb.build(args); // validates args; throws on bad input

  // A mutating playbook only runs when dry-run is off, OR when a human explicitly
  // confirmed it (opts.force — set by the Slack Confirm button, never by the LLM).
  if (pb.mutating && config.REMEDIATION_DRY_RUN && !opts.force) {
    return {
      server: srv.name,
      playbook: id,
      command,
      executed: false,
      mode: 'dry-run',
      message: `DRY-RUN: would run \`${command}\` on ${srv.name}. Set REMEDIATION_DRY_RUN=false to allow mutating playbooks to execute.`,
    };
  }

  const result = await runCommand(srv, command);
  // Pin the host key on first successful observation (trust-on-first-use).
  if (result.hostFingerprint) setHostFingerprint(ws, srv.id, result.hostFingerprint);
  return { server: srv.name, playbook: id, command, executed: true, result };
}
