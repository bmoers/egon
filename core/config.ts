// The one place that reads process.env. Everything else gets a Config.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  /** Root of the plugin: the directory holding .claude-plugin/, bin/, core/, skills/. */
  readonly pluginRoot: string;
  /** Working directory the command was started in. */
  readonly cwd: string;
  /** Executables the wrappers call; resolved over PATH. */
  readonly bins: { readonly git: string; readonly gh: string; readonly claude: string };
  /** Set by the core when it starts a session (build, review, pick); empty otherwise. */
  readonly session: string;
  /** Snapshot of the environment, the base for every child process. */
  readonly env: Readonly<Record<string, string>>;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): Config {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) clean[key] = value;
  }
  return {
    pluginRoot: resolve(dirname(fileURLToPath(import.meta.url)), '..'),
    cwd,
    bins: { git: 'git', gh: 'gh', claude: 'claude' },
    session: clean['EGON_SESSION'] ?? '',
    env: clean,
  };
}
