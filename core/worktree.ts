// Removing an FR's worktree (ADR-005 §2.4): never with uncommitted changes, and robust against
// what macOS writes into a folder on its own. Finder writes `.DS_Store` into a folder that is
// open, also while git deletes it; `git worktree remove` then unregisters the worktree, deletes
// its files and fails on the folder with "Directory not empty" (egon.works, 2026-12-02).
import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import { uncommitted } from './checks/range.ts';
import type { Ctx } from './context.ts';
import { Failure } from './errors.ts';
import type { Repo } from './repo.ts';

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
      throw new Failure(`${path} is no worktree of git, but holds files; not removed: ${stray.slice(0, 10).join(', ')}`);
    }
    rmSync(path, { recursive: true, force: true });
  }
  await ctx.git.out(['worktree', 'prune'], { cwd: repo.main });
  return [];
}
