// `verify` on the base before the first build, once per base commit (ADR-004 §2.4 no. 1, Boris,
// 01.12.2026). Red is a state of the queue, bound to the base commit: no session starts, and a
// new base commit runs it again by itself, without `resume`. So a red base never reaches an FR
// as a finding.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentEnv, agentOf, asAgent, sweep } from './agent.ts';
import type { Ctx } from './context.ts';
import { commandEnv, isolation } from './env.ts';
import { Failure } from './errors.ts';
import type { Profile } from './profile.ts';
import type { Repo } from './repo.ts';
import { appendEvent } from './runstate.ts';
import { stateDirOf, stateModes, writeAtomic } from './state.ts';
import { prepareBaseWork } from './work.ts';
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

/** The result for `sha`, from the run state when it ran already, else by running it now. */
export async function verifyBase(ctx: Ctx, repo: Repo, profile: Profile, sha: string): Promise<BaseVerify> {
  const known = readBaseVerify(repo);
  if (known?.sha === sha) return known;

  // As the agent, in the clone of the base (ADR-010 §2.4): what runs is the base's code.
  const agent = agentOf(ctx, repo);
  const worktree = await prepareBaseWork(ctx, repo, agent, `origin/${profile.base}`, sha, profile);
  const env = agentEnv(agent, commandEnv(ctx.config, profile.envPass, await isolation(ctx, repo), { EGON_WORKTREE: worktree }));
  const logPath = join(repo.stateDir, `base-verify-${sha.slice(0, 12)}.log`);
  stateDirOf(repo, repo.stateDir);
  let output = '';
  let result: BaseVerify = { base: profile.base, sha, ok: true, at: ctx.now().toISOString(), ended: 'verify: not set', log: logPath };
  for (const name of ['setup', 'verify'] as const) {
    const command = profile.commands[name];
    if (command === '') continue;
    let r;
    try {
      r = await ctx.runShell(`exec 2>&1\n${command}`, { cwd: worktree, env, timeoutMs: profile.limits.commandMinutes * 60_000, ...asAgent(agent) });
    } finally {
      await sweep(ctx, agent);
    }
    output += `$ ${name}\n${r.stdout}\n`;
    const ok = r.code === 0 && !r.timedOut;
    result = { ...result, ok, ended: `${name}: ${describeEnd(r)}` };
    if (!ok) break;
  }
  writeFileSync(logPath, output, { mode: stateModes(repo).file });
  writeAtomic(statePath(repo), `${JSON.stringify(result, null, 2)}\n`, stateModes(repo).file);
  appendEvent(repo, ctx.now(), { event: 'base-verify', detail: `${sha.slice(0, 7)}: ${result.ok ? 'green' : 'red'} (${result.ended})` });
  return result;
}
