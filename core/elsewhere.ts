// Whose a fr/<id> on origin is, for an instance that has no run state for it (ADR-013 §2.5): the
// run, `egon next` and `egon doctor` all read it the same way.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { agentOf } from './agent.ts';
import type { Ctx } from './context.ts';
import { reservationOf } from './reservation.ts';
import type { Repo } from './repo.ts';
import type { ElsewhereFr } from './runstate.ts';
import { readFrState } from './state.ts';
import { readBlockState } from './steps/block.ts';
import { workPath } from './work.ts';

/**
 * With run state or a blocking state the FR is open here. Else the branch's reservation commit
 * says: another instance's name, or this one's, whose run state was then lost here (or another
 * checkout has the same name). A branch without such a commit (an earlier release, or made by
 * hand) names nobody, and what lies here decides as before (ADR-012 §2.2): with a local branch or
 * a folder of the FR the run state was lost, which stays Failed (ADR-001 §2); with nothing it is
 * someone's unknown. Reads origin/fr/<id> as the last fetch left it.
 */
export async function whoseBranch(ctx: Ctx, repo: Repo, id: string, base: string, instance: string): Promise<'here' | ElsewhereFr> {
  if (readFrState(repo, id) || readBlockState(repo, id)) return 'here';
  const by = await reservationOf(ctx, repo, `origin/${base}`, `refs/remotes/origin/fr/${id}`, id);
  if (by) return { id, instance: by.instance, since: by.at, ...(by.instance === instance ? { mine: true as const } : {}) };
  if (existsSync(join(repo.worktreesDir, id)) || existsSync(workPath(agentOf(ctx, repo), id))) return 'here';
  if (await ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/fr/${id}`], { cwd: repo.main })) return 'here';
  return { id };
}

/** Every fr/<id> of `remote` that is not open here, in ID order. */
export async function branchesElsewhere(ctx: Ctx, repo: Repo, remote: ReadonlySet<string>, base: string, instance: string): Promise<ElsewhereFr[]> {
  const seen: ElsewhereFr[] = [];
  for (const id of [...remote].sort()) {
    const whose = await whoseBranch(ctx, repo, id, base, instance);
    if (whose !== 'here') seen.push(whose);
  }
  return seen;
}

/** One FR of the list as a person reads it in a terminal: who holds it and since when. */
export function elsewhereLine(f: ElsewhereFr): string {
  const since = f.since ? `, since ${f.since}` : '';
  return f.mine ? `${f.id} (under this instance's name${since}, but without run state here)` : `${f.id} (${f.instance ?? 'someone unknown'}${since})`;
}
