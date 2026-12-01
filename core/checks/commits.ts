// Commit messages (ADR-006 §2.1, N4): every header a Conventional Commit, no CI skip marker
// anywhere, and the branch's first commit carries the tests alone, with type `test`
// (ADR-004 §2.4).
import type { Commit } from './range.ts';

const TYPES = 'build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test';
const HEADER = new RegExp(`^(${TYPES})(\\([^()\\s]+\\))?(!)?: \\S`);

/** Markers that make GitHub skip workflow runs (docs: "Skipping workflow runs"). */
const SKIP_MARKER = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks:\s*true\s*$/im;

export function conventionalType(header: string): string | undefined {
  return HEADER.exec(header)?.[1];
}

export function hasSkipMarker(text: string): boolean {
  return SKIP_MARKER.test(text);
}

export function isConventionalHeader(header: string): boolean {
  return HEADER.test(header);
}

export function commitProblems(commits: readonly Commit[], options: { testsFirst: boolean } = { testsFirst: true }): string[] {
  const problems: string[] = [];
  if (commits.length === 0) return ['the branch has no commits'];
  for (const commit of commits) {
    const short = commit.sha.slice(0, 7);
    const header = commit.message.split('\n')[0] ?? '';
    if (!isConventionalHeader(header)) {
      problems.push(`${short}: header '${header}' is not a Conventional Commit (type(scope): subject)`);
    }
    if (hasSkipMarker(commit.message)) problems.push(`${short}: the message contains a CI skip marker`);
  }
  const first = commits[0];
  if (first && options.testsFirst) {
    const header = first.message.split('\n')[0] ?? '';
    if (first.parents.length > 1 || conventionalType(header) !== 'test' || header.includes('!:')) {
      problems.push(
        `${first.sha.slice(0, 7)}: the first commit must hold the tests alone, with type test (ADR-004)`,
      );
    }
  }
  return problems;
}
