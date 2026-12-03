// How the review runs (ADR-004 §2.6, §2.7), decided by the core, never by the session.
//
// The level of /code-review (Boris, 01.12.2026): fixed in the profile, or by the size of the
// diff. Counted are added and removed lines between the merge base and HEAD, without the
// features path (the FR's move and notes) and without the lockfiles, both from the profile.
// Within an FR the level never sinks: a fix round that makes the diff smaller must not make a
// finding disappear.
//
// Full or follow-up, and whether /security-review runs (Boris, 2026-12-03): files decide, not
// lines. A follow-up after a fix round only when the review has seen every file the fix
// changed; /security-review only when the FR changes more than documentation.
import { changedPaths } from './checks/range.ts';
import type { Ctx } from './context.ts';
import { CODE_REVIEW_LEVELS, type CodeReviewLevel, type Profile } from './profile.ts';

export async function changedLines(ctx: Ctx, worktree: string, from: string, profile: Profile): Promise<number> {
  const out = await ctx.git.out(['diff', '--numstat', '--no-renames', '-z', from, 'HEAD'], { cwd: worktree });
  let lines = 0;
  for (const entry of out.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(entry);
    if (!m) continue;
    const path = m[3] ?? '';
    if (path.startsWith(`${profile.paths.features}/`) || profile.lockfiles.includes(path)) continue;
    // Binary files show "-": they count as no lines.
    lines += (m[1] === '-' ? 0 : Number(m[1])) + (m[2] === '-' ? 0 : Number(m[2]));
  }
  return lines;
}

export function reviewLevel(lines: number, profile: Profile, previous: CodeReviewLevel | undefined): CodeReviewLevel {
  const r = profile.review;
  const bySize: CodeReviewLevel = r.codeReview !== 'auto' ? r.codeReview : lines <= r.lowMax ? 'low' : lines <= r.mediumMax ? 'medium' : 'high';
  if (previous === undefined) return bySize;
  return CODE_REVIEW_LEVELS.indexOf(previous) > CODE_REVIEW_LEVELS.indexOf(bySize) ? previous : bySize;
}

export type ReviewMode =
  | { readonly kind: 'full'; readonly reason: string }
  /** `from` is the commit of the last review; `files` what the fix changed outside the features path. */
  | { readonly kind: 'follow-up'; readonly from: string; readonly files: readonly string[] };

/** Paths changed between two commits, without the features path (the FR's move and notes). */
async function ownPaths(ctx: Ctx, worktree: string, profile: Profile, from: string, to: string): Promise<string[]> {
  return (await changedPaths(ctx, worktree, from, to)).map((c) => c.path).filter((p) => !p.startsWith(`${profile.paths.features}/`));
}

/**
 * Full or follow-up (ADR-004 §2.7). A follow-up when the commit of the last review is an
 * ancestor of `head`, no merge commit lies between them, and every file the fix changed was in
 * the diff the last review saw (merge base to its commit). Anything else is a full review.
 */
export async function reviewMode(ctx: Ctx, worktree: string, profile: Profile, base: string, last: string | undefined, head: string): Promise<ReviewMode> {
  if (last === undefined) return { kind: 'full', reason: 'no earlier review of this FR' };
  if (!(await ctx.git.ok(['merge-base', '--is-ancestor', last, head], { cwd: worktree }))) {
    return { kind: 'full', reason: `the last review's commit ${last.slice(0, 7)} is not an ancestor of the head` };
  }
  if ((await ctx.git.out(['rev-list', '--merges', '--count', `${last}..${head}`], { cwd: worktree })).trim() !== '0') {
    return { kind: 'full', reason: 'the base was merged in since the last review' };
  }
  const seen = new Set(await ownPaths(ctx, worktree, profile, base, last));
  const files = await ownPaths(ctx, worktree, profile, last, head);
  const unseen = files.filter((p) => !seen.has(p));
  if (unseen.length > 0) return { kind: 'full', reason: `the fix changed file(s) the last review did not see: ${unseen.map((p) => JSON.stringify(p)).join(', ')}` };
  return { kind: 'follow-up', from: last, files };
}

/** Extensions that count as documentation. Not `.mdx` or `.svg`: both can carry code. */
export const DOC_EXTENSIONS = ['.md', '.txt', '.rst', '.adoc'] as const;

export type SecurityReview = { readonly run: true } | { readonly run: false; readonly reason: string };

/** Whether /security-review runs on a full review (ADR-004 §2.6): skipped for documentation only. */
export async function securityReview(ctx: Ctx, worktree: string, profile: Profile, base: string, head: string): Promise<SecurityReview> {
  const paths = await ownPaths(ctx, worktree, profile, base, head);
  const docs = paths.every((p) => DOC_EXTENSIONS.some((ext) => p.toLowerCase().endsWith(ext)));
  return docs ? { run: false, reason: `every changed path outside ${profile.paths.features}/ is documentation (${DOC_EXTENSIONS.join(', ')})` } : { run: true };
}
