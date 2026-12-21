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
  /**
   * The agent's wrapper (ADR-010 §2.13), root's: sudo runs it as root, and it runs the command
   * as `user` in that user's own launchd domain. sudo keeps the names its `env_keep` lists;
   * without it, the command runs in the core's domain, through `sudo -u`.
   */
  readonly exec?: string;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const USER = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/**
 * The command line through sudo: `-n` never asks for a password, `--preserve-env` names the
 * variables to keep. The names are on the command line and `ps` shows them; the values stay
 * in the environment, which nobody but root reads (ADR-010 §2.5). `env` keeps only names a
 * shell variable can have, so the list holds no comma and no `=`. Through the agent's wrapper
 * (`exec`), sudo keeps the names of its `env_keep`, and the wrapper gets them as its first
 * argument (`-` for none) to keep them for the agent (ADR-010 §2.13).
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
  if (asUser.exec !== undefined) return { command: asUser.sudo, args: ['-n', asUser.exec, names.length > 0 ? names.join(',') : '-', '--', command, ...args], env: kept };
  return {
    command: asUser.sudo,
    args: ['-n', '-u', asUser.user, ...(names.length > 0 ? [`--preserve-env=${names.join(',')}`] : []), '--', command, ...args],
    env: kept,
  };
}

export interface RunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Written to stdin, which is then closed: text, or bytes as they are. Without it stdin is not connected. */
  readonly input?: string | Buffer;
  /** After this many milliseconds the process group gets SIGTERM, then SIGKILL. */
  readonly timeoutMs?: number;
  /** Time between SIGTERM and SIGKILL. */
  readonly killGraceMs?: number;
  /**
   * Ends the process group when it aborts, as a time limit does: SIGTERM, then SIGKILL after
   * killGraceMs. For a command that runs beside others until the core ends it (`up`, ADR-004
   * §2.2).
   */
  readonly signal?: AbortSignal;
  /** Starts even while egon is stopping: what cleans up on a signal (shutdown.ts). */
  readonly whileStopping?: boolean;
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

/** The signal egon is stopping on; from then on only what cleans up starts (shutdown.ts). */
let stopping: string | undefined;

/** What a process egon would have started gets instead while it is stopping. */
export class Stopping extends Failure {}

/**
 * From a signal on, nothing new starts but what cleans up: the run goes on in the event loop
 * while `down` runs, and must not start a session or a command meanwhile. Undefined: start
 * again (tests).
 */
export function stopStarting(signal: string | undefined): void {
  stopping = signal;
}

/**
 * Throws Stopping while egon stops: a command or a session the signal ended is no result, and
 * the run must not count it as red, failed or a fix round. What was open stays open for the next
 * run, as when egon ended at once.
 */
export function throwIfStopping(what: string): void {
  if (stopping !== undefined) throw new Stopping(`egon is stopping (${stopping}): ${what} ended without a result`);
}

/** Process groups started here and still running; ended by killAll() on shutdown. */
const liveGroups = new Set<number>();

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    // ESRCH: the group is already gone, which is the outcome we want. EPERM: nothing in the
    // group can be signalled from here. Either only zombies are left, which macOS answers so
    // until they are reaped (checked on 15.7.4, 2026-12-19), or what is left runs as another
    // user, the agent's, which the core ends through sudo (agent.ts, sweep). Every caller is a
    // timer or an event handler, where an error thrown would end egon and help nobody.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

/** Ends every process group still running, e.g. when `egon run` is stopped. */
export function killAll(signal: NodeJS.Signals = 'SIGTERM'): void {
  for (const pid of liveGroups) signalGroup(pid, signal);
}

export const run: Runner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    if (stopping !== undefined && !options.whileStopping) {
      reject(new Stopping(`egon is stopping (${stopping}): ${command} is not started`));
      return;
    }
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
    let ending = false;
    let timer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const pid = child.pid;
    let closed = false;
    const end = () => {
      if (pid === undefined || ending) return;
      ending = true;
      signalGroup(pid, 'SIGTERM');
      killTimer = setTimeout(() => signalGroup(pid, 'SIGKILL'), options.killGraceMs ?? 10_000);
    };
    // An `up` that detached: its leader is gone, what it started lives on in its group. An abort
    // after the close still ends that group, with the same grace (ADR-004 §2.2).
    const onAbort = () => {
      if (!closed) end();
      else if (pid !== undefined) {
        signalGroup(pid, 'SIGTERM');
        setTimeout(() => signalGroup(pid, 'SIGKILL'), options.killGraceMs ?? 10_000);
      }
    };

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
          end();
        }, options.timeoutMs);
      }
      if (options.signal?.aborted) end();
      else options.signal?.addEventListener('abort', onAbort, { once: true });
    }

    child.on('close', (code, signal) => {
      closed = true;
      clear();
      // Whatever the leader left behind in its group does not outlive a time limit or an end.
      if (ending && pid !== undefined) signalGroup(pid, 'SIGKILL');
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
