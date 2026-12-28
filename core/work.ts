// The clones the agent works in (ADR-010 §2.4): one per FR and one for the base, made by the
// agent from the core's repository with `git clone --no-local`, in attended operation too
// (Boris, 2026-12-03). Sessions and profile commands run there; the core's own worktree stays
// the copy it checks, finalizes and pushes from, and nobody else works in it.
//
// Two crossings per session. Before it, the clone takes the core's branch and base, as the
// agent (`git fetch origin`). After it, the core takes the clone's branch with `git fetch
// <clone>`, whose upload-pack runs no command from the clone's configuration (ADR-010 C8), and
// judges it with its own git in its own repository. The core never runs git in a clone as
// itself, only as the agent, through Git.runAs, without the clone's fsmonitor or hooks.
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { agentGit, agentGitOut, agentOf, removeAgentFolder, type Agent } from './agent.ts';
import { head } from './checks/range.ts';
import type { Ctx } from './context.ts';
import { Failure } from './errors.ts';
import type { FrContext } from './frctx.ts';
import type { Repo } from './repo.ts';
import { appendEvent } from './runstate.ts';
import type { PendingConflict } from './state.ts';
import { isWorktree, strayFiles, systemFile, workInProgress } from './worktree.ts';
import { ignoreProblem, placeLocalEnv } from './local-env.ts';
import type { Profile } from './profile.ts';

/** The FR's clone. */
export function workPath(agent: Agent, id: string): string {
  return join(agent.workDir, id);
}

/** The FR's clone for showing paths from it; undefined where this machine's settings name no agent. */
export function shownRoot(ctx: Ctx, repo: Repo, id: string): string | undefined {
  try {
    return workPath(agentOf(ctx, repo), id);
  } catch {
    return undefined;
  }
}

/** The clone of the base: verify on the base, and the pick session. */
export function baseWorkPath(agent: Agent): string {
  return join(agent.workDir, 'base');
}

/** The core's own ref for what the clone's branch holds; never pushed. */
export function takenRef(id: string): string {
  return `refs/egon/work/${id}`;
}

/** Makes the clone at `path` when there is none yet; true when it made one. */
async function ensureClone(ctx: Ctx, repo: Repo, agent: Agent, path: string): Promise<boolean> {
  if (existsSync(join(path, '.git'))) return false;
  if (existsSync(path)) {
    const stray = strayFiles(path);
    if (stray.length > 0) throw new Failure(`${path} is not a clone, but holds files: ${stray.slice(0, 10).join(', ')}; a person needs to look at it`);
    await removeAgentFolder(ctx, agent, path);
  }
  // The agent's own folder in autonomous operation is `egon host install`'s.
  if (!agent.user) mkdirSync(agent.workDir, { recursive: true });
  await agentGitOut(ctx, agent, agent.workDir, ['clone', '--quiet', '--no-local', '--no-checkout', '--no-tags', repo.main, path]);
  return true;
}

/**
 * A plain `git fetch` in the clone gets what the core's own fetch gets, under the same names.
 * git's refspec of a clone maps the source's local branches, and the core's repository keeps a
 * local main where it was made: a session's `git fetch` set origin/main back to it, and the
 * session put it right with `git update-ref` (a client project, 2026-12-14).
 */
async function fetchLikeTheCore(ctx: Ctx, agent: Agent, path: string, refspecs: readonly [string, ...string[]]): Promise<void> {
  const [first, ...rest] = refspecs;
  await agentGitOut(ctx, agent, path, ['config', '--replace-all', 'remote.origin.fetch', first]);
  for (const refspec of rest) await agentGitOut(ctx, agent, path, ['config', '--add', 'remote.origin.fetch', refspec]);
}

/** Fetches the clone's fr/<id> into the core's repository (takenRef); returns its commit. */
async function fetchWork(ctx: Ctx, frc: FrContext): Promise<string> {
  const ref = takenRef(frc.id);
  await ctx.git.out(['fetch', '--quiet', '--no-tags', frc.work, `+refs/heads/fr/${frc.id}:${ref}`], { cwd: frc.repo.main, timeoutMs: 120_000 });
  return ctx.git.out(['rev-parse', `${ref}^{commit}`], { cwd: frc.repo.main });
}

