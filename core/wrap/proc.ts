// Runs a child process without a shell. Every call out of the core (git, gh, claude, profile
// commands) goes through here, so a time limit always ends the whole process group, and a
// process of the agent's always goes through sudo the same way (ADR-010 §2.5).
import { spawn } from 'node:child_process';
import { Failure } from '../errors.ts';

/** Another user a process runs as, through sudo (ADR-010 §2.5). */
export interface AsUser {
  readonly user: string;
  /** The sudo executable: /usr/bin/sudo, a stand-in in tests. */
  readonly sudo: string;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const USER = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/**
 * The command line through sudo: `-n` never asks for a password, `--preserve-env` names the
 * variables to keep. The names are on the command line and `ps` shows them; the values stay
 * in the environment, which nobody but root reads (ADR-010 §2.5). `env` keeps only names a
 * shell variable can have, so the list holds no comma and no `=`.
 */
export function sudoCommand(
  asUser: AsUser,
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
): { command: string; args: string[]; env: Record<string, string> } {
  if (!USER.test(asUser.user)) throw new Failure(`not a user name: ${JSON.stringify(asUser.user)}`);
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => NAME.test(name)));
  const names = Object.keys(kept).sort();
  return {
    command: asUser.sudo,
    args: ['-n', '-u', asUser.user, ...(names.length > 0 ? [`--preserve-env=${names.join(',')}`] : []), '--', command, ...args],
    env: kept,
  };
}

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Written to stdin, which is then closed. Without it stdin is not connected. */
  readonly input?: string;
  /** After this many milliseconds the process group gets SIGTERM, then SIGKILL. */
  readonly timeoutMs?: number;
  /** Time between SIGTERM and SIGKILL. */
  readonly killGraceMs?: number;
  /** Each piece of stdout as it arrives, besides the whole in the result (a session's live log). */
  readonly onStdout?: (chunk: Buffer) => void;
  /**
   * Runs it as this user, through sudo; `env` is then all it gets. A time limit sends TERM to
   * sudo's process group, which sudo passes on; the core cannot signal the agent's processes
   * itself (ADR-010 §2.5).
   */
  readonly asUser?: AsUser;
}

export interface RunResult {
  /** Exit code, or null when the process ended through a signal. */
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
  /** stdout as bytes, for byte-exact comparisons (FR file against the base). */
  readonly stdoutBytes: Buffer;
}

export type Runner = (
  command: string,
  args: readonly string[],
  options?: RunOptions,
) => Promise<RunResult>;

/** Process groups started here and still running; ended by killAll() on shutdown. */
const liveGroups = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    // ESRCH: the group is already gone, which is the outcome we want.
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
  }
}

/** Ends every process group still running, e.g. when `egon run` is stopped. */
export function killAll(signal: NodeJS.Signals = 'SIGTERM'): void {
  for (const pid of liveGroups) signalGroup(pid, signal);
}

export const run: Runner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const how = options.asUser ? sudoCommand(options.asUser, command, args, options.env ?? {}) : { command, args, env: options.env };
    const child = spawn(how.command, how.args, {
      cwd: options.cwd,
      env: how.env,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      // Own process group, so a time limit reaches the children of the child too.
      detached: true,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const pid = child.pid;

    const clear = () => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (pid !== undefined) liveGroups.delete(pid);
    };

    // Always set with stdio 'pipe'; the check only makes the types say so.
    const { stdout, stderr } = child;
    if (!stdout || !stderr) {
      reject(new Failure(`cannot run ${command}: no output pipes`));
      return;
    }
    stdout.on('data', (chunk: Buffer) => {
      out.push(chunk);
      try {
        options.onStdout?.(chunk);
      } catch {
        // A live copy that fails must not end the process; the result keeps everything.
      }
    });
    stderr.on('data', (chunk: Buffer) => err.push(chunk));

    child.on('error', (error: NodeJS.ErrnoException) => {
      clear();
      reject(new Failure(`cannot run ${command}: ${error.message}`));
    });

    if (pid !== undefined) {
      liveGroups.add(pid);
      if (options.timeoutMs !== undefined) {
        timer = setTimeout(() => {
          timedOut = true;
          signalGroup(pid, 'SIGTERM');
          killTimer = setTimeout(() => signalGroup(pid, 'SIGKILL'), options.killGraceMs ?? 10_000);
        }, options.timeoutMs);
      }
    }

    child.on('close', (code, signal) => {
      clear();
      // Whatever the leader left behind in its group does not outlive a time limit.
      if (timedOut && pid !== undefined) signalGroup(pid, 'SIGKILL');
      const stdoutBytes = Buffer.concat(out);
      resolve({
        code,
        signal,
        timedOut,
        stdout: stdoutBytes.toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        stdoutBytes,
      });
    });

    if (options.input !== undefined && child.stdin) {
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        // EPIPE: the child exited without reading its input; its exit code tells the story.
        if (error.code !== 'EPIPE') reject(new Failure(`stdin of ${command}: ${error.message}`));
      });
      child.stdin.end(options.input);
    }
  });

/** One line describing how a process ended, for error messages. */
export function describeEnd(result: RunResult): string {
  if (result.timedOut) return 'time limit reached';
  if (result.signal) return `ended by ${result.signal}`;
  return `exit code ${result.code}`;
}
