// `verify` on the base before the first build (ADR-004 §2.4 no. 1, Boris, 01.12.2026). Red is a
// state of the queue, bound to the base commit: no session starts, and a new base commit runs it
// again by itself, without `resume`. So a red base never reaches an FR as a finding.
//
// A green result holds for its commit. A red one is tried again on the same commit, by itself, a
// few times with a pause between (Boris, 2026-12-16): live, a test timed out on a Mac under load
// while CI was green for the same commit, and the queue stood until a person brought a new commit.
// After the last try the commit stays red; `egon resume --verify-base` lets a person start over,
// for a cause on the machine that lasted longer.
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { during } from './activity.ts';
import { agentEnv, agentOf, asAgent, sweep } from './agent.ts';
import type { Ctx } from './context.ts';
import { commandEnv, isolation } from './env.ts';
import { Failure } from './errors.ts';
import type { Profile } from './profile.ts';
import type { Repo } from './repo.ts';
import { appendEvent } from './runstate.ts';
import { stateDirOf, stateModes, writeAtomic } from './state.ts';
import { prepareBaseWork } from './work.ts';
import { describeEnd, type RunResult } from './wrap/proc.ts';

export interface BaseVerify {
  /** The base branch it ran on (profile `base`); absent in results written before it was kept. */
  readonly base?: string;
  readonly sha: string;
  readonly ok: boolean;
  readonly at: string;
  /** `setup: …` or `verify: …` with how it ended. */
  readonly ended: string;
  readonly log: string;
  /** How often it ran on this commit; absent in results written before it was counted (once). */
  readonly tries?: number;
}

/**
 * The pause before a red result is tried again on the same commit, counted from the start of the
 * try before: one entry per try after the first. With all of them used, the commit stays red.
 */
export const RETRY_AFTER_MS: readonly number[] = [2 * 60_000, 30 * 60_000];
/** How often `verify` runs on one base commit at most. */
export const MAX_TRIES = RETRY_AFTER_MS.length + 1;

export function triesOf(result: BaseVerify): number {
  return result.tries ?? 1;
}

/** When a red result is tried again by itself; undefined when it is green or every try is used. */
export function nextTryAt(result: BaseVerify): Date | undefined {
  const pause = result.ok ? undefined : RETRY_AFTER_MS[triesOf(result) - 1];
  return pause === undefined ? undefined : new Date(Date.parse(result.at) + pause);
}

function statePath(repo: Repo): string {
  return join(repo.stateDir, 'base-verify.json');
}

export function readBaseVerify(repo: Repo): BaseVerify | undefined {
  const path = statePath(repo);
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as BaseVerify;
  } catch (error) {
    throw new Failure(`cannot read ${path}: ${(error as Error).message}`);
  }
}

/**
 * Forgets a red result, so that the next run starts over on the same commit (`egon resume
 * --verify-base`, a person's). Returns what it forgot; undefined when there is no red result.
 */
export function forgetRedBase(repo: Repo): BaseVerify | undefined {
  const known = readBaseVerify(repo);
  if (!known || known.ok) return undefined;
  rmSync(statePath(repo), { force: true });
  return known;
}

/**
 * The result for `sha`: from the run state when it is green, or red and not due for another try;
 * else by running it now.
 */
export async function verifyBase(ctx: Ctx, repo: Repo, profile: Profile, sha: string): Promise<BaseVerify> {
  const known = readBaseVerify(repo);
  const before = known?.sha === sha ? known : undefined;
  if (before) {
    const due = nextTryAt(before);
    // A date that cannot be read counts as due: a try too many, never a commit left red for good.
    if (before.ok || due === undefined || ctx.now().getTime() < due.getTime()) return before;
  }
  const tries = before ? triesOf(before) + 1 : 1;

  // As the agent, in the clone of the base (ADR-010 §2.4): what runs is the base's code.
  const agent = agentOf(ctx, repo);
  const worktree = await prepareBaseWork(ctx, repo, agent, `origin/${profile.base}`, sha, profile);
  const env = agentEnv(agent, commandEnv(ctx.config, profile.envPass, await isolation(ctx, repo), { EGON_WORKTREE: worktree }));
  const logPath = join(repo.stateDir, `base-verify-${sha.slice(0, 12)}.log`);
  stateDirOf(repo, repo.stateDir);
  // Every try of a commit in the same log, one after the other; also those before a person
  // started over (`egon resume --verify-base`), so nothing a try showed is lost.
  let output = `${existsSync(logPath) ? '\n' : ''}# try ${tries} of ${MAX_TRIES}, ${ctx.now().toISOString()}\n`;
  let result: BaseVerify = { base: profile.base, sha, ok: true, at: ctx.now().toISOString(), ended: 'verify: not set', log: logPath, tries };
  for (const name of ['setup', 'verify'] as const) {
    const command = profile.commands[name];
    if (command === '') continue;
    const passed = (r: RunResult) => r.code === 0 && !r.timedOut;
    const r = await during(
      ctx,
      { what: `${name} on ${profile.base} at ${sha.slice(0, 7)}`, limitSeconds: profile.limits.commandMinutes * 60 },
      async () => {
        try {
          return await ctx.runShell(`exec 2>&1\n${command}`, { cwd: worktree, env, timeoutMs: profile.limits.commandMinutes * 60_000, ...asAgent(agent) });
        } finally {
          await sweep(ctx, agent);
        }
      },
      passed,
    );
    output += `$ ${name}\n${r.stdout}\n`;
    const ok = passed(r);
    result = { ...result, ok, ended: `${name}: ${describeEnd(r)}` };
    if (!ok) break;
  }
  appendFileSync(logPath, output, { mode: stateModes(repo).file });
  writeAtomic(statePath(repo), `${JSON.stringify(result, null, 2)}\n`, stateModes(repo).file);
  appendEvent(repo, ctx.now(), { event: 'base-verify', detail: `${sha.slice(0, 7)}: ${result.ok ? 'green' : 'red'} (${result.ended})${tries > 1 || !result.ok ? `, try ${tries} of ${MAX_TRIES}` : ''}` });
  return result;
}
