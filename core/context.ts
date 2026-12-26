// What every command gets: configuration, the three wrappers, a clock and output.
// Tests build their own Ctx with stubs; nothing in the core reaches for globals.
import type { RunActivities } from './activity.ts';
import { loadConfig, type Config } from './config.ts';
import { Claude } from './wrap/claude.ts';
import { Gh } from './wrap/gh.ts';
import { Git } from './wrap/git.ts';
import { Http } from './wrap/http.ts';
import { run, type RunOptions, type RunResult } from './wrap/proc.ts';

export interface Output {
  /** Normal output, stdout. */
  print(text: string): void;
  /** Diagnostics and reasons for a refusal, stderr. */
  error(text: string): void;
  /** Bytes for the terminal as they are, no newline: the bell, OSC 9 (local channel). */
  raw(text: string): void;
  /** The columns of the terminal stdout writes to; undefined when it is no terminal. */
  readonly columns?: number;
}

export interface Ctx {
  readonly config: Config;
  readonly git: Git;
  readonly gh: Gh;
  readonly claude: Claude;
  /** The GitHub App's JWT calls, Telegram, and whether a test instance answers (wrap/http.ts). */
  readonly http: Http;
  readonly out: Output;
  /** Set by `egon run` alone: where it keeps what it is doing now (activity.ts). */
  readonly activities?: RunActivities;
  now(): Date;
  /** Runs a profile command through /bin/sh (the only shell the core ever starts). */
  runShell(script: string, options: RunOptions): Promise<RunResult>;
}

export const consoleOutput: Output = {
  print: (text) => process.stdout.write(text.endsWith('\n') ? text : `${text}\n`),
  error: (text) => process.stderr.write(text.endsWith('\n') ? text : `${text}\n`),
  raw: (text) => process.stdout.write(text),
  get columns() {
    return process.stdout.isTTY ? process.stdout.columns : undefined;
  },
};

export function createContext(config: Config = loadConfig()): Ctx {
  return {
    config,
    git: new Git(config.bins.git, config.env),
    gh: new Gh(config.bins.gh, config.env),
    claude: new Claude(config.bins.claude),
    http: new Http(),
    out: consoleOutput,
    now: () => new Date(),
    runShell: (script, options) => run('/bin/sh', ['-c', script], options),
  };
}
