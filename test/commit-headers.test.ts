// The headers a pull request brings to main decide the release (Boris, 2026-12-02): every commit
// and the title, which a squash merge makes the commit on main.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headerProblems } from '../dev/commit-headers.ts';

test('Conventional Commits as egon writes them pass', () => {
  for (const header of [
    'feat(core): areas for the FRs of a monorepo',
    'fix(core): egon update keeps a checkout behind the base clean',
    'docs: changes to egon go through a pull request',
    'ci: tests, type check and plugin validation on every push',
    'feat(core)!: resume refuses while main is red',
    'chore(release): 0.2.0',
    'docs: `egon update` in the README',
    "Merge branch 'main' into ci/commit-headers",
  ]) {
    assert.deepEqual(headerProblems(header), [], header);
  }
});

test('what would mislead the release or break a rule of egon is named', () => {
  const problem = (header: string) => headerProblems(header).join('; ');
  assert.match(problem('Add areas'), /not type\(scope\): subject/);
  assert.match(problem('feature(core): areas'), /not type\(scope\): subject/);
  assert.match(problem('feat(Core): areas'), /not type\(scope\): subject/);
  assert.match(problem('feat: Areas for monorepos'), /the subject starts with a capital letter/);
  assert.match(problem('fix: the duration leaves out pauses.'), /the subject ends with a period/);
  // A long header is no problem (2026-12-12): its length decides nothing for a release.
  assert.equal(problem(`fix(core): ${'x'.repeat(120)}`), '');
  assert.match(problem('fix: skip it [skip ci]'), /a CI skip marker/);
  assert.match(problem('docs: notes [CI SKIP]'), /a CI skip marker/);
});
