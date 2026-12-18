// Letting an FR go that egon did not end itself (Boris, 2026-12-14): its work lies in done/ on the
// base, merged by a person, or a person closed its PR and decided to build it anew
// (`egon resume <id> --rebuild`). As after a blocking PR (finishBlock): an open PR of the FR is
// closed with a word why, the worktree, the clone and the blocking PR's branches go, fr/<id> goes
// on origin, the local branch stays as fr/<id>-blocked-<n>, and the run state is archived beside
// it. An FR in ready/ then starts afresh from the base, counters at zero (ADR-005 §2.2).
import type { Ctx } from '../context.ts';
import { errorText, Failure } from '../errors.ts';
import type { GitHub } from '../github/client.ts';
import type { Repo } from '../repo.ts';
import { dropOwnBranch } from '../reservation.ts';
import { appendEvent } from '../runstate.ts';
import { readFrState } from '../state.ts';
import { listFrPaths } from '../store.ts';
import { archiveRunState, dropBlockBranch, keepWork, readBlockState } from './block.ts';

/**
 * The status folders FR `id` lies in on `ref` (`ready`, `done`, …): one, or none; more than one
 * while a person's change is half done (a copy in done/ beside the one in ready/), which is never
 * taken as done (a test in conflict.test.ts).
 */
export async function frFoldersAt(ctx: Ctx, repo: Repo, ref: string, features: string, id: string): Promise<string[]> {
  return (await listFrPaths(ctx, repo, ref, features))
    .filter((p) => (p.split('/').pop() ?? '').startsWith(`${id}-`))
    .map((p) => p.slice(features.length + 1).split('/')[0] ?? '');
}

/** FR `id` lies in done/ on `ref`, and nowhere else. */
export async function doneAt(ctx: Ctx, repo: Repo, ref: string, features: string, id: string): Promise<boolean> {
  const folders = await frFoldersAt(ctx, repo, ref, features, id);
  return folders.length > 0 && folders.every((f) => f === 'done');
}

/** Closes an open PR with a word why; a closed or merged one stays as it is. */
async function closeIfOpen(gh: GitHub, number: number, why: string): Promise<boolean> {
  if ((await gh.pr(number)).state !== 'OPEN') return false;
  await gh.call('POST', gh.path(`issues/${number}/comments`), { body: why }, [201]);
  await gh.call('PATCH', gh.path(`pulls/${number}`), { state: 'closed' });
  return true;
}

export interface Released {
  /** Where the run state lies now. */
  readonly archive: string;
  readonly keptBranch?: string;
  /** PRs egon closed on the way. */
  readonly closed: readonly number[];
}

/** Lets FR `id` go; `why` is the line for the event and for a PR it closes. */
export async function releaseFr(ctx: Ctx, repo: Repo, gh: GitHub, id: string, why: string): Promise<Released> {
  const state = readFrState(repo, id);
  const b = readBlockState(repo, id);
  if (!state && !b) throw new Failure(`FR ${id} has no run state to release`);
  const closed: number[] = [];
  if (b) {
    if (await closeIfOpen(gh, b.pr.number, why)) closed.push(b.pr.number);
    // A blocking worktree with changes stays for a person, as the FR's own does; it never holds the queue.
    try {
      await dropBlockBranch(ctx, repo, gh, b);
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      appendEvent(repo, ctx.now(), { event: 'worktree-kept', fr: id, detail: errorText(error) });
    }
  }
  if (state?.pr && (await closeIfOpen(gh, state.pr.number, why))) closed.push(state.pr.number);
  // Only this instance's own reservation goes; one someone else made since stays (ADR-013 §2.7).
  if (!(await dropOwnBranch(ctx, repo, gh, id, state))) appendEvent(repo, ctx.now(), { event: 'branch-left', fr: id, detail: `fr/${id} on origin is not this instance's reservation` });
  // A blocked FR's work was kept when it was blocked; else it is kept now.
  const keptBranch = (await keepWork(ctx, repo, id, state?.worktree)) ?? b?.keptBranch;
  const archive = archiveRunState(repo, id, keptBranch);
  appendEvent(repo, ctx.now(), { event: 'released', fr: id, detail: `${why}; ${archive}` });
  return { archive, ...(keptBranch ? { keptBranch } : {}), closed };
}
