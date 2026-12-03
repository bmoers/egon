// `verify` on the base before the first build, once per base commit (ADR-004 §2.4 no. 1, Boris,
// 01.12.2026). Red is a state of the queue, bound to the base commit: no session starts, and a
// new base commit runs it again by itself, without `resume`. So a red base never reaches an FR
// as a finding.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from './context.ts';
import { commandEnv, isolation } from './env.ts';
import { Failure } from './errors.ts';
import type { Profile } from './profile.ts';
import type { Repo } from './repo.ts';
import { appendEvent } from './runstate.ts';
import { isWorktree, strayFiles } from './worktree.ts';
import { writeAtomic } from './state.ts';
import { describeEnd } from './wrap/proc.ts';

export interface BaseVerify {
  /** The base branch it ran on (profile `base`); absent in results written before it was kept. */
  readonly base?: string;
  readonly sha: string;
  readonly ok: boolean;
  readonly at: string;
  /** `setup: …` or `verify: …` with how it ended. */
  readonly ended: string;
  readonly log: string;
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

/** The worktree the base is checked in: the core's own, detached, reused per commit. */
export function baseWorktree(repo: Repo): string {
  return join(repo.worktreesDir, 'base');
}

/** The result for `sha`, from the run state when it ran already, else by running it now. */
export async function verifyBase(ctx: Ctx, repo: Repo, profile: Profile, sha: string): Promise<BaseVerify> {
  const known = readBaseVerify(repo);
  if (known?.sha === sha) return known;

  const worktree = baseWorktree(repo);
  // A folder git no longer lists is no worktree: a checkout in it would move the main checkout,
  // which holds it. Finder leaves a .DS_Store where a person deleted the worktree.
  if (existsSync(worktree) && !(await isWorktree(ctx, repo, worktree))) {
    const stray = strayFiles(worktree);
    if (stray.length > 0) throw new Failure(`${worktree} is no worktree of git, but holds files: ${stray.slice(0, 10).join(', ')}; move them away`);
    rmSync(worktree, { recursive: true, force: true });
  }
  if (!existsSync(worktree)) {
    mkdirSync(repo.worktreesDir, { recursive: true });
    // A worktree deleted by hand is still registered; git would refuse to add it again.
    await ctx.git.out(['worktree', 'prune'], { cwd: repo.main });
    await ctx.git.out(['worktree', 'add', '--quiet', '--detach', worktree, sha], { cwd: repo.main });
  } else {
    const r = await ctx.git.run(['checkout', '--quiet', '--detach', sha], { cwd: worktree });
    if (r.code !== 0) throw new Failure(`cannot check out ${sha.slice(0, 7)} in ${worktree}: ${r.stderr.trim()}`);
  }

  const env = commandEnv(ctx.config, profile.envPass, await isolation(ctx, repo), { EGON_WORKTREE: worktree });
  const logPath = join(repo.stateDir, `base-verify-${sha.slice(0, 12)}.log`);
  mkdirSync(repo.stateDir, { recursive: true });
  let output = '';
  let result: BaseVerify = { base: profile.base, sha, ok: true, at: ctx.now().toISOString(), ended: 'verify: not set', log: logPath };
  for (const name of ['setup', 'verify'] as const) {
    const command = profile.commands[name];
    if (command === '') continue;
    const r = await ctx.runShell(`exec 2>&1\n${command}`, { cwd: worktree, env, timeoutMs: profile.limits.commandMinutes * 60_000 });
    output += `$ ${name}\n${r.stdout}\n`;
    const ok = r.code === 0 && !r.timedOut;
    result = { ...result, ok, ended: `${name}: ${describeEnd(r)}` };
    if (!ok) break;
  }
  writeFileSync(logPath, output);
  writeAtomic(statePath(repo), `${JSON.stringify(result, null, 2)}\n`);
  appendEvent(repo, ctx.now(), { event: 'base-verify', detail: `${sha.slice(0, 7)}: ${result.ok ? 'green' : 'red'} (${result.ended})` });
  return result;
}
