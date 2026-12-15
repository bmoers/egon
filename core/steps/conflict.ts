// A conflict when the core merges the base into fr/<id> (ADR-006 §2.1; Boris, 01.12.2026): a
// fix round, not Failed. The core tries the merge in its worktree with the base commit as it is
// at that moment; on a conflict it aborts it there and opens it again in the session's clone
// (work.ts), where the build session resolves it and commits the merge. When the session ends
// and the core took the clone's branch, it holds the merge commit to strict rules:
// - a commit with exactly the parents (old FR head, base commit) is in the history of HEAD;
// - its tree differs from `git merge-tree --write-tree <old head> <base>` only in the files
//   that had conflicts, so a merge commit cannot change anything else on the side;
// - no merge is still open, no path unmerged, no conflict marker left in those files.
// Otherwise the round is lost: the core drops the open merge and the round's commits, and the
// next gate merges again. Commits after the merge commit (a semantic conflict, verify red) are
// a normal fix round: within touches, under the scope check.
import { head, uncommitted } from '../checks/range.ts';
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import type { PendingConflict, ResolvedConflict } from '../state.ts';

/** The message of the core's merge of the base into fr/<id>. */
export function catchUpMessage(base: string, id: string): string {
  return `chore: merge ${base} into fr/${id}`;
}

/** `directoryRenames: false`: merged without git's detection of renamed folders (see below). */
export type MergeStart =
  | { readonly kind: 'merged'; readonly directoryRenames: boolean }
  | { readonly kind: 'conflict'; readonly base: string; readonly head: string; readonly files: readonly string[]; readonly directoryRenames: boolean }
  /** A folder taken as renamed in the FR folder and in the code at once; nothing was merged. */
  | { readonly kind: 'renamed'; readonly frFolder: readonly string[]; readonly code: readonly string[] };

/**
 * git takes a folder emptied on one side as renamed to where its files went, and by default
 * reports a conflict for a file the other side added there (merge.directoryRenames). In the
 * code that is a real question for the session. In the FR folder it is a false one: when
 * finalize moves the last FR out of `ready/`, a new FR the base added to `ready/` would belong
 * in `done/` (live, egon.works FR 0002, 2026-12-02). So the core merges with git's default, and
 * without the detection only when the FR folder conflicts with it and not without it. The merge
 * and the expected tree of `resolutionProblem` must see the same rules.
 */
const NO_DIRECTORY_RENAMES = ['-c', 'merge.directoryRenames=false'] as const;
const renameRules = (directoryRenames: boolean): readonly string[] => (directoryRenames ? [] : NO_DIRECTORY_RENAMES);

/** The paths a merge of `base` into HEAD would leave in conflict; the worktree stays as it is. */
async function dryRun(ctx: Ctx, worktree: string, base: string, directoryRenames: boolean): Promise<string[]> {
  const r = await ctx.git.run([...renameRules(directoryRenames), 'merge-tree', '--write-tree', '--name-only', '-z', 'HEAD', base], { cwd: worktree });
  if (r.code !== 0 && r.code !== 1) throw new Failure(`git merge-tree failed: ${r.stderr.trim()}`);
  // <tree>NUL, then one path per NUL, then an empty field before git's messages.
  const fields = r.stdout.split('\0');
  const end = fields.indexOf('', 1);
  return fields.slice(1, end === -1 ? fields.length : end);
}

/**
 * Whether to merge with git's detection of renamed folders: yes, unless the FR folder conflicts
 * only because of it. `renamed` when that detection finds conflicts in the code as well, which
 * a merge without it would drop.
 */
async function renameDetection(ctx: Ctx, worktree: string, base: string, features: string): Promise<boolean | { frFolder: string[]; code: string[] }> {
  const inFrFolder = (f: string) => f.startsWith(`${features}/`);
  const withIt = await dryRun(ctx, worktree, base, true);
  if (!withIt.some(inFrFolder)) return true;
  const without = await dryRun(ctx, worktree, base, false);
  if (without.some(inFrFolder)) return true; // a real conflict in the FR folder
  const code = withIt.filter((f) => !inFrFolder(f) && !without.includes(f));
  return code.length > 0 ? { frFolder: withIt.filter(inFrFolder), code } : false;
}

/** Lines that open, split or close a conflict; `=======` is left out, Markdown uses it. */
const MARKER = /^(<{7}|\|{7}|>{7})( |$)/m;

async function lines(ctx: Ctx, worktree: string, args: readonly string[]): Promise<string[]> {
  return (await ctx.git.out(args, { cwd: worktree })).split('\0').filter((s) => s !== '');
}

