// Raw material against weakening (ADR-004 §2.5). Knows no test framework. Two things for the
// review session: the diff of every file from tests_commit between tests_commit and the end of
// the branch, as far as lines were removed or changed; and every added line in the whole diff
// that contains a pattern from `weakening_patterns` (plain substrings, case-sensitive).
import type { Ctx } from '../context.ts';

export interface PatternHit {
  readonly path: string;
  /** Line number in the new version of the file. */
  readonly line: number;
  readonly text: string;
  readonly pattern: string;
}

export interface WeakeningReport {
  readonly testsCommit: string;
  readonly testFiles: readonly string[];
  /** Unified diff, only the hunks that remove or change lines. Empty when nothing was weakened. */
  readonly testDiff: string;
  readonly hits: readonly PatternHit[];
}

/** git quotes unusual paths in diff headers ("a/x\ty"); undo that. */
function unquote(path: string): string {
  if (!path.startsWith('"')) return path;
  try {
    return JSON.parse(path) as string;
  } catch {
    return path.slice(1, -1);
  }
}

/** Keeps, per file, the header and those hunks that contain a removed line. */
export function hunksWithRemovals(diff: string): string {
  const files = diff.split(/^(?=diff --git )/m).filter((f) => f.startsWith('diff --git '));
  const kept: string[] = [];
  for (const file of files) {
    const [header = '', ...hunks] = file.split(/^(?=@@ )/m);
    const removing = hunks.filter((hunk) => hunk.split('\n').some((l) => l.startsWith('-')));
    if (removing.length > 0) kept.push(header + removing.join(''));
  }
  return kept.join('');
}

/** Added lines of a -U0 diff that contain one of the patterns. */
export function patternHits(diff: string, patterns: readonly string[]): PatternHit[] {
  const hits: PatternHit[] = [];
  if (patterns.length === 0) return hits;
  let path = '';
  let line = 0;
  for (const text of diff.split('\n')) {
    if (text.startsWith('+++ ')) {
      const target = text.slice(4);
      path = target === '/dev/null' ? '' : unquote(target).replace(/^b\//, '');
      continue;
    }
    const hunk = /^@@ -[0-9,]+ \+([0-9]+)(?:,[0-9]+)? @@/.exec(text);
    if (hunk) {
      line = Number(hunk[1]);
      continue;
    }
    if (text.startsWith('+') && path !== '') {
      const added = text.slice(1);
      for (const pattern of patterns) {
        if (added.includes(pattern)) hits.push({ path, line, text: added.trim(), pattern });
      }
      line += 1;
    }
  }
  return hits;
}

export async function weakening(
  ctx: Ctx,
  worktree: string,
  mergeBaseSha: string,
  testsCommit: string,
  patterns: readonly string[],
): Promise<WeakeningReport> {
  const git = (args: string[]) => ctx.git.out(['-c', 'core.quotePath=false', ...args], { cwd: worktree });
  const testFiles = (
    await git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', '--no-renames', testsCommit])
  )
    .split('\0')
    .filter((p) => p !== '');
  const testDiff =
    testFiles.length === 0
      ? ''
      : hunksWithRemovals(await git(['diff', '--no-color', '--no-renames', '-U3', testsCommit, 'HEAD', '--', ...testFiles]));
  const all = await git(['diff', '--no-color', '--no-renames', '-U0', mergeBaseSha, 'HEAD']);
  return { testsCommit, testFiles, testDiff, hits: patternHits(all, patterns) };
}
