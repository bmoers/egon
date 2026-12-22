// A Ctx for tests: real git (on throwaway repositories), stubbed gh and claude, captured
// output, a fixed clock.
import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config } from '../../core/config.ts';
import type { Ctx } from '../../core/context.ts';
import { Claude } from '../../core/wrap/claude.ts';
import { Gh } from '../../core/wrap/gh.ts';
import { Git } from '../../core/wrap/git.ts';
import { Http, type Fetch } from '../../core/wrap/http.ts';
import { run, type RunOptions, type RunResult, type Runner } from '../../core/wrap/proc.ts';

export interface Captured {
  readonly stdout: string[];
  readonly stderr: string[];
  /** What went to the terminal as it is (bell, OSC 9). */
  readonly raw: string[];
}

export interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: RunOptions;
}

/** Builds a RunResult the way proc.run would. */
export function result(stdout = '', code = 0, stderr = ''): RunResult {
  return {
    code,
    signal: null,
    timedOut: false,
    stdout,
    stderr,
    stdoutBytes: Buffer.from(stdout, 'utf8'),
  };
}

/** A runner that records each call and answers through `handler`. */
export function fakeRunner(handler: (call: Call) => RunResult | Promise<RunResult>): {
  runner: Runner;
  calls: Call[];
} {
  const calls: Call[] = [];
  const runner: Runner = async (command, args, options = {}) => {
    const call = { command, args, options };
    calls.push(call);
    return handler(call);
  };
  return { runner, calls };
}

/** A directory removed after the test. */
export function tempDir(t: TestContext, prefix = 'egon-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Environment that isolates git from the machine: no system or global config, a fixed
 * identity, no signing, `main` as default branch.
 */
export function gitEnv(home: string): Record<string, string> {
  return {
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    HOME: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_COUNT: '4',
    GIT_CONFIG_KEY_0: 'user.name',
    GIT_CONFIG_VALUE_0: 'Test Owner',
    GIT_CONFIG_KEY_1: 'user.email',
    GIT_CONFIG_VALUE_1: 'owner@example.invalid',
    GIT_CONFIG_KEY_2: 'init.defaultBranch',
    GIT_CONFIG_VALUE_2: 'main',
    GIT_CONFIG_KEY_3: 'commit.gpgsign',
    GIT_CONFIG_VALUE_3: 'false',
  };
}

export interface TestCtxOptions {
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly gh?: Runner;
  readonly claude?: Runner;
  readonly http?: Fetch;
  readonly now?: Date;
}

export function testCtx(options: TestCtxOptions = {}): Ctx & { captured: Captured } {
  const env = options.env ?? { PATH: process.env['PATH'] ?? '' };
  const base = loadConfig(env, options.cwd ?? process.cwd(), 'test-mac.local');
  const config: Config = { ...base, env: { ...base.env } };
  const captured: Captured = { stdout: [], stderr: [], raw: [] };
  const unexpected: Runner = async (command, args) => {
    throw new Error(`unexpected call: ${command} ${args.join(' ')}`);
  };
  return {
    config,
    git: new Git(config.bins.git, config.env),
    gh: new Gh(config.bins.gh, config.env, options.gh ?? unexpected),
    claude: new Claude(config.bins.claude, options.claude ?? unexpected),
    http: new Http(options.http ?? (async (url) => {
      throw new Error(`unexpected HTTP call: ${url}`);
    })),
    out: { print: (t) => captured.stdout.push(t), error: (t) => captured.stderr.push(t), raw: (t) => captured.raw.push(t) },
    now: () => options.now ?? new Date('2026-12-01T09:00:00Z'),
    runShell: (script, runOptions) => run('/bin/sh', ['-c', script], runOptions),
    captured,
  };
}

/**
 * What a terminal shows of `text`, line by line: a carriage return goes back to the start of the
 * line, ESC[K erases from the cursor to its end, colours have no width. Any other escape
 * sequence throws.
 */
export function screen(text: string): string[] {
  const lines = [''];
  let at = 0;
  for (const m of text.matchAll(/\x1b\[[0-9;]*m|\x1b\[K|[^]/gu)) {
    const c = m[0];
    const line = lines.at(-1) ?? '';
    if (c === '\n') {
      lines.push('');
      at = 0;
    } else if (c === '\r') at = 0;
    else if (c === '\x1b[K') lines[lines.length - 1] = line.slice(0, at);
    else if (c === '\x1b') throw new Error(`an escape sequence a report never writes: ${JSON.stringify(text.slice(m.index, m.index + 8))}`);
    else if (c.length === 1) {
      lines[lines.length - 1] = line.slice(0, at) + c + line.slice(at + 1);
      at += 1;
    }
  }
  if (lines.at(-1) === '') lines.pop();
  return lines;
}
