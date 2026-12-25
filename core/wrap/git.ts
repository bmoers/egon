// The only way the core calls git. Never with the machine's git configuration (Boris,
// 01.12.2026): a person's global settings such as push.followTags, fetch.pruneTags, fetch.all or
// credential helpers that open windows must not change what the core does. Global and system
// config are off; what the core needs it sets here or passes per call: the credential helper
// for github.com (gh, with the user's login or the app's token as GH_TOKEN), and author and
// committer from the main checkout. Autonomous, a token source gives the app's token to every
// call that may reach a remote, from the first fetch on (ADR-010 §2.2).
import { Failure } from '../errors.ts';
import { describeEnd, run as defaultRun, type AsUser, type RunResult, type Runner } from './proc.ts';

export interface GitOptions {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  /** stdin: text, or bytes as they are (a blob of an image). */
  readonly input?: string | Buffer;
  readonly timeoutMs?: number;
}

/** git of the agent (runAs): the agent's user, when it has one of its own. */
export interface AgentGitOptions extends GitOptions {
  readonly asUser?: AsUser;
}

/** Config entries through the environment, appended to those already there (tests use them). */
function withConfig(env: Readonly<Record<string, string>>, entries: readonly [string, string][]): Record<string, string> {
  const out: Record<string, string> = { ...env };
  let n = Number(env['GIT_CONFIG_COUNT'] ?? '0') || 0;
  for (const [key, value] of entries) {
    out[`GIT_CONFIG_KEY_${n}`] = key;
    out[`GIT_CONFIG_VALUE_${n}`] = value;
    n += 1;
  }
  out['GIT_CONFIG_COUNT'] = String(n);
  return out;
}

/** The app's token for github.com, asked for only when a call may reach a remote; undefined: gh's own login. */
export type GitToken = () => Promise<string | undefined>;

/** git commands that may reach a remote, and so github.com. */
const REMOTE = new Set(['fetch', 'ls-remote', 'pull', 'push']);

/** git's own options that take their value as the next argument. */
const VALUED = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace']);

/** The git command of a call: the first argument that is no option, nor the value of one. */
function gitCommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (VALUED.has(arg)) i += 1;
    else if (!arg.startsWith('-')) return arg;
  }
  return undefined;
}

export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

/**
 * A call the core ended at its time limit says so in front of what git said, with the seconds:
 * git says nothing of it, and every caller words its error from stderr (FR 0045).
 */
function saidLimit(result: RunResult, timeoutMs: number | undefined): RunResult {
  if (!result.timedOut || timeoutMs === undefined) return result;
  const words = `egon ended the call after ${timeoutMs / 1000} seconds, its time limit`;
  return { ...result, stderr: result.stderr.trim() === '' ? words : `${words}\n${result.stderr}` };
}

/** Why a call failed, for its error. One ended at its limit says so in its stderr already. */
const why = (result: RunResult): string => (result.timedOut ? result.stderr.trim() : `${describeEnd(result)}: ${result.stderr.trim()}`);

export class Git {
  readonly #bin: string;
  /** The machine's environment, for reading the person's own settings (user.name). */
  readonly #machine: Readonly<Record<string, string>>;
  #env: Readonly<Record<string, string>>;
  /** What setIdentity and addConfig added; the agent's git gets them too, never the credential helper. */
  #identity: Readonly<Record<string, string>> = {};
  readonly #extra: [string, string][] = [];
  readonly #run: Runner;
  #token: GitToken | undefined;

