// An FR's worktree. Recreating a missing one (FR 0012, FR 0051): from which branch, or why not.
// Removing it (ADR-005 §2.4): never with uncommitted changes, and robust against
// what macOS writes into a folder on its own. Finder writes `.DS_Store` into a folder that is
// open, also while git deletes it; `git worktree remove` then unregisters the worktree, deletes
// its files and fails on the folder with "Directory not empty" (egon.works, 2026-12-02).
import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { uncommitted } from './checks/range.ts';
import type { Ctx } from './context.ts';
import { Failure } from './errors.ts';
import type { Repo } from './repo.ts';
import type { FrState, Status } from './state.ts';
import { visiblePath } from './touches.ts';

/** FRs whose worktree `egon run` needs; a Failed or finished FR is not doctor's to repair. */
export const IN_PROGRESS: readonly Status[] = ['running', 'waiting_input', 'waiting_approval'];

/** Where the missing worktree of an FR in progress can be recreated from, or why it cannot. */
export type WorktreeSource =
  | { readonly from: 'local' | 'origin' }
  /** Merged and post_merge green: finish had begun, and the next run ends it. */
  | { readonly from: 'finishing' }
  /** `branchless`: no fr/<id> at all. `kept`: the branch fr/<id>-blocked-<n> the FR's work may be on. */
  | { readonly from: 'none'; readonly why: string; readonly branchless: boolean; readonly kept?: string };

/**
 * The one rule for a missing worktree, which doctor's check, `doctor --fix` and `openFr` go by
 * (FR 0051). The local fr/<id> is the FR's branch and is never judged. Origin's is taken only
 * where the run state shows no work of the FR that it cannot be shown to hold: a repair from a
 * branch without the FR's commits would have the run build on without them.
 */
export async function worktreeSource(ctx: Ctx, repo: Repo, state: FrState): Promise<WorktreeSource> {
  // finish removes the worktree first, then the branches: cut off anywhere in between, the next
  // run ends it, whatever branch is left (never a worktree recreated for a merged FR).
  if (state.postMerged?.ok === true) return { from: 'finishing' };
  const branch = `fr/${state.id}`;
  const exists = (ref: string) => ctx.git.ok(['rev-parse', '--verify', '--quiet', ref], { cwd: repo.main });
  if (await exists(`refs/heads/${branch}`)) return { from: 'local' };
  const origin = `refs/remotes/origin/${branch}`;
  let why = `no branch ${branch}, here or on origin, to recreate the worktree from`;
  const onOrigin = await exists(origin);
  if (onOrigin) {
    const lacks = await lacking(ctx, repo, origin, namedCommits(state));
    if (lacks) why = `the local ${branch} is gone, and origin/${branch} lacks commit ${lacks.slice(0, 7)}, which the run state names`;
    else if (builtSinceVerify(state)) {
      const since = state.verified ? 'a build session ended since the last verify' : 'a build session ended without a verify after it';
      why = `the local ${branch} is gone, and ${since}, so origin/${branch} cannot be shown to hold its commits`;
    } else return { from: 'origin' };
  }
  const kept = await keptWork(ctx, repo, state);
  return { from: 'none', why: kept ? `${why}; the FR's work may be on ${kept}` : why, branchless: !onOrigin, ...(kept ? { kept } : {}) };
}

/** The commits of the FR's branch the run state names, the latest stage first. */
function namedCommits(state: FrState): string[] {
  return [state.reviewed?.sha, state.finalized?.sha, state.verified?.sha, state.conversation?.handedIn?.sha, state.testsCommit].filter((sha) => sha !== undefined);
}

/** The first of `commits` that is neither `ref`'s head nor an ancestor of it; one git does not know is such a one. */
async function lacking(ctx: Ctx, repo: Repo, ref: string, commits: readonly string[]): Promise<string | undefined> {
  for (const sha of commits) {
    if (!(await ctx.git.ok(['merge-base', '--is-ancestor', sha, ref], { cwd: repo.main }))) return sha;
  }
  return undefined;
}

/**
 * Whether a build session ended after the FR was last verified, or at all where it never was:
 * what it committed, no commit in the run state names. A time that cannot be read counts.
 */
function builtSinceVerify(state: FrState): boolean {
  const verified = state.verified ? Date.parse(state.verified.at) : undefined;
  return state.sessions.some((s) => s.kind === 'build' && s.endedAt !== undefined && (verified === undefined || !(Date.parse(s.endedAt) <= verified)));
}

