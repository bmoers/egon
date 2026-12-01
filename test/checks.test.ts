// Pure parts of the checks: commits, FR file, scope rules, diff filters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commitProblems, hasSkipMarker } from '../core/checks/commits.ts';
import { frFileProblem, scopeViolations } from '../core/checks/scope.ts';
import { hunksWithRemovals, patternHits } from '../core/checks/weakening.ts';
import { tail } from '../core/exec.ts';
import { readFr, type Fr } from '../core/fr.ts';
import { parseProfile } from '../core/profile.ts';
import { frText, profileText } from './helpers/fr.ts';

const commit = (message: string, parents = ['p']) => ({ sha: `${message.length}abcdef0`, parents, message });

test('commits: Conventional Commits, tests first, no skip markers', () => {
  assert.deepEqual(commitProblems([commit('test: add tests'), commit('feat(model): add x')]), []);
  assert.deepEqual(commitProblems([commit('test(model): add tests'), commit('fix!: break')]), []);
  assert.deepEqual(commitProblems([]), ['the branch has no commits']);

  const [first] = commitProblems([commit('feat: code first'), commit('test: then tests')]);
  assert.match(first ?? '', /first commit must hold the tests alone, with type test/);
  assert.match(commitProblems([commit('test: x'), commit('Update README')])[0] ?? '', /not a Conventional Commit/);
  assert.match(commitProblems([commit('test: x'), commit('feat:no space')])[0] ?? '', /not a Conventional Commit/);
  assert.match(commitProblems([commit('test: x'), commit('feat: y\n\n[skip ci]')])[0] ?? '', /CI skip marker/);
  assert.match(commitProblems([commit('test: x', ['a', 'b'])])[0] ?? '', /first commit must hold the tests/);
});

test('skip markers GitHub knows, in any case, and the skip-checks trailer', () => {
  for (const text of ['[skip ci]', '[CI SKIP]', '[no ci]', '[skip actions]', '[actions skip]', 'x\n\nskip-checks: true']) {
    assert.equal(hasSkipMarker(text), true, text);
  }
  assert.equal(hasSkipMarker('fix: skip the ci step in docs'), false);
});

test('FR file in done/: base bytes plus an appended Implementation notes, nothing else', () => {
  const base = Buffer.from('---\nid: "0001"\n---\n\n## Goal\n\nx\n');
  const notes = '\n## Implementation notes\n\n```yaml\nmetrics: {}\n```\n';
  assert.equal(frFileProblem(base, Buffer.concat([base, Buffer.from(notes)])), undefined);
  assert.equal(frFileProblem(base, base), undefined);
  assert.match(frFileProblem(base, Buffer.from(base.toString().replace('x', 'y'))) ?? '', /differs from ready\//);
  assert.match(frFileProblem(base, Buffer.concat([base, Buffer.from('\n## Notes\n')])) ?? '', /only one blank line and a section/);
  assert.match(frFileProblem(base, Buffer.concat([base, Buffer.from(`${notes}\n## Blocked\n`)])) ?? '', /nothing may follow/);
});

function fixture(frontmatter = ''): { fr: Fr; profile: ReturnType<typeof parseProfile> } {
  const path = 'docs/features/ready/0001-a-small-feature.md';
  const fr = readFr(path, Buffer.from(frText({ frontmatter })), 'docs/features').fr as Fr;
  return { fr, profile: parseProfile(profileText('lockfiles: [pnpm-lock.yaml]')) };
}

test('scope: touches, the FR move, lockfiles only with new dependencies, other FRs, agent config', () => {
  const { fr, profile } = fixture();
  const done = 'docs/features/done/0001-a-small-feature.md';
  const ok = scopeViolations(
    [
      { status: 'A', path: 'src/a.ts' },
      { status: 'M', path: 'README.md' },
      { status: 'D', path: fr.path },
      { status: 'A', path: done },
    ],
    fr,
    profile,
    fr.bytes,
  );
  assert.deepEqual(ok, []);

  const bad = scopeViolations(
    [
      { status: 'M', path: 'src2/x.ts' },
      { status: 'M', path: 'pnpm-lock.yaml' },
      { status: 'M', path: 'docs/features/ready/0002-other.md' },
      { status: 'A', path: 'packages/x/CLAUDE.md' },
      { status: 'M', path: fr.path },
    ],
    fr,
    profile,
    undefined,
  );
  assert.deepEqual(
    bad.map((v) => `${v.path}: ${v.reason}`),
    [
      'src2/x.ts: outside touches',
      'pnpm-lock.yaml: outside touches',
      'docs/features/ready/0002-other.md: another FR file; FRs change only through their own move',
      'packages/x/CLAUDE.md: agent configuration, which only a human changes (stop condition 6)',
      `${fr.path}: the FR file in ready/ is changed; only the core moves it to done/`,
    ],
  );

  const withDeps = fixture('').fr;
  const deps = readFr(withDeps.path, Buffer.from(frText().replace('new_dependencies: {}', 'new_dependencies:\n  npm: [yaml@2.9.1]')), 'docs/features').fr as Fr;
  assert.deepEqual(scopeViolations([{ status: 'M', path: 'pnpm-lock.yaml' }], deps, profile, undefined), []);

  const orphan = scopeViolations([{ status: 'A', path: done }], fr, profile, fr.bytes);
  assert.match(orphan[0]?.reason ?? '', /appears in done\/ without being moved/);
});

test('weakening: keeps only hunks that remove lines; finds patterns in added lines with line numbers', () => {
  const diff = [
    'diff --git a/t/a.test.ts b/t/a.test.ts',
    '--- a/t/a.test.ts',
    '+++ b/t/a.test.ts',
    '@@ -1,2 +1,2 @@',
    '-expect(x).toBe(1)',
    '+expect(x).toBe(2)',
    '@@ -9,0 +10,1 @@',
    '+// only added',
    'diff --git a/t/b.test.ts b/t/b.test.ts',
    '--- a/t/b.test.ts',
    '+++ b/t/b.test.ts',
    '@@ -3,0 +4,1 @@',
    '+more',
    '',
  ].join('\n');
  const kept = hunksWithRemovals(diff);
  assert.match(kept, /expect\(x\)\.toBe\(1\)/);
  assert.doesNotMatch(kept, /only added/);
  assert.doesNotMatch(kept, /b\.test\.ts/);

  const u0 = ['+++ b/src/x.ts', '@@ -0,0 +7,2 @@', '+ok', '+// biome-ignore lint: x', '+++ /dev/null', '@@ -1 +0,0 @@', '-gone'].join('\n');
  assert.deepEqual(patternHits(u0, ['biome-ignore']), [
    { path: 'src/x.ts', line: 8, text: '// biome-ignore lint: x', pattern: 'biome-ignore' },
  ]);
  assert.deepEqual(patternHits(u0, []), []);
});

test('tail keeps the last lines and says how many were cut', () => {
  assert.equal(tail('a\nb\nc\n', 5), 'a\nb\nc');
  assert.equal(tail('a\nb\nc\n', 2), '[… 1 earlier lines in the log]\nb\nc');
});
