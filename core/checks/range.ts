// What a branch contains relative to its base: commits, changed paths, working tree state.
// Paths always come NUL-separated (-z), so no file name can be misread.
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';

export interface Change {
  /** A added, M modified, D deleted, T type changed. Renames are split into D and A. */
  readonly status: string;
  readonly path: string;
}

export interface Commit {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly message: string;
}

export async function head(ctx: Ctx, worktree: string): Promise<string> {
  return ctx.git.out(['rev-parse', 'HEAD'], { cwd: worktree });
}

/** The commit the branch's own changes are measured from. */
export async function mergeBase(ctx: Ctx, worktree: string, baseRef: string): Promise<string> {
  const result = await ctx.git.run(['merge-base', 'HEAD', baseRef], { cwd: worktree });
  if (result.code !== 0) throw new Failure(`no merge base of HEAD and ${baseRef} in ${worktree}`);
  return result.stdout.trim();
}

/** Paths changed between two commits; `to` undefined compares with the working tree. */
export async function changedPaths(ctx: Ctx, worktree: string, from: string, to?: string): Promise<Change[]> {
  const out = await ctx.git.out(
    ['diff', '--name-status', '-z', '--no-renames', from, ...(to ? [to] : []), '--'],
    { cwd: worktree },
  );
  const parts = out.split('\0').filter((p) => p !== '');
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    changes.push({ status: parts[i] ?? '', path: parts[i + 1] ?? '' });
  }
  return changes;
}

/**
 * The branch's own commits, oldest first. First parent only: after the base was merged into
 * the branch, the base's commits are not the branch's.
 */
export async function branchCommits(ctx: Ctx, cwd: string, baseRef: string, headRef = 'HEAD'): Promise<Commit[]> {
  const out = await ctx.git.out(
    ['log', '--first-parent', '--reverse', '--format=%H%x00%P%x00%B%x1e', `${baseRef}..${headRef}`],
    { cwd },
  );
  return out
    .split('\x1e')
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record !== '')
    .map((record) => {
      const [sha = '', parents = '', message = ''] = record.split('\0');
      return { sha, parents: parents.split(' ').filter((p) => p !== ''), message: message.trimEnd() };
    });
}

/** Uncommitted changes and untracked files (not ignored ones), as `git status` names them. */
export async function uncommitted(ctx: Ctx, worktree: string): Promise<string[]> {
  const out = await ctx.git.out(['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: worktree,
  });
  return out.split('\0').filter((entry) => entry !== '');
}

/** Whether `path` exists at `commit`: an FR file the branch moves, or one it adds (ADR-012 §2.2). */
export async function existsAt(ctx: Ctx, cwd: string, commit: string, path: string): Promise<boolean> {
  return ctx.git.ok(['cat-file', '-e', `${commit}:${path}`], { cwd });
}
