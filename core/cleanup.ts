// egon cleanup (FR 0011): what finished FRs left behind. The core removes an FR's worktree and
// branch in finish and block; older versions, crashes and Finder (a .DS_Store written while git
// deleted the folder) left some behind. The plan lists everything under .egon/worktrees/, every
// clone of the agent's (ADR-010 §2.4) and every local fr/ branch, each to remove or to keep with
// the reason; only what holds no work and
// belongs to a finished FR is removed. A Failed FR keeps its worktree for a person (ADR-005),
// and a blocked FR its work in fr/<id>-blocked-<n> (block.ts). That kept work goes only when a
// person asks for it (--kept) and FR <id> lies in done/ on the base as origin has it, never
// otherwise (Boris, 2026-12-03: never; 2026-12-22: on request, once the FR is done).
import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { agentOf } from './agent.ts';
import type { Ctx } from './context.ts';
import { EgonError, errorText, Failure } from './errors.ts';
import { runSteps, Stays, type Thing } from './form.ts';
import { fetchOrigin, loadBaseProfile, type Repo } from './repo.ts';
import { frStates } from './run.ts';
import type { Status } from './state.ts';
import { doneAt } from './steps/release.ts';
import { removeWork, workState } from './work.ts';
import { isWorktree, removeWorktree, strayFiles, workInProgress } from './worktree.ts';

export interface CleanupItem {
  /** folder: below .egon/worktrees/; clone: the agent's (ADR-010 §2.4). */
  readonly kind: 'folder' | 'clone' | 'branch';
  /** The folder's path or the branch's name. */
  readonly target: string;
  readonly remove: boolean;
  readonly reason: string;
}

/** verify on the base: the agent's clone now, the core's worktree before (base-verify.ts). */
const BASE = 'base';
const FINISHED: readonly Status[] = ['complete', 'blocked'];
const BRANCH = /^fr\/([0-9]{4})(-blocked-[1-9][0-9]*)?$/;