/**
 * The FR's clone exists, is on fr/<id> and agrees with the core's worktree; returns the commit
 * both are at. The clone follows the core (finalize, a catch-up, a push from elsewhere); commits
 * of a session the core has not taken yet (the run ended in between) come to the core.
 * Anything else is for a person.
 */
export async function prepareWork(ctx: Ctx, frc: FrContext): Promise<string> {
  const { core, theirs } = await syncClone(ctx, frc);
  const { agent, work, id } = frc;
  const branch = `fr/${id}`;
  if (theirs === core) return core;
  if (await ctx.git.ok(['merge-base', '--is-ancestor', theirs, core], { cwd: frc.worktree })) {
    await agentGitOut(ctx, agent, work, ['merge', '--quiet', '--ff-only', `refs/remotes/origin/${branch}`]);
    return core;
  }
  if (await ctx.git.ok(['merge-base', '--is-ancestor', core, theirs], { cwd: frc.worktree })) {
    // Merged, the worktree may be on a branch of the person's or gone, and git in it would move that
    // branch or the main checkout: what the clone has more is not the FR's any more (FR 0058).
    if (!(await onOwnBranch(ctx, frc))) return theirs;
    await ctx.git.out(['merge', '--quiet', '--ff-only', theirs], { cwd: frc.worktree });
    appendEvent(frc.repo, ctx.now(), { event: 'work-taken', fr: id, detail: `${core.slice(0, 7)} -> ${theirs.slice(0, 7)}` });
    return theirs;
  }
  throw new Failure(`the clone ${work} and the worktree ${frc.worktree} diverged (${theirs.slice(0, 7)} and ${core.slice(0, 7)}); a person needs to look at it`);
}

/** Whether the FR's worktree is one git lists, with fr/<id> checked out. */
async function onOwnBranch(ctx: Ctx, frc: FrContext): Promise<boolean> {
  if (!existsSync(frc.worktree) || !(await isWorktree(ctx, frc.repo, frc.worktree))) return false;
  return (await ctx.git.run(['symbolic-ref', '--quiet', 'HEAD'], { cwd: frc.worktree })).stdout.trim() === `refs/heads/fr/${frc.id}`;
}

/**
 * An FR built in conversation goes back to the person (ADR-012 §2.6): the clone follows the core
 * (finalize, a catch-up), never the other way round. What the person committed since stays in
 * the clone for the next hand-over, which takes it (`prepareWork`).
 */
export async function followCore(ctx: Ctx, frc: FrContext): Promise<void> {
  const { core, theirs } = await syncClone(ctx, frc);
  if (theirs === core || !(await ctx.git.ok(['merge-base', '--is-ancestor', theirs, core], { cwd: frc.worktree }))) return;
  await agentGitOut(ctx, frc.agent, frc.work, ['merge', '--quiet', '--ff-only', `refs/remotes/origin/fr/${frc.id}`]);
}

