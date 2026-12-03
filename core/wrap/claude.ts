// The only way the core starts Claude Code. Which flags a session gets is decided in
// sessions.ts; this wrapper only runs the process.
import { run as defaultRun, type AsUser, type RunResult, type Runner } from './proc.ts';

export interface ClaudeOptions {
  readonly cwd: string;
  /** The complete environment of the session (claudeEnv in env.ts). */
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  /** Each piece of stdout as it arrives: the session's log, written while it runs. */
  readonly onStdout?: (chunk: Buffer) => void;
  /** The agent's user, when the session runs as one (ADR-010 §2.5). */
  readonly asUser?: AsUser;
}

export class Claude {
  readonly #bin: string;
  readonly #run: Runner;

  constructor(bin: string, runner: Runner = defaultRun) {
    this.#bin = bin;
    this.#run = runner;
  }

  run(args: readonly string[], options: ClaudeOptions): Promise<RunResult> {
    return this.#run(this.#bin, args, {
      cwd: options.cwd,
      env: options.env,
      timeoutMs: options.timeoutMs,
      ...(options.onStdout ? { onStdout: options.onStdout } : {}),
      ...(options.asUser ? { asUser: options.asUser } : {}),
    });
  }
}