/** A path as the file system names it, so git's spelling and the core's compare equal. */
function norm(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The worktrees git lists: folder and checked-out branch. */
async function worktrees(ctx: Ctx, repo: Repo): Promise<{ path: string; branch?: string }[]> {
  const out = await ctx.git.out(['worktree', 'list', '--porcelain', '-z'], { cwd: repo.main });
  const list: { path: string; branch?: string }[] = [];
  for (const field of out.split('\0')) {
    if (field.startsWith('worktree ')) list.push({ path: norm(field.slice('worktree '.length)) });
    else if (field.startsWith('branch refs/heads/') && list.length > 0) {
      const last = list[list.length - 1];
      if (last) last.branch = field.slice('branch refs/heads/'.length);
    }
  }
  return list;
}

/** The branch names origin has, or undefined when origin cannot be read. */
async function originBranches(ctx: Ctx, repo: Repo): Promise<Set<string> | undefined> {
  const r = await ctx.git.run(['ls-remote', '--heads', 'origin'], { cwd: repo.main });
  if (r.code !== 0) return undefined;
  return new Set(
    r.stdout
      .split('\n')
      .map((line) => line.split('\t')[1] ?? '')
      .filter((ref) => ref.startsWith('refs/heads/'))
      .map((ref) => ref.slice('refs/heads/'.length)),
  );
}

/** Which of these FRs lie in done/ on the base, as origin has it now; undefined when it cannot be read. */
async function doneOnBase(ctx: Ctx, repo: Repo, ids: readonly string[]): Promise<Set<string> | undefined> {
  try {
    await fetchOrigin(ctx, repo);
    const { profile, ref } = await loadBaseProfile(ctx, repo);
    const done = new Set<string>();
    for (const id of new Set(ids)) if (await doneAt(ctx, repo, ref, profile.paths.features, id)) done.add(id);
    return done;
  } catch (error) {
    if (!(error instanceof EgonError)) throw error;
    return undefined;
  }
}

/**
 * What `egon cleanup` would remove and what it keeps, with the reasons. `ask` is the command's:
 * the base is then asked whether the FRs of the kept branches are done, and with `ask.kept` their
 * kept work is to remove. Without it (doctor, which only counts what to remove) nothing is
 * fetched and every kept branch stays.
 */
export async function cleanupPlan(ctx: Ctx, repo: Repo, ask?: { readonly kept: boolean }): Promise<CleanupItem[]> {
  const status = new Map(frStates(repo).map((s) => [s.id, s.status]));
  const listed = await worktrees(ctx, repo);
  const items: CleanupItem[] = [];
  const shown = (path: string) => relative(norm(repo.main), path);
  const leaving = new Set<string>();

  const names = existsSync(repo.worktreesDir) ? readdirSync(repo.worktreesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
  for (const name of names) {
    const path = join(repo.worktreesDir, name);
    const folder = (remove: boolean, reason: string) => items.push({ kind: 'folder', target: path, remove, reason });
    if (!(await isWorktree(ctx, repo, path))) {
      const stray = strayFiles(path);
      if (stray.length > 0) folder(false, `git does not list it, but it holds files: ${stray.slice(0, 10).join(', ')}`);
      else {
        folder(true, "git does not list it; only macOS's own files");
        leaving.add(norm(path));
      }
      continue;
    }
    if (name === BASE) {
      // The agent's clone of the base took its place.
      const work = await workInProgress(ctx, path);
      if (work.length > 0) folder(false, `the old worktree for verify on the base, with uncommitted changes: ${work.slice(0, 10).map((c) => c.slice(3)).join(', ')}`);
      else folder(true, 'the old worktree for verify on the base; the agent verifies the base in a clone now');
      continue;
    }
    const s = /^[0-9]{4}$/.test(name) ? status.get(name) : undefined;
    if (s === undefined) {
      folder(false, /^[0-9]{4}$/.test(name) ? 'no run state' : 'not the worktree of an FR');
      continue;
    }
    if (!FINISHED.includes(s)) {
      folder(false, `FR ${name} is ${s}`);
      continue;
    }
    const work = await workInProgress(ctx, path);
    if (work.length > 0) {
      folder(false, `uncommitted changes: ${work.slice(0, 10).map((c) => c.slice(3)).join(', ')}`);
      continue;
    }
    folder(true, `FR ${name} is ${s}`);
    leaving.add(norm(path));
  }

  const agent = agentOf(ctx, repo);
  const clones = existsSync(agent.workDir) ? readdirSync(agent.workDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
  for (const name of clones) {
    const path = join(agent.workDir, name);
    const clone = (remove: boolean, reason: string) => items.push({ kind: 'clone', target: path, remove, reason });
    if (name === BASE) {
      clone(false, "the agent's clone for verify on the base");
      continue;
    }
    const s = /^[0-9]{4}$/.test(name) ? status.get(name) : undefined;
    if (s === undefined) clone(false, /^[0-9]{4}$/.test(name) ? 'no run state' : 'not the clone of an FR');
    else if (!FINISHED.includes(s)) clone(false, `FR ${name} is ${s}`);
    else if (!existsSync(join(path, '.git'))) clone(false, 'no clone in it; a person needs to look at it');
    else {
      const changes = (await workState(ctx, { agent, work: path })).changes;
      if (changes.length > 0) clone(false, `uncommitted changes: ${changes.slice(0, 10).map((c) => c.slice(3)).join(', ')}`);
      else clone(true, `FR ${name} is ${s}`);
    }
  }

  const local = (await ctx.git.out(['for-each-ref', '--format=%(refname:short)', 'refs/heads/fr/'], { cwd: repo.main })).split('\n').filter((b) => BRANCH.test(b)).sort();
  const origin = local.length > 0 ? await originBranches(ctx, repo) : new Set<string>();
  const keptIds = local.flatMap((name) => (BRANCH.exec(name)?.[2] ? [BRANCH.exec(name)?.[1] ?? ''] : []));
  const done = ask && keptIds.length > 0 ? await doneOnBase(ctx, repo, keptIds) : new Set<string>();
  for (const name of local) {
    const branch = (remove: boolean, reason: string) => items.push({ kind: 'branch', target: name, remove, reason });
    const id = BRANCH.exec(name)?.[1] ?? '';
    const holder = listed.find((w) => w.branch === name && !leaving.has(w.path));
    const s = status.get(id);
    if (holder) branch(false, `checked out in ${shown(holder.path)}`);
    // block() renames fr/<id> to keep the build's commits, which may exist nowhere else. Only the
    // base says whether the FR is done: neither run state nor a branch on origin plays a part.
    else if (BRANCH.exec(name)?.[2]) {
      const attempt = `the work of a blocked attempt; FR ${id} is done`;
      if (done === undefined) branch(false, 'origin cannot be read');
      else if (!done.has(id)) branch(false, 'the work of a blocked FR, kept for a person');
      else if (ask?.kept) branch(true, attempt);
      else branch(false, `${attempt}: egon cleanup --kept removes it`);
    }
    else if (origin === undefined) branch(false, 'origin cannot be read');
    else if (origin.has(name)) branch(false, 'origin still has it');
    else if (s === undefined) branch(false, 'no run state');
    else if (s !== 'complete') branch(false, `FR ${id} is ${s}`);
    else branch(true, `FR ${id} is complete; origin no longer has it`);
  }
  return items;
}

/** An item as the person reads it: a folder inside the checkout by its path there. */
export function cleanupThing(repo: Repo, item: CleanupItem): Thing {
  const inside = relative(norm(repo.main), norm(item.target));
  return { title: item.kind === 'branch' ? `branch ${item.target}` : inside.startsWith('..') ? item.target : inside, about: item.reason };
}

const firstChanges = (changes: readonly string[]) => `uncommitted changes: ${changes.slice(0, 10).map((c) => c.slice(3)).join(', ')}`;

/** Removes one item, looked at again right before; returns why it stays, or undefined when it is gone. */
async function removeItem(ctx: Ctx, repo: Repo, item: CleanupItem): Promise<string | undefined> {
  if (item.kind === 'branch') {
    const r = await ctx.git.run(['branch', '-D', item.target], { cwd: repo.main });
    return r.code === 0 ? undefined : r.stderr.trim() || `git branch -D failed (${r.code})`;
  }
  try {
    if (item.kind === 'clone') {
      const changes = await removeWork(ctx, agentOf(ctx, repo), item.target);
      return changes.length > 0 ? firstChanges(changes) : undefined;
    }
    if (await isWorktree(ctx, repo, item.target)) {
      const dirty = await removeWorktree(ctx, repo, item.target);
      return dirty.length > 0 ? firstChanges(dirty) : undefined;
    }
    const stray = strayFiles(item.target);
    if (stray.length > 0) return `it holds files now: ${stray.slice(0, 10).join(', ')}`;
    rmSync(item.target, { recursive: true, force: true });
    return undefined;
  } catch (error) {
    // One folder that cannot go (Finder, a file written meanwhile) must not stop the rest.
    if (!(error instanceof Failure)) throw error;
    return errorText(error);
  }
}

/**
 * Removes what the plan says to remove, in its order, and shows each item as a step: folders
 * first (a branch a removed worktree had checked out is free afterwards), then clones, then
 * branches; then `git worktree prune`. Returns the items it could not remove after all, with why.
 */
export async function applyCleanup(ctx: Ctx, repo: Repo, items: readonly CleanupItem[]): Promise<CleanupItem[]> {
  const kept: CleanupItem[] = [];
  const steps = items.filter((i) => i.remove).map((item) => ({
    ...cleanupThing(repo, item),
    state: 'make' as const,
    apply: async () => {
      const why = await removeItem(ctx, repo, item);
      if (why === undefined) return;
      kept.push({ ...item, remove: false, reason: why });
      throw new Stays(why);
    },
  }));
  await runSteps(ctx, steps);
  await ctx.git.out(['worktree', 'prune'], { cwd: repo.main });
  return kept;
}
