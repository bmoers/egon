// The only way the core calls gh. With identity `app` the caller passes the installation
// token; with identity `user` gh uses the login of the person running the core.
import { Failure } from '../errors.ts';
import { describeEnd, run as defaultRun, type RunResult, type Runner } from './proc.ts';

export interface GhOptions {
  readonly cwd?: string;
  /** Installation token of the GitHub App; absent means the user's own gh login. */
  readonly token?: string;
  readonly input?: string;
  readonly timeoutMs?: number;
}

export class Gh {
  readonly #bin: string;
  readonly #env: Readonly<Record<string, string>>;
  readonly #run: Runner;

  constructor(bin: string, env: Readonly<Record<string, string>>, runner: Runner = defaultRun) {
    this.#bin = bin;
    this.#env = {
      ...env,
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GH_PAGER: '',
      NO_COLOR: '1',
    };
    this.#run = runner;
  }

  run(args: readonly string[], options: GhOptions = {}): Promise<RunResult> {
    const env: Record<string, string> = { ...this.#env };
    if (options.token !== undefined) env['GH_TOKEN'] = options.token;
    return this.#run(this.#bin, args, {
      env,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.input === undefined ? {} : { input: options.input }),
      timeoutMs: options.timeoutMs ?? 120_000,
    });
  }

  /** Runs gh, fails on a non-zero exit, returns stdout. */
  async out(args: readonly string[], options: GhOptions = {}): Promise<string> {
    const result = await this.run(args, options);
    if (result.code !== 0) {
      throw new Failure(`gh ${args[0] ?? ''}: ${describeEnd(result)}: ${result.stderr.trim()}`);
    }
    return result.stdout;
  }
}