  constructor(bin: string, env: Readonly<Record<string, string>>, runner: Runner = defaultRun) {
    this.#bin = bin;
    this.#machine = env;
    // Never wait for a password prompt; a missing credential is a failure, not a hang.
    // Messages in English whatever the machine's locale: they go to logs, channels and PRs.
    this.#env = withConfig({ ...env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, [
      // Only gh answers for github.com: the user's login, or GH_TOKEN of the app (gitEnv).
      ['credential.https://github.com.helper', ''],
      ['credential.https://github.com.helper', '!gh auth git-credential'],
    ]);
    this.#run = runner;
  }

  /** Author and committer of the core's own commits (finalize, block, catch-up). */
  setIdentity(identity: GitIdentity): void {
    this.#identity = {
      GIT_AUTHOR_NAME: identity.name,
      GIT_AUTHOR_EMAIL: identity.email,
      GIT_COMMITTER_NAME: identity.name,
      GIT_COMMITTER_EMAIL: identity.email,
    };
    this.#env = { ...this.#env, ...this.#identity };
  }

  /**
   * GH_TOKEN from this source for every later call that may reach a remote and brings no
   * GH_TOKEN of its own; gh's credential helper hands it to git for github.com. Never for the
   * agent's git (runAs).
   */
  useToken(source: GitToken): void {
    this.#token = source;
  }

  /** One more config entry for every later call. */
  addConfig(key: string, value: string): void {
    this.#env = withConfig(this.#env, [[key, value]]);
    this.#extra.push([key, value]);
  }

  /**
   * git in a clone of the agent's (ADR-010 §2.4), as the agent: of the machine's environment
   * only PATH and HOME, no credential helper, and never the clone's fsmonitor or hooks, which
   * the agent wrote and which would otherwise decide what `git status` says. `env` adds the
   * agent's HOME; `asUser` runs it through sudo.
   */
  async runAs(args: readonly string[], options: AgentGitOptions): Promise<RunResult> {
    const env = withConfig(
      {
        PATH: this.#machine['PATH'] ?? '/usr/bin:/bin',
        ...(this.#machine['HOME'] ? { HOME: this.#machine['HOME'] } : {}),
        LC_ALL: 'C',
        GIT_TERMINAL_PROMPT: '0',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        ...this.#identity,
        ...options.env,
      },
      [['core.fsmonitor', 'false'], ['core.hooksPath', '/dev/null'], ...this.#extra],
    );
    const result = await this.#run(this.#bin, args, {
      cwd: options.cwd,
      env,
      ...(options.input === undefined ? {} : { input: options.input }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.asUser ? { asUser: options.asUser } : {}),
    });
    return saidLimit(result, options.timeoutMs);
  }

  /** A value of the person's own git config (global included); '' when unset. */
  async userConfig(key: string, cwd: string, type?: 'path'): Promise<string> {
    const args = type === undefined ? ['config', '--get', key] : ['config', `--type=${type}`, '--get', key];
    const r = await this.#run(this.#bin, args, { cwd, env: { ...this.#machine, LC_ALL: 'C' } });
    return r.code === 0 ? r.stdout.trim() : '';
  }

  /** Runs git and returns the result, whatever the exit code. */
  async run(args: readonly string[], options: GitOptions): Promise<RunResult> {
    const env: Record<string, string> = { ...this.#env, ...options.env };
    if (this.#token && options.env?.['GH_TOKEN'] === undefined && REMOTE.has(gitCommand(args) ?? '')) {
      const token = await this.#token();
      if (token !== undefined) env['GH_TOKEN'] = token;
    }
    const result = await this.#run(this.#bin, args, {
      cwd: options.cwd,
      env,
      ...(options.input === undefined ? {} : { input: options.input }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    });
    return saidLimit(result, options.timeoutMs);
  }

  /** Runs git, fails on a non-zero exit, returns stdout without the final newline. */
  async out(args: readonly string[], options: GitOptions): Promise<string> {
    const result = await this.run(args, options);
    if (result.code !== 0) {
      throw new Failure(`git ${args.join(' ')}: ${why(result)}`);
    }
    return result.stdout.endsWith('\n') ? result.stdout.slice(0, -1) : result.stdout;
  }

  /** Runs git, fails on a non-zero exit, returns stdout as bytes. */
  async bytes(args: readonly string[], options: GitOptions): Promise<Buffer> {
    const result = await this.run(args, options);
    if (result.code !== 0) {
      throw new Failure(`git ${args.join(' ')}: ${why(result)}`);
    }
    return result.stdoutBytes;
  }

  /** True when git exits with 0. For questions like "does this ref exist". */
  async ok(args: readonly string[], options: GitOptions): Promise<boolean> {
    const result = await this.run(args, options);
    if (result.timedOut || result.signal) {
      throw new Failure(`git ${args.join(' ')}: ${result.timedOut ? why(result) : describeEnd(result)}`);
    }
    return result.code === 0;
  }
}
