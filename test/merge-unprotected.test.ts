// FR 0019: egon merges on a base without protection when the profile says auto-unprotected
// (ADR-006 §2.1): the profile, the agent configuration, CODEOWNERS and the merge decision.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { UsageError } from '../core/errors.ts';
import { ownersOf, parseCodeowners, readCodeowners, waitsForPerson } from '../core/codeowners.ts';
import { readFr } from '../core/fr.ts';
import { hasOddCharacter } from '../core/touches.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { readFrState } from '../core/state.ts';
import { prPaths, selfMergeRefusal } from '../core/steps/merge.ts';
import { testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { makeWorld, REVIEW_CLEAN, VERIFY } from './helpers/run-world.ts';

const UNPROTECTED = 'merge: auto-unprotected\nrequired_checks: [ci]';
const CODEOWNERS_MODE = 'merge: auto-unprotected-codeowners\nrequired_checks: [ci]';

const fails = (frontmatter: string, pattern: RegExp) =>
  assert.throws(
    () => parseProfile(profileText(frontmatter)),
    (error: unknown) => error instanceof UsageError && pattern.test(error.message),
  );

// R1.1
test('profile: auto-unprotected with a check', () => {
  const p = parseProfile(profileText(UNPROTECTED));
  assert.equal(p.merge, 'auto-unprotected');
  assert.deepEqual(p.requiredChecks, ['ci']);
  assert.equal(parseProfile(profileText(CODEOWNERS_MODE)).merge, 'auto-unprotected-codeowners');
});

// R1.2, R1.3, R1.4
test('profile: no check with the unprotected values, a check with auto or manual, a wrong value', () => {
  fails('merge: auto-unprotected-codeowners', /required_checks must list at least one check by name/);
  fails('merge: auto-unprotected\nrequired_checks: []', /required_checks must list at least one check/);
  fails('merge: auto\nrequired_checks: [ci]', /required_checks does nothing with merge: auto/);
  fails('merge: manual\nrequired_checks: [ci]', /required_checks does nothing with merge: manual/);
  fails('merge: unprotected', /merge must be one of auto, manual, auto-unprotected, auto-unprotected-codeowners/);
  fails(`${UNPROTECTED.replace('[ci]', '[ci, ci]')}`, /'ci' is named twice/);
  fails(`${UNPROTECTED.replace('[ci]', '[""]')}`, /an empty name/);
});

// R7.1
test('the template parses: merge auto, no required checks', async () => {
  const { readFileSync } = await import('node:fs');
  const p = parseProfile(readFileSync(new URL('../templates/egon.md', import.meta.url), 'utf8'));
  assert.equal(p.merge, 'auto');
  assert.deepEqual(p.requiredChecks, []);
});

// R4.1
test('agent configuration that waits for a person: in any folder, workflows at the root', () => {
  const yes = ['.claude/settings.json', 'pkg/.claude/x.md', 'CLAUDE.md', 'docs/AGENTS.md', '.mcp.json', '.github/workflows/ci.yml', '.github/actions/test/action.yml'];
  const no = ['.github/CODEOWNERS', 'src/claude.ts', 'my.claude/x', 'docs/.github/workflows/x.yml', 'docs/.github/actions/x.yml'];
  assert.deepEqual(yes.filter((p) => !waitsForPerson(p)), []);
  assert.deepEqual(no.filter(waitsForPerson), []);
});

/** GitHub's example of "About code owners" (read 2026-12-12), its comments shortened. */
const GITHUB_EXAMPLE = `# This is a comment.
*       @global-owner1 @global-owner2
*.js    @js-owner #This is an inline comment.
*.go docs@example.com
*.txt @octo-org/octocats
/build/logs/ @doctocat
docs/* docs@example.com
apps/ @octocat
/docs/ @doctocat
/scripts/ @doctocat @octocat
**/logs @octocat
/apps/ @octocat
/apps/github
/apps/ @octocat
/apps/github @doctocat
`;

// R5.1
test('CODEOWNERS: GitHub example, the last matching line decides', () => {
  const rules = parseCodeowners(GITHUB_EXAMPLE);
  const cases: [string, string[]][] = [
    ['a.js', ['@js-owner']],
    ['x/y.js', ['@js-owner']],
    ['main.go', ['docs@example.com']],
    ['notes.txt', ['@octo-org/octocats']],
    ['README.md', ['@global-owner1', '@global-owner2']],
    // /build/logs/ names @doctocat, and **/logs, a later line, matches it too.
    ['build/logs/z', ['@octocat']],
    // docs/* and then /docs/, the later line.
    ['docs/getting-started.md', ['@doctocat']],
    ['docs/build-app/troubleshooting.md', ['@doctocat']],
    ['p/apps/q', ['@octocat']],
    ['deeply/nested/logs/f', ['@octocat']],
    ['scripts/x.sh', ['@doctocat', '@octocat']],
    ['apps/github/f', ['@doctocat']],
    ['apps/other/f', ['@octocat']],
  ];
  for (const [path, owners] of cases) assert.deepEqual(ownersOf(rules, path), owners, path);
});

test('CODEOWNERS: a folder named with a line terminator hides nothing from ** and an unanchored pattern', () => {
  // Found by the security review of FR 0019: without the dotAll flag, `.` stopped at them.
  const rules = parseCodeowners('/db/migration/** @dba\n*.sql @sql\n');
  for (const odd of ['\n', '\r', '\u2028', '\u2029']) {
    assert.deepEqual(ownersOf(rules, `db/migration/v2${odd}/V2__x.ts`), ['@dba'], JSON.stringify(odd));
    assert.deepEqual(ownersOf(rules, `elsewhere/a${odd}b/x.sql`), ['@sql'], JSON.stringify(odd));
  }
});

test('odd characters in a path: control characters and line separators, not other unicode', () => {
  assert.deepEqual(['a\nb', 'a\rb', 'a\tb', 'a\u0000b', 'a\u007fb', 'a\u0085b', 'a\u2028b', 'a\u2029b'].filter((p) => !hasOddCharacter(p)), []);
  assert.deepEqual(['a b', 'ä/ö.md', 'emoji/🙂.txt', 'docs/über.md'].filter(hasOddCharacter), []);
});

test('CODEOWNERS: a space escaped as in gitignore belongs to the pattern', () => {
  const rules = parseCodeowners('/contracts/api\\ v1.ts @owner\n');
  assert.deepEqual(rules.map((r) => [r.pattern, r.owners]), [['/contracts/api v1.ts', ['@owner']]]);
  assert.deepEqual(ownersOf(rules, 'contracts/api v1.ts'), ['@owner']);
});

test('CODEOWNERS: what GitHub skips, docs/* only one level, case sensitive, comments', () => {
  const rules = parseCodeowners('docs/* @a\n!keep @b\n[ab]c @c\n\\#hash @d\n  # only a comment\n\nSrc/ @e\n');
  assert.deepEqual(rules.map((r) => r.pattern), ['docs/*', 'Src/']);
  assert.deepEqual(ownersOf(rules, 'docs/x.md'), ['@a']);
  // docs/* matches docs/getting-started.md, not further nested files (GitHub's example says so).
  assert.deepEqual(ownersOf(rules, 'docs/build-app/troubleshooting.md'), []);
  assert.deepEqual(ownersOf(rules, 'src/x'), []);
  assert.deepEqual(ownersOf(rules, 'Src/x'), ['@e']);
});

// R5.2
test('CODEOWNERS: a later line without owners leaves its paths without one', () => {
  const rules = parseCodeowners('* @a\n/docs/\n');
  assert.deepEqual(ownersOf(rules, 'src/x'), ['@a']);
  assert.deepEqual(ownersOf(rules, 'docs/x'), []);
});

/**
 * A repository whose base has `base` and a branch head that changes `head` (a path to its
 * content, or to null to delete it; `rename` moves a file), with the fake GitHub's base
 * unprotected unless the test says otherwise.
 */
async function world(t: TestContext, options: { base?: Record<string, string>; head?: Record<string, string>; rename?: [string, string]; profile?: string }) {
  const repo = await makeRepo(t);
  const profileSource = profileText(options.profile ?? UNPROTECTED);
  repo.write({ '.claude/egon.md': profileSource, 'docs/features/ready/0001-a-small-feature.md': frText(), 'src/a.ts': 'a\n', ...(options.base ?? {}) });
  await repo.commit('docs: base');
  await repo.push();
  await repo.git.out(['checkout', '--quiet', '-b', 'fr/0001'], { cwd: repo.work });
  if (options.rename) await repo.git.out(['mv', ...options.rename], { cwd: repo.work });
  for (const [path, content] of Object.entries(options.head ?? {})) {
    mkdirSync(dirname(join(repo.work, path)), { recursive: true });
    writeFileSync(join(repo.work, path), content);
  }
  const head = await repo.commit('feat: the change');
  const fake = new FakeGitHub(repo.origin, repo.env);
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const fr = readFr('docs/features/ready/0001-a-small-feature.md', Buffer.from(frText()), 'docs/features').fr;
  assert.ok(fr);
  const refusal = (profile = options.profile ?? UNPROTECTED) => selfMergeRefusal(ctx, r, gh, { profile: parseProfile(profileText(profile)), kind: 'code', fr, head });
  return { repo, fake, ctx, r, gh, head, refusal };
}

const OWNED = { '.github/CODEOWNERS': '/contracts/ @owner\n', 'contracts/api.ts': 'v1\n' };

// R3.1, R3.2, R3.3
test('merge decision without protection: nothing special merges; a path of CODEOWNERS waits with auto-unprotected only', async (t) => {
  const plain = await world(t, { base: OWNED, head: { 'src/a.ts': 'b\n', 'docs/features/ready/0001-a-small-feature.md': `${frText()}\nNotes.\n` } });
  assert.equal(await plain.refusal(), undefined);

  const owned = await world(t, { base: OWNED, head: { 'contracts/api.ts': 'v2\n' } });
  assert.equal(await owned.refusal(), 'contracts/api.ts has a code owner in .github/CODEOWNERS, and main has no protection: with merge: auto-unprotected a person merges (ADR-006 §2.1)');
  // Rules without a required check: protected, still not enough for auto, and said so.
  owned.fake.protection = { protected: true, requiredChecks: [] };
  assert.match((await owned.refusal()) ?? '', /, and main has no protection with a required check: with merge: auto-unprotected a person merges/);
  assert.equal(await owned.refusal(CODEOWNERS_MODE), undefined);
});

// R3.4, R4.2
test('merge decision without protection: the agent configuration waits with both values, a rename out of it too', async (t) => {
  const settings = await world(t, { head: { '.claude/settings.json': '{}\n' } });
  for (const profile of [UNPROTECTED, CODEOWNERS_MODE]) {
    assert.equal(await settings.refusal(profile), '.claude/settings.json is agent configuration, and main has no protection: a person merges (ADR-006 §2.1)');
  }
  const workflow = await world(t, { head: { '.github/workflows/ci.yml': 'on: push\n' } });
  assert.match((await workflow.refusal(CODEOWNERS_MODE)) ?? '', /^\.github\/workflows\/ci\.yml is agent configuration/);

  const renamed = await world(t, { base: { 'CLAUDE.md': 'rules\n' }, rename: ['CLAUDE.md', 'docs/notes.md'] });
  assert.deepEqual((await prPaths(renamed.ctx, renamed.r.main, 'origin/main', renamed.head)).sort(), ['CLAUDE.md', 'docs/notes.md']);
  assert.match((await renamed.refusal(CODEOWNERS_MODE)) ?? '', /^CLAUDE\.md is agent configuration/);
});

// R3.5, R3.6
test('merge decision: a protected base is as auto with both values; auto on an unprotected base is unchanged', async (t) => {
  const w = await world(t, { base: OWNED, head: { 'contracts/api.ts': 'v2\n', '.claude/settings.json': '{}\n' } });
  w.fake.protection = { protected: true, requiredChecks: ['ci'] };
  for (const review of [{ require_code_owner_reviews: true, dismiss_stale_reviews: true }, { require_code_owner_reviews: true, dismiss_stale_reviews: false }]) {
    w.fake.reviewProtection = review;
    const auto = await w.refusal('merge: auto');
    assert.equal(await w.refusal(UNPROTECTED), auto);
    assert.equal(await w.refusal(CODEOWNERS_MODE), auto);
  }
  w.fake.protection = { protected: false, requiredChecks: [] };
  assert.equal(await w.refusal('merge: auto'), 'main is not protected with at least one required check; a person merges (ADR-006 §2.1)');
});

// Found by the security review of FR 0019: rules without a required check that keep approvals.
test('merge decision: rules without a required check that keep approvals after a push refuse with both values', async (t) => {
  const w = await world(t, { base: OWNED, head: { 'contracts/api.ts': 'v2\n' } });
  w.fake.protection = { protected: true, requiredChecks: [] };
  w.fake.reviewProtection = { require_code_owner_reviews: true, dismiss_stale_reviews: false };
  for (const profile of [UNPROTECTED, CODEOWNERS_MODE]) {
    assert.equal(await w.refusal(profile), "main requires a code owner's review but keeps approvals after a push (dismiss_stale_reviews_on_push is off): egon's own pushes would slip changes past an approval; a person merges (ADR-006 §2.2)");
  }
  // Dismissed on push: the unprotected rules decide again.
  w.fake.reviewProtection = { require_code_owner_reviews: true, dismiss_stale_reviews: true };
  assert.equal(await w.refusal(CODEOWNERS_MODE), undefined);
});

// R5.3, R5.4
test('CODEOWNERS from the base: GitHub\'s order of places, the head\'s file counts for nothing', async (t) => {
  const both = await world(t, { base: { '.github/CODEOWNERS': '/a/ @x\n', CODEOWNERS: '/b/ @y\n' } });
  const read = await readCodeowners(both.ctx, both.r.main, 'origin/main');
  assert.equal(read.file, '.github/CODEOWNERS');
  assert.deepEqual(ownersOf(read.rules, 'a/f'), ['@x']);
  assert.deepEqual(ownersOf(read.rules, 'b/f'), []);

  const added = await world(t, { head: { CODEOWNERS: '* @x\n', 'src/a.ts': 'b\n' } });
  assert.deepEqual(await readCodeowners(added.ctx, added.r.main, 'origin/main'), { rules: [] });
  assert.equal(await added.refusal(), undefined);
});

// R2.1, R3.1, R6.2
test('run: on a base without protection, the named check green, egon merges by its own gate and says so', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${UNPROTECTED}\n${VERIFY}`) });
  w.fake.protection = { protected: false, requiredChecks: [] };
  w.fake.defaultChecks = [{ name: 'ci' }];
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.match(w.fake.prs[0]?.body ?? '', /## Merge\n\n`main` has no protection: egon's own gate alone decides the merge, with the checks `ci` \(ADR-006 §2\.1\)\./);
  const merged = w.channel.notices.find((n) => n.event === 'merged');
  assert.match(merged?.line ?? '', /^FR 0001 is merged \([0-9a-f]{7}\) by egon's own gate alone: main has no protection$/);
});

test('run: a private repository on GitHub Free, whose rules query answers 403: egon merges by its own gate', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${UNPROTECTED}\n${VERIFY}`) });
  w.fake.protection = { protected: false, requiredChecks: [] };
  w.fake.rules = 'plan';
  w.fake.defaultChecks = [{ name: 'ci' }];
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

