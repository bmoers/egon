// finish (ADR-005 §2.4): after the merge, remove the worktree and the agent's clone (never with
// uncommitted changes),
// delete the local and the remote branch, let the person's checkout follow the base where that
// is a safe fast-forward, and hand back what the FR's `## Owner checklist` names for after the
// merge, which the core reports over the channels without waiting for it (ADR-003 §2.3).
import { agentOf } from '../agent.ts';
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import { afterMergeChecklist, readFr } from '../fr.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, followBase, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { readFrState, updateFrState } from '../state.ts';
import { listFrPaths } from '../store.ts';
import { removeWork, workPath } from '../work.ts';
import { removeWorktree } from '../worktree.ts';

export interface FinishResult {
  /**
   * What the owner checklist of the FR, as it lies in done/ on the base, names for after the
   * merge; absent when it names nothing more.
   */
  readonly afterMerge?: string;
}

export async function finish(ctx: Ctx, repo: Repo, gh: GitHub, profile: Profile, id: string): Promise<FinishResult> {
  const state = readFrState(repo, id);
  if (!state) throw new Failure(`FR ${id} has no run state`);
  const dirty = await removeWorktree(ctx, repo, state.worktree);
  if (dirty.length > 0) {
    throw new Failure(`worktree ${state.worktree} has uncommitted changes; not removed: ${dirty.slice(0, 10).join(', ')}`);
  }
  const work = workPath(agentOf(ctx, repo), id);
  const left = await removeWork(ctx, agentOf(ctx, repo), work);
  if (left.length > 0) throw new Failure(`the clone ${work} has uncommitted changes; not removed: ${left.slice(0, 10).join(', ')}`);
  if (await ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/fr/${id}`], { cwd: repo.main })) {
    // Squash-merged, so git does not see it as merged; the PR holds the commits.
    await ctx.git.out(['branch', '-D', `fr/${id}`], { cwd: repo.main });
  }
  const deleted = await gh.request('DELETE', gh.path(`git/refs/heads/fr/${id}`));
  if (deleted.status !== 204 && deleted.status !== 422 && deleted.status !== 404) {
    throw new Failure(`deleting fr/${id} on origin: HTTP ${deleted.status}`);
  }

  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const ref = `origin/${profile.base}`;
  // By the file name: in a monorepo it lies in its area below done/ (ADR-003 §2.3).
  const done = `${profile.paths.features}/done/`;
  const path = (await listFrPaths(ctx, repo, ref, profile.paths.features)).find((p) => p.startsWith(done) && (p.split('/').pop() ?? '').startsWith(`${id}-`));
  const bytes = path ? await readAtRef(ctx, repo, ref, path) : undefined;
  const fr = path && bytes ? readFr(path, bytes, profile.paths.features).fr : undefined;
  const afterMerge = fr ? afterMergeChecklist(fr) : undefined;

  // A try only: the FR is merged and its branches are gone; the checkout is the person's.
  let stayed: string | undefined;
  try {
    stayed = await followBase(ctx, repo, profile.base);
  } catch (error) {
    stayed = error instanceof Error ? error.message : String(error);
  }
  const now = ctx.now();
  updateFrState(repo, id, (s) => ({ ...s, stage: 'deploy', status: 'complete' }), now);
  appendEvent(repo, now, { event: 'finished', fr: id });
  appendEvent(repo, now, stayed ? { event: 'base-not-followed', fr: id, detail: stayed } : { event: 'base-followed', fr: id, detail: profile.base });
  return afterMerge ? { afterMerge } : {};
}
