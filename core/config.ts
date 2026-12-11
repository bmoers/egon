// The one place that reads process.env. Everything else gets a Config.
import { hostname } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  /** Root of the plugin: the directory holding .claude-plugin/, bin/, core/, skills/. */
  readonly pluginRoot: string;
  /** Working directory the command was started in. */
  readonly cwd: string;
  /** Executables the wrappers call; resolved over PATH, sudo by its full path. */
  readonly bins: { readonly git: string; readonly gh: string; readonly claude: string; readonly sudo: string; readonly docker: string };
  /** Set by the core when it starts a session (build, review, pick); empty otherwise. */
  readonly session: string;
  /**
   * Set by the core for a session (ADR-010 §2.4): the run state of the core's repository, which
   * the session's own commands read and never write, and the clone the session works in.
   */
  readonly coreState: string;
  readonly work: string;
  /** The base branch, set by the core for a session: its clone's origin is the core, not GitHub. */
  readonly base: string;
  /**
   * The name of the FR's local instance (`EGON_INSTANCE`, ADR-004 §2.2), set by the core for a
   * session: its clone's origin is the core, so it cannot derive the project's name itself.
   */
  readonly instance: string;
  /** Where autonomous projects live, one folder each (ADR-010 §2.1); tests use their own. */
  readonly hostRoot: string;
  /**
   * This Mac's name, as a notice that leaves it names it: which machine holds the details, with
   * several Macs (Boris, 2026-12-10). The host name without `.local`.
   */
  readonly machine: string;
  /** Snapshot of the environment, the base for every child process. */
  readonly env: Readonly<Record<string, string>>;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  host: string = hostname(),
): Config {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) clean[key] = value;
  }
  return {
    pluginRoot: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
    cwd,
    bins: { git: 'git', gh: 'gh', claude: 'claude', sudo: '/usr/bin/sudo', docker: 'docker' },
    session: clean['EGON_SESSION'] ?? '',
    coreState: clean['EGON_STATE'] ?? '',
    work: clean['EGON_WORK'] ?? '',
    base: clean['EGON_BASE'] ?? '',
    instance: clean['EGON_INSTANCE'] ?? '',
    hostRoot: '/var/egon',
    machine: host.replace(/\.local$/i, ''),
    env: clean,
  };
}