/** The clone exists, on fr/<id>, with the core's branch and base fetched: the commits of both. */
async function syncClone(ctx: Ctx, frc: FrContext): Promise<{ readonly core: string; readonly theirs: string }> {
  if (ctx.config.work !== '') throw new Failure('a session does not prepare clones');
  const { agent, work, id } = frc;
  const branch = `fr/${id}`;
  const made = await ensureClone(ctx, frc.repo, agent, work);
  // The core's branch and its base, under the names they have in the core: origin/<base> means
  // in the clone what it means to the core.
  const refspecs = [`+refs/heads/${branch}:refs/remotes/origin/${branch}`, `+refs/remotes/${frc.baseRef}:refs/remotes/${frc.baseRef}`] as const;
  await fetchLikeTheCore(ctx, agent, work, refspecs);
  await agentGitOut(ctx, agent, work, ['fetch', '--quiet', '--no-tags', 'origin', ...refspecs]);
  if (made) await agentGitOut(ctx, agent, work, ['checkout', '--quiet', '-B', branch, `refs/remotes/origin/${branch}`]);
  const on = (await agentGit(ctx, agent, work, ['symbolic-ref', '--quiet', 'HEAD'])).stdout.trim();
  if (on !== `refs/heads/${branch}`) throw new Failure(`the clone ${work} is on ${on || 'a detached HEAD'}, not on ${branch}; a person needs to look at it`);
  // The project's local env files, anew before every session and command (FR 0021).
  await placeLocalEnv(ctx, frc.repo, agent, frc.profile, work);

  // The branch itself, which the worktree is on until the FR is merged; after that a person may have
  // checked out something else there (FR 0058).
  const core = await ctx.git.out(['rev-parse', '--verify', `refs/heads/${branch}^{commit}`], { cwd: frc.repo.main });
  return { core, theirs: await fetchWork(ctx, frc) };
}

/**
 * After a build session: the core takes what the clone's fr/<id> holds. `synced` is the commit
 * both were at when the session started; the core's worktree must still be there. As before
 * clones, a session may rewrite its own commits: the checks after it judge that (the tests
 * commit, fr/<id> on origin), not this crossing. Returns the core's head.
 */
export async function takeWork(ctx: Ctx, frc: FrContext, synced: string): Promise<string> {
  const theirs = await fetchWork(ctx, frc);
  const core = await head(ctx, frc.worktree);
  if (theirs === core) return core;
  if (core !== synced) {
    throw new Failure(`the worktree ${frc.worktree} moved from ${synced.slice(0, 7)} to ${core.slice(0, 7)} while the session ran; a person needs to look at it`);
  }
  const own = await workInProgress(ctx, frc.worktree);
  if (own.length > 0) throw new Failure(`the worktree ${frc.worktree} has changes of its own: ${own.slice(0, 10).join(', ')}; a person needs to look at it`);
  await ctx.git.out(['reset', '--quiet', '--hard', theirs], { cwd: frc.worktree });
  return theirs;
}

export interface WorkState {
  readonly head: string;
  /** The branch checked out; empty on a detached HEAD. */
  readonly branch: string;
  /** Uncommitted changes and untracked files, `git status --porcelain` lines; macOS's own left out. */
  readonly changes: readonly string[];
}

