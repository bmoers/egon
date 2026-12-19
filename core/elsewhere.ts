// Whose a fr/<id> on origin is, for an instance that has no run state for it (ADR-013 §2.5): the
// run, `egon next` and `egon doctor` all read it the same way.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { agentOf } from './agent.ts';
import type { Ctx } from './context.ts';
import type { GitHub } from './github/client.ts';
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

/** After this long without an open pull request, a reservation elsewhere is named as left behind (ADR-013 §2.7). */
export const LEFT_BEHIND_MS = 24 * 60 * 60 * 1000;

/** Old enough to ask about: its reservation commit is older than 24 hours. A branch without one has no age. */
export function oldReservation(f: Pick<ElsewhereFr, 'since'>, now: Date): boolean {
  if (f.since === undefined) return false;
  const at = Date.parse(f.since);
  return !Number.isNaN(at) && now.getTime() - at > LEFT_BEHIND_MS;
}

/**
 * Whether a reservation elsewhere is left behind (ADR-013 §2.7): older than 24 hours, and no open
 * pull request of the FR, neither from fr/<id> nor the blocking one from fr/<id>-block, which
 * keeps its reservation while it waits for a check or a person. An FR that is merged (`merged`:
 * it lies in done/ on the base) is not: a person merged its pull request, and the branch goes
 * when its instance looks again. GitHub is asked only for an old one that is not merged. It only
 * ever leads to a notice: nothing is taken over, freed or deleted by it.
 */
export async function leftBehind(gh: GitHub, f: ElsewhereFr, now: Date, merged: () => Promise<boolean>): Promise<boolean> {
  if (!oldReservation(f, now)) return false;
  if (await merged()) return false;
  for (const branch of [`fr/${f.id}`, `fr/${f.id}-block`]) {
    const open = await gh.call<unknown[]>('GET', gh.path(`pulls?state=open&head=${encodeURIComponent(`${gh.repo.owner}:${branch}`)}`));
    if (open.length > 0) return false;
  }
  return true;
}

/** One FR of the list as a person reads it in a terminal: who holds it and since when. */
export function elsewhereLine(f: ElsewhereFr): string {
  const since = f.since ? `, since ${f.since}` : '';
  if (f.mine) return `${f.id} (under this instance's name${since}, but without run state here)`;
  return `${f.id} (${f.instance ?? 'someone unknown'}${since}${f.left ? ', left behind: older than 24 hours and no open pull request' : ''})`;
}