/** Merges `base` into the worktree's branch; on a conflict the merge stays open. */
export async function startMerge(ctx: Ctx, worktree: string, base: string, message: string, features: string): Promise<MergeStart> {
  const detection = await renameDetection(ctx, worktree, base, features);
  if (typeof detection === 'object') return { kind: 'renamed', ...detection };
  const directoryRenames = detection;
  const before = await head(ctx, worktree);
  const r = await ctx.git.run([...renameRules(directoryRenames), 'merge', '--no-ff', '--no-edit', '-m', message, base], { cwd: worktree });
  if (r.code === 0) return { kind: 'merged', directoryRenames };
  const files = await lines(ctx, worktree, ['diff', '--name-only', '-z', '--diff-filter=U']);
  if (files.length === 0) {
    await ctx.git.run(['merge', '--abort'], { cwd: worktree });
    throw new Failure(`merging ${base.slice(0, 7)} failed without a conflict: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  }
  return { kind: 'conflict', base, head: before, files, directoryRenames };
}

/** Why the session's resolution does not hold, or undefined when it does. */
export async function resolutionProblem(ctx: Ctx, worktree: string, c: PendingConflict): Promise<string | undefined> {
  const cwd = worktree;
  if ((await ctx.git.run(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd })).code === 0) return 'the merge is still open (no merge commit)';
  const unmerged = await lines(ctx, cwd, ['diff', '--name-only', '-z', '--diff-filter=U']);
  if (unmerged.length > 0) return `unmerged paths: ${unmerged.join(', ')}`;
  if (!(await ctx.git.ok(['merge-base', '--is-ancestor', c.head, 'HEAD'], { cwd }))) return `HEAD does not contain the FR head ${c.head.slice(0, 7)}`;
  const parents = (await ctx.git.out(['rev-list', '--parents', `${c.head}..HEAD`], { cwd })).split('\n').filter((l) => l !== '');
  const merge = parents.map((l) => l.split(' ')).find((p) => p.length === 3 && p[1] === c.head && p[2] === c.base)?.[0];
  if (!merge) return `no commit with exactly the parents ${c.head.slice(0, 7)} and ${c.base.slice(0, 7)} in the history of HEAD`;

  // What git would merge on its own; the merge commit may differ only where it could not.
  const tree = await ctx.git.run([...renameRules(c.directoryRenames !== false), 'merge-tree', '--write-tree', c.head, c.base], { cwd });
  if (tree.code !== 0 && tree.code !== 1) throw new Failure(`git merge-tree failed: ${tree.stderr.trim()}`);
  const expected = tree.stdout.split('\n')[0]?.trim() ?? '';
  const changed = await lines(ctx, cwd, ['diff', '--name-only', '-z', '--no-renames', expected, `${merge}^{tree}`]);
  const extra = changed.filter((f) => !c.files.includes(f));
  if (extra.length > 0) return `the merge commit ${merge.slice(0, 7)} changes files without a conflict: ${extra.join(', ')}`;

  for (const file of c.files) {
    const shown = await ctx.git.run(['show', `HEAD:${file}`], { cwd });
    if (shown.code !== 0) continue; // resolved by deleting it
    if (MARKER.test(shown.stdout)) return `${file} still has conflict markers`;
  }
  return undefined;
}

/** The merge commit and the base commits that changed the conflicting files, for the review. */
export async function resolved(ctx: Ctx, worktree: string, c: PendingConflict): Promise<ResolvedConflict> {
  const cwd = worktree;
  const parents = (await ctx.git.out(['rev-list', '--parents', `${c.head}..HEAD`], { cwd })).split('\n');
  const merge = parents.map((l) => l.split(' ')).find((p) => p[1] === c.head && p[2] === c.base)?.[0] ?? '';
  const from = await ctx.git.out(['merge-base', c.head, c.base], { cwd });
  const log = await ctx.git.out(['log', '--format=%H%x00%s', `${from}..${c.base}`, '--', ...c.files], { cwd });
  const commits = log
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => {
      const [sha = '', subject = ''] = l.split('\0');
      return { sha, subject };
    });
  return { base: c.base, merge, files: c.files, commits };
}

/**
 * A lost round: drops the open merge and the round's own commits, back to the FR head before
 * the merge. They are the session's, unpushed, taken into the core's own worktree; the head
 * they go back to is the one the core checked and pushed. The clone goes back too (work.ts). The dropped head keeps a local ref
 * (`refs/egon/dropped/<id>/<sha>`, never pushed), so a person can `git show` what the session
 * tried; returns it, or undefined when the round made no commit.
 */
export async function dropRound(ctx: Ctx, worktree: string, id: string, c: PendingConflict): Promise<string | undefined> {
  const cwd = worktree;
  if ((await ctx.git.run(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd })).code === 0) {
    await ctx.git.run(['merge', '--abort'], { cwd });
  }
  const now = await head(ctx, cwd);
  if (now === c.head) return undefined;
  if (!(await ctx.git.ok(['merge-base', '--is-ancestor', c.head, now], { cwd }))) {
    throw new Failure(`the worktree is no longer at the FR head ${c.head.slice(0, 7)}; a person needs to look at it`);
  }
  await ctx.git.out(['update-ref', `refs/egon/dropped/${id}/${now}`, now], { cwd });
  await ctx.git.out(['reset', '--quiet', '--hard', c.head], { cwd });
  const left = await uncommitted(ctx, cwd);
  if (left.length > 0) throw new Failure(`files the lost conflict round left behind: ${left.slice(0, 10).join(', ')}; a person needs to look at them`);
  return now;
}