/** The clone as the agent's git sees it. */
export async function workState(ctx: Ctx, frc: Pick<FrContext, 'agent' | 'work'>): Promise<WorkState> {
  const { agent, work } = frc;
  const sha = await agentGitOut(ctx, agent, work, ['rev-parse', 'HEAD']);
  const branch = (await agentGit(ctx, agent, work, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
  return { head: sha, branch, changes: await workChanges(ctx, frc) };
}

/** The clone's uncommitted changes alone (WorkState.changes). */
export async function workChanges(ctx: Ctx, { agent, work }: Pick<FrContext, 'agent' | 'work'>): Promise<string[]> {
  const status = await agentGitOut(ctx, agent, work, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  return status.split('\0').filter((entry) => entry !== '' && !systemFile(entry));
}

/**
 * Opens the merge of a conflict round in the clone, where the build session resolves it
 * (steps/conflict.ts). A merge already open stays, and so does a round that has moved on from
 * the FR head (a session resumed after its merge commit).
 */
export async function openConflictMerge(ctx: Ctx, frc: FrContext, c: PendingConflict, message: string): Promise<void> {
  const { agent, work } = frc;
  if ((await agentGit(ctx, agent, work, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0) return;
  if ((await agentGitOut(ctx, agent, work, ['rev-parse', 'HEAD'])) !== c.head) return;
  const rules = c.directoryRenames === false ? ['-c', 'merge.directoryRenames=false'] : [];
  const r = await agentGit(ctx, agent, work, [...rules, 'merge', '--no-ff', '--no-edit', '-m', message, c.base]);
  // Merged on its own after all: the merge commit is checked like a session's.
  if (r.code === 0) return;
  const unmerged = await agentGitOut(ctx, agent, work, ['diff', '--name-only', '-z', '--diff-filter=U']);
  if (unmerged === '') {
    await agentGit(ctx, agent, work, ['merge', '--abort']);
    throw new Failure(`merging ${c.base.slice(0, 7)} in the clone ${work} failed without a conflict: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  }
}

/** Whether a merge is still open in the clone: a conflict round the session did not commit. */
export async function workMergeOpen(ctx: Ctx, frc: FrContext): Promise<boolean> {
  if (!existsSync(join(frc.work, '.git'))) return false;
  return (await agentGit(ctx, frc.agent, frc.work, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0;
}

/** A lost conflict round in the clone: the open merge and the round's commits go, back to `sha`. */
export async function resetWork(ctx: Ctx, frc: FrContext, sha: string): Promise<void> {
  const { agent, work } = frc;
  if (!existsSync(join(work, '.git'))) return;
  if ((await agentGit(ctx, agent, work, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0) {
    await agentGit(ctx, agent, work, ['merge', '--abort']);
  }
  await agentGitOut(ctx, agent, work, ['reset', '--quiet', '--hard', sha]);
  const left = (await workState(ctx, frc)).changes;
  if (left.length > 0) throw new Failure(`files the lost conflict round left in the clone ${work}: ${left.slice(0, 10).join(', ')}; a person needs to look at it`);
}

/**
 * Removes a clone when it holds no uncommitted change; returns the changes that kept it (empty:
 * gone, or never there). A folder without a clone in it goes when nothing but macOS's own files
 * is left in it.
 */
export async function removeWork(ctx: Ctx, agent: Agent, path: string): Promise<string[]> {
  if (!existsSync(path)) return [];
  if (existsSync(join(path, '.git'))) {
    const changes = (await workState(ctx, { agent, work: path })).changes;
    if (changes.length > 0) return [...changes];
  } else {
    const stray = strayFiles(path);
    if (stray.length > 0) throw new Failure(`${path} is not a clone, but holds files; not removed: ${stray.slice(0, 10).join(', ')}`);
  }
  await removeAgentFolder(ctx, agent, path);
  return [];
}

/** The clone of the base, at `sha` of `baseRef` (`origin/<base>`); returns its path. */
export async function prepareBaseWork(ctx: Ctx, repo: Repo, agent: Agent, baseRef: string, sha: string, profile?: Pick<Profile, 'envAllow' | 'localEnv'>): Promise<string> {
  const path = baseWorkPath(agent);
  await ensureClone(ctx, repo, agent, path);
  const refspec = `+refs/remotes/${baseRef}:refs/remotes/${baseRef}`;
  await fetchLikeTheCore(ctx, agent, path, [refspec]);
  await agentGitOut(ctx, agent, path, ['fetch', '--quiet', '--no-tags', 'origin', refspec]);
  // --force: the clone is the agent's own; what setup or verify changed there goes.
  const r = await agentGit(ctx, agent, path, ['checkout', '--quiet', '--force', '--detach', sha]);
  if (r.code !== 0) throw new Failure(`cannot check out ${sha.slice(0, 7)} in ${path}: ${r.stderr.trim()}`);
  if (profile) await placeLocalEnv(ctx, repo, agent, profile, path);
  return path;
}

/**
 * What keeps the local env files out of a clone of the base at `sha`, before the run takes an FR
 * (code review of FR 0021): else it reserved the FR, and its clone refused the files after.
 */
export async function baseCloneProblem(ctx: Ctx, repo: Repo, agent: Agent, baseRef: string, sha: string, profile: Pick<Profile, 'localEnv'>): Promise<string | undefined> {
  if (profile.localEnv.length === 0) return undefined;
  return ignoreProblem(ctx, agent, profile, await prepareBaseWork(ctx, repo, agent, baseRef, sha));
}