// R2.2
test('run: the named check never comes; Failed after ci_minutes, it is named, nothing merged', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${UNPROTECTED}\n${VERIFY}`) });
  w.fake.protection = { protected: false, requiredChecks: [] };
  w.fake.defaultChecks = [{ name: 'lint' }];
  const out = await w.run();
  assert.equal(out.end, 'failed');
  assert.match(out.message, /ended without a result \(timeout\): ci gave no result within limits\.ci_minutes/);
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
});

// FR 0046 R5.4
test('run: a commit pushed with open findings: a check that never comes makes nothing Failed', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${UNPROTECTED}\n${VERIFY}\nlimits:\n  fix_rounds: 1\n  ci_minutes: 5`) });
  w.fake.protection = { protected: false, requiredChecks: [] };
  w.fake.defaultChecks = [];
  w.script = async (s) => {
    if (s.kind === 'review') return { ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [{ level: 'fix', source: 'code-review', where: 'src/a.ts', text: 'off by one' }] };
    await w.build(s.cwd, { 'src/a.ts': `export const a = ${s.n};\n` });
    return { status: 'done', summary: 'a' };
  };
  const start = w.clock.t;
  let failed: boolean | undefined;
  w.channel.answer = () => {
    if (w.clock.t - start > 30 * 60_000) {
      // Read here: the stop below is an unexpected end of the run, which sends `failed` itself.
      failed = w.channel.events().includes('failed');
      throw new Error('the run was stopped');
    }
    return undefined;
  };
  await assert.rejects(w.run(), /the run was stopped/);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'waiting_input');
  assert.equal(state?.questions.filter((q) => !q.answer && !q.ended).length, 1);
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
  assert.equal(failed, false);
});

test('run: merge auto on a protected base keeps its notice and PR body as they were', async (t) => {
  const w = await makeWorld(t);
  assert.equal((await w.run()).end, 'idle');
  assert.doesNotMatch(w.fake.prs[0]?.body ?? '', /## Merge/);
  assert.match(w.channel.notices.find((n) => n.event === 'merged')?.line ?? '', /^FR 0001 is merged \([0-9a-f]{7}\)$/);
});