/**
 * The branch a block kept that may hold the FR's work: the highest fr/<id>-blocked-<n> that
 * descends from this try's reservation and contains every commit the run state names.
 */
async function keptWork(ctx: Ctx, repo: Repo, state: FrState): Promise<string | undefined> {
  const reservation = state.reservation?.sha;
  if (!reservation) return undefined;
  const prefix = `fr/${state.id}-blocked-`;
  const refs = await ctx.git.out(['for-each-ref', '--format=%(refname)', `refs/heads/${prefix}*`], { cwd: repo.main });
  const number = (name: string) => Number(name.slice(prefix.length));
  const names = refs
    .split('\n')
    .map((ref) => ref.slice('refs/heads/'.length))
    .filter((name) => name.startsWith(prefix) && /^[0-9]+$/.test(name.slice(prefix.length)))
    .sort((a, b) => number(b) - number(a));
  for (const name of names) {
    if (!(await lacking(ctx, repo, `refs/heads/${name}`, [reservation, ...namedCommits(state)]))) return name;
  }
  return undefined;
}

/** Files macOS writes into folders by itself; nothing of the FR's work. */
const SYSTEM_FILES = new Set(['.DS_Store']);

function normal(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** An untracked file of macOS's own in `git status --porcelain` (`?? <path>`). */
export function systemFile(entry: string): boolean {
  return entry.startsWith('?? ') && SYSTEM_FILES.has(basename(entry.slice(3)));
}

/** The first ten changes on one line, as git lists them, for an event or a notice. */
export function changesLine(changes: readonly string[]): string {
  return changes.slice(0, 10).map(visiblePath).join(', ');
}

/** True while git lists `path` as one of the repository's worktrees. */
export async function isWorktree(ctx: Ctx, repo: Repo, path: string): Promise<boolean> {
  const list = await ctx.git.out(['worktree', 'list', '--porcelain', '-z'], { cwd: repo.main });
  const wanted = normal(path);
  return list
    .split('\0')
    .filter((field) => field.startsWith('worktree '))
    .some((field) => normal(field.slice('worktree '.length)) === wanted);
}

/** Uncommitted changes in a worktree that are not macOS's own files (`git status --porcelain`). */
export async function workInProgress(ctx: Ctx, path: string): Promise<string[]> {
  return (await uncommitted(ctx, path)).filter((c) => !systemFile(c));
}

/** Files below `dir` that are not macOS's own, relative to it. */
export function strayFiles(dir: string, top = dir): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...strayFiles(path, top));
    else if (!SYSTEM_FILES.has(entry.name)) found.push(relative(top, path));
  }
  return found;
}

/**
 * Removes the worktree at `path` when it has no uncommitted changes. Returns the changes that
 * kept it; an empty list means it is gone (or was not there). A folder git no longer knows as a
 * worktree is deleted when nothing but macOS's own files is left in it, else it is a Failure.
 */
export async function removeWorktree(ctx: Ctx, repo: Repo, path: string): Promise<string[]> {
  // A registered worktree whose folder a person deleted is left to `prune` below. Finder may
  // write a .DS_Store between the check and the remove, which git then refuses (unless the
  // person's ignore file names it): delete those and try again.
  for (let attempt = 1; existsSync(path) && (await isWorktree(ctx, repo, path)); attempt += 1) {
    const changes = await uncommitted(ctx, path);
    const dirty = changes.filter((c) => !systemFile(c));
    if (dirty.length > 0) return dirty;
    for (const c of changes) rmSync(join(path, c.slice(3)), { force: true });
    const removed = await ctx.git.run(['worktree', 'remove', path], { cwd: repo.main });
    if (removed.code === 0 || !(await isWorktree(ctx, repo, path))) break;
    if (attempt === 3) throw new Failure(`git worktree remove ${path}: ${removed.stderr.trim()}`);
  }
  // Not, or no longer, a worktree: only what macOS wrote there may be left.
  if (existsSync(path)) {
    const stray = strayFiles(path);
    if (stray.length > 0) {
      throw new Failure(`${path} is not a git worktree, but holds files; not removed: ${stray.slice(0, 10).join(', ')}`);
    }
    rmSync(path, { recursive: true, force: true });
  }
  await ctx.git.out(['worktree', 'prune'], { cwd: repo.main });
  return [];
}
