// finish (ADR-005 §2.4): after the merge, remove the worktree and the agent's clone (never with
// uncommitted changes: such a folder stays, and the FR is finished all the same, FR 0058),
// delete the local and the remote branch, let the person's checkout follow the base where that
// is a safe fast-forward, and hand back what the FR's `## Owner checklist` names for after the
// merge, which the core reports over the channels without waiting for it (ADR-003 §2.3).
import { existsSync } from 'node:fs';
import { agentOf } from '../agent.ts';
import { head } from '../checks/range.ts';
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import { afterMergeChecklist, readFr } from '../fr.ts';
import type { GitHub } from '../github/client.ts';
import { MESSAGES } from '../i18n.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, followBase, readAtRef, type Repo } from '../repo.ts';
import { dropOwnBranch } from '../reservation.ts';
import { appendEvent } from '../runstate.ts';
import { readFrState, updateFrState, type FrState } from '../state.ts';
import { listFrPaths } from '../store.ts';
import { removeWork, workPath } from '../work.ts';
import { changesLine, isWorktree, removeWorktree, workInProgress } from '../worktree.ts';
import { throwIfStopping } from '../wrap/proc.ts';

export interface FinishResult {
  /**
   * What the owner checklist of the FR, as it lies in done/ on the base, names for after the
   * merge; absent when it names nothing more.
   */
  readonly afterMerge?: string;
  /** What stayed because it has uncommitted changes; absent when both folders are gone. */
  readonly left?: LeftWork;
  /** The branch that holds commits made on a detached HEAD in the worktree, which is gone. */
  readonly kept?: string;
}

/** A folder of the FR's that stayed, with its changes as `git status --porcelain` lists them. */
export interface LeftFolder {
  readonly path: string;
  readonly changes: readonly string[];
}

export interface LeftWork {
  readonly worktree?: LeftFolder;
  /** `command`: the last command of the core's that is recorded as having changed the clone (exec.ts). */
  readonly clone?: LeftFolder & { readonly command?: string };
}

/** What stayed, as one line: each folder with its first changes, for the event and the notice. */
export function leftLine(left: LeftWork, words: { readonly worktree: string; readonly clone: string; readonly changedBy: (command: string) => string }): string {
  const { worktree, clone } = left;
  return [
    ...(worktree ? [`${words.worktree} ${worktree.path}: ${changesLine(worktree.changes)}`] : []),
    ...(clone ? [`${words.clone} ${clone.path}: ${changesLine(clone.changes)}${clone.command ? ` (${words.changedBy(clone.command)})` : ''}`] : []),
  ].join('; ');
}

/**
 * Commits a person made on a detached HEAD in the FR's worktree, which only its HEAD holds: they get
 * a branch, fr/<id>-kept-<n>, before a clean worktree goes. Not the FR's own, which its pull request
 * holds. Returns the branch, when there was something to keep.
 */
async function keepCommits(ctx: Ctx, repo: Repo, state: FrState): Promise<string | undefined> {
  const { id, worktree } = state;
  if (!existsSync(worktree) || !(await isWorktree(ctx, repo, worktree)) || (await workInProgress(ctx, worktree)).length > 0) return undefined;
  const sha = await head(ctx, worktree);
  for (const own of [`refs/heads/fr/${id}`, `refs/remotes/origin/fr/${id}`, state.reviewed?.sha, state.finalized?.sha]) {
    if (own !== undefined && (await ctx.git.ok(['merge-base', '--is-ancestor', sha, own], { cwd: repo.main }))) return undefined;
  }
  if ((await ctx.git.out(['for-each-ref', '--count=1', '--contains', sha, '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'], { cwd: repo.main })) !== '') return undefined;
  let n = 1;
  while (await ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/fr/${id}-kept-${n}`], { cwd: repo.main })) n += 1;
  const branch = `fr/${id}-kept-${n}`;
  await ctx.git.out(['branch', '--no-track', branch, sha], { cwd: repo.main });
  appendEvent(repo, ctx.now(), { event: 'commits-kept', fr: id, detail: `${branch} at ${sha.slice(0, 7)}, from a detached HEAD in ${worktree}` });
  return branch;
}

export async function finish(ctx: Ctx, repo: Repo, gh: GitHub, profile: Profile, id: string): Promise<FinishResult> {
  const state = readFrState(repo, id);
  if (!state) throw new Failure(`FR ${id} has no run state`);
  const kept = await keepCommits(ctx, repo, state);
  const inTree = await removeWorktree(ctx, repo, state.worktree);
  const work = workPath(agentOf(ctx, repo), id);
  const inClone = await removeWork(ctx, agentOf(ctx, repo), work);
  const left: LeftWork = {
    ...(inTree.length > 0 ? { worktree: { path: state.worktree, changes: inTree } } : {}),
    ...(inClone.length > 0 ? { clone: { path: work, changes: inClone, ...(state.cloneChangedBy ? { command: state.cloneChangedBy } : {}) } } : {}),
  };
  if (await ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/fr/${id}`], { cwd: repo.main })) {
    // Squash-merged, so git does not see it as merged; the PR holds the commits.
    const deleted = await ctx.git.run(['branch', '-D', `fr/${id}`], { cwd: repo.main });
    throwIfStopping('finish');
    // git keeps the branch while the worktree that stayed has it checked out, in a rebase too.
    if (deleted.code !== 0 && !left.worktree) throw new Failure(`git branch -D fr/${id}: ${deleted.stderr.trim()}`);
  }
  // Its own reservation, merged: the branch goes. One someone else made since stays (ADR-013 §2.7).
  await dropOwnBranch(ctx, repo, gh, id, state);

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
  const some = left.worktree !== undefined || left.clone !== undefined;
  if (some) appendEvent(repo, now, { event: 'left', fr: id, detail: leftLine(left, MESSAGES.en.stayed) });
  appendEvent(repo, now, stayed ? { event: 'base-not-followed', fr: id, detail: stayed } : { event: 'base-followed', fr: id, detail: profile.base });
  return { ...(afterMerge ? { afterMerge } : {}), ...(some ? { left } : {}), ...(kept ? { kept } : {}) };
}
