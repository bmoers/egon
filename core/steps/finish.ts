// finish (ADR-005 §2.4): after the merge, remove the worktree (never with uncommitted changes),
// delete the local and the remote branch, and hand back the FR's `## Owner checklist`, which
// the core reports over the channels without waiting for it (ADR-003 §2.3).
import { existsSync } from 'node:fs';
import { uncommitted } from '../checks/range.ts';
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import { readFr, SECTION, sectionText } from '../fr.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { readFrState, updateFrState } from '../state.ts';
import { listFrPaths } from '../store.ts';

export interface FinishResult {
  /** The owner checklist of the FR as it lies in done/ on the base; absent when it has none. */
  readonly ownerChecklist?: string;
}

export async function finish(ctx: Ctx, repo: Repo, gh: GitHub, profile: Profile, id: string): Promise<FinishResult> {
  const state = readFrState(repo, id);
  if (!state) throw new Failure(`FR ${id} has no run state`);
  if (existsSync(state.worktree)) {
    const dirty = await uncommitted(ctx, state.worktree);
    if (dirty.length > 0) {
      throw new Failure(`worktree ${state.worktree} has uncommitted changes; not removed: ${dirty.slice(0, 10).join(', ')}`);
    }
    await ctx.git.out(['worktree', 'remove', state.worktree], { cwd: repo.main });
  }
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
  let checklist: string | undefined;
  if (path && bytes) {
    const fr = readFr(path, bytes, profile.paths.features).fr;
    if (fr) checklist = sectionText(fr, SECTION.ownerChecklist);
    // "None." in the section is the FR's way to say there is nothing to do.
    if (checklist !== undefined && /^(none|nothing)\.?$/i.test(checklist.trim())) checklist = undefined;
  }

  const now = ctx.now();
  updateFrState(repo, id, (s) => ({ ...s, stage: 'deploy', status: 'complete' }), now);
  appendEvent(repo, now, { event: 'finished', fr: id });
  return checklist ? { ownerChecklist: checklist } : {};
}
