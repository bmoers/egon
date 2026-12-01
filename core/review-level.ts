// The level of /code-review (ADR-004 §2.6, Boris, 01.12.2026): fixed in the profile, or by
// the size of the diff. Counted are added and removed lines between the merge base and HEAD,
// without the features path (the FR's move and notes) and without the lockfiles, both from
// the profile. Within an FR the level never sinks: a fix round that makes the diff smaller
// must not make a finding disappear.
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
