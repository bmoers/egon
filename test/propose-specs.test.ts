// egon specs (ADR-011 §2.6): the pull request with the specs a person wrote with /egon:specs,
// checked as the core reads specs and with the index; the specs stay in the checkout until it is
// merged, and egon then puts back the committed version, so that git pull brings the merged one.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { movedDraftState, readMovedDrafts, settleMovedDrafts } from '../core/drafts.ts';
import { Refused, UsageError } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { renderIndex } from '../core/specs.ts';
import { proposeSpecs } from '../core/steps/propose-specs.ts';
import { testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText, REQUIREMENTS_BODY } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

function specText(title: string, purpose: string, requirement = 'It works', started?: string): string {
  return [
    `# ${title}`,
    '',
    ...(started ? [started, ''] : []),
    '## Purpose',
    '',
    purpose,
    '',
    '## Requirements',
    '',
    `### Requirement: ${requirement}`,
    '',
    'The system does it.',
    '',
    '#### Scenario: A case',
    '',
    '- **WHEN** a person asks',
    '- **THEN** the system answers',
    '',
  ].join('\n');
}

const BILLING = 'docs/specs/billing/spec.md';
const USER_AUTH = 'docs/specs/identity/user-auth/spec.md';

async function world(t: TestContext) {
  const repo = await makeRepo(t);
  const billing = specText('Billing', 'Customers pay for what they use.');
  repo.write({
    '.claude/egon.md': profileText(''),
    'docs/specs/.gitkeep': '',
    [BILLING]: billing,
    'docs/specs/README.md': renderIndex(new Map([['billing', billing]])),
    // FR 0002 waits in ready/ and starts the capability slugs (`Spec: slugs, new`).
    'docs/features/ready/0002-a-small-feature.md': frText({ id: '0002', body: REQUIREMENTS_BODY }),
  });
  await repo.commit('docs: profile, a spec and an FR');
  await repo.push();
  const fake = new FakeGitHub(repo.origin, repo.env);
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const profile = parseProfile(profileText(''));
  const local = (path: string, text: string) => {
    mkdirSync(dirname(join(repo.work, path)), { recursive: true });
    writeFileSync(join(repo.work, path), text);
  };
  const read = (path: string) => readFileSync(join(repo.work, path), 'utf8');
  const show = (ref: string, path: string) => fake.git.run(['show', `${ref}:${path}`], { cwd: repo.origin });
  /** The PR of `scope` merged into origin's main with a merge commit, and the checkout fetches. */
  const merge = async (scope: string) => {
    const at = { cwd: repo.origin };
    const branch = `refs/heads/docs/specs-${scope}`;
    const tree = (await fake.git.out(['merge-tree', '--write-tree', 'refs/heads/main', branch], at)).split('\n')[0] ?? '';
    const commit = (await fake.git.out(['commit-tree', tree, '-p', 'refs/heads/main', '-p', branch, '-m', `Merge ${scope}`], at)).trim();
    await fake.git.out(['update-ref', 'refs/heads/main', commit], at);
    await repo.git.out(['fetch', '--quiet', 'origin'], { cwd: repo.work });
  };
  return { repo, fake, ctx, r, gh, profile, billing, local, read, show, merge };
}

test('egon specs: a PR with the new spec and the index; the spec stays, and again it is left out', async (t) => {
  const w = await world(t);
  const auth = specText('User auth', 'People sign in with their own account.');
  w.local(USER_AUTH, auth);
  w.local('docs/specs/identity/notes.txt', 'a note of the person');
  const lines = (await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'identity')).join('\n');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  assert.equal(pr.title, 'docs(specs): identity');
  assert.equal(pr.head, 'docs/specs-identity');
  assert.match(pr.body, /- `identity\/user-auth`: new\n/);
  assert.match(pr.body, /A person merges this pull request; egon never does\./);
  assert.doesNotMatch(pr.body, /no longer pass/);
  const branch = 'refs/heads/docs/specs-identity';
  assert.equal((await w.show(branch, USER_AUTH)).stdout, auth, 'the spec as the person wrote it');
  assert.equal((await w.show(branch, 'docs/specs/README.md')).stdout, renderIndex(new Map([['billing', w.billing], ['identity/user-auth', auth]])), 'the index from the base with it');
  assert.notEqual((await w.show(branch, 'docs/specs/identity/notes.txt')).code, 0, 'only specs');
  assert.match(lines, /opened https:\/\/github\.test\/o\/r\/pull\/1: the specs of identity \(identity\/user-auth, new\); a person merges it/);
  assert.match(lines, /not taken, only spec\.md files are: docs\/specs\/identity\/notes\.txt/);
  assert.match(lines, /the specs stay in this checkout until the pull request is merged/);
  assert.equal(w.read(USER_AUTH), auth, 'the spec stays in the checkout');
  assert.equal(existsSync(join(w.r.worktreesDir, 'docs-specs-identity')), false, 'no worktree left behind');

  // Again while it is open and nothing changed: nothing pushed.
  const head = await w.fake.git.out(['rev-parse', 'refs/heads/docs/specs-identity'], { cwd: w.repo.origin });
  assert.match((await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'identity')).join('\n'), /the PR for the specs of identity is up to date: https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.equal(await w.fake.git.out(['rev-parse', 'refs/heads/docs/specs-identity'], { cwd: w.repo.origin }), head);
  // A later change of the person goes into the same pull request, forward only.
  const more = specText('User auth', 'People sign in with their own account, or a passkey.');
  w.local(USER_AUTH, more);
  assert.match((await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'identity')).join('\n'), /brought https:\/\/github\.test\/o\/r\/pull\/1 up to date: origin\/main merged in, the index anew, and identity\/user-auth, new/);
  assert.equal((await w.show(branch, USER_AUTH)).stdout, more);
  assert.equal(await w.fake.git.out(['rev-parse', `${branch}~1`], { cwd: w.repo.origin }), head, 'on top of the earlier commit');
  assert.equal(w.fake.prs.length, 1);
});

test('egon specs: once merged, a new spec leaves the checkout and a changed one goes back to the commit, so git pull works', async (t) => {
  const w = await world(t);
  const auth = specText('User auth', 'People sign in with their own account.');
  w.local(USER_AUTH, auth);
  const billing = specText('Billing', 'Customers pay for what they use, each month.', 'Monthly invoice');
  w.local(BILLING, billing);
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'identity');
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing');
  assert.match(w.fake.prs[1]?.body ?? '', /- `billing`: changed\n/);
  assert.deepEqual(readMovedDrafts(w.r).map((d) => [d.kind, d.id, d.path]), [['spec', 'identity/user-auth', USER_AUTH], ['spec', 'billing', BILLING]]);
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), [], 'not merged yet: both stay');

  await w.merge('billing');
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), [
    `put back the committed version of the spec ${BILLING} in this checkout: its pull request put yours on main, and git pull brings it`,
  ]);
  assert.equal(w.read(BILLING), w.billing, 'the version of the checkout\'s commit');
  assert.equal(w.read(USER_AUTH), auth, 'its pull request is still open');
  await w.repo.git.out(['pull', '--quiet', '--ff-only', 'origin', 'main'], { cwd: w.repo.work });
  assert.equal(w.read(BILLING), billing, 'git pull brought the merged one');

  // The other PR, opened from the base before, now conflicts in the index: egon specs again
  // merges the base in and writes the index anew, and then it merges.
  assert.deepEqual(readMovedDrafts(w.r).map((d) => d.path), [USER_AUTH]);
  await assert.rejects(w.merge('identity'), /merge-tree/);
  assert.match((await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'identity')).join('\n'), /brought https:\/\/github\.test\/o\/r\/pull\/1 up to date: origin\/main merged in, the index anew$/m);
  assert.equal((await w.show('refs/heads/docs/specs-identity', 'docs/specs/README.md')).stdout, renderIndex(new Map([['billing', billing], ['identity/user-auth', auth]])));
  await w.merge('identity');
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), [`removed the spec ${USER_AUTH} from this checkout: its pull request put it on main, and git pull brings it`]);
  assert.equal(existsSync(join(w.repo.work, USER_AUTH)), false);
  assert.deepEqual(readMovedDrafts(w.r), [], 'forgotten');
  await w.repo.git.out(['pull', '--quiet', '--ff-only', 'origin', 'main'], { cwd: w.repo.work });
  assert.equal(w.read(USER_AUTH), auth);
});

test('egon specs: a spec changed since it was proposed stays and is named; one pulled already is forgotten', async (t) => {
  const w = await world(t);
  w.local(BILLING, specText('Billing', 'Customers pay for what they use, each month.'));
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing');
  w.local(BILLING, specText('Billing', 'Customers pay for what they use, each month, in advance.'));
  await w.merge('billing');
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), []);
  assert.match(w.read(BILLING), /in advance/, "the person's changes stay");
  assert.deepEqual((await movedDraftState(w.ctx, w.r, w.profile)).changed.map((d) => d.path), [BILLING]);

  // The person drops the change and pulls: the file is the commit's now, nothing left to settle.
  await w.repo.git.out(['checkout', '--quiet', '--', BILLING], { cwd: w.repo.work });
  await w.repo.git.out(['pull', '--quiet', '--ff-only', 'origin', 'main'], { cwd: w.repo.work });
  assert.deepEqual(await movedDraftState(w.ctx, w.r, w.profile), { removable: [], changed: [], pending: [], gone: [] });
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), []);
  assert.deepEqual(readMovedDrafts(w.r), []);
});

test('egon specs again: a conflict in a spec stops it, nothing pushed; that is the person\'s to settle', async (t) => {
  const w = await world(t);
  w.local(BILLING, specText('Billing', 'Customers pay for what they use, each month.'));
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing');
  const head = await w.fake.git.out(['rev-parse', 'refs/heads/docs/specs-billing'], { cwd: w.repo.origin });
  // An FR changes the same spec on the base while the pull request waits, from another clone.
  const other = join(w.repo.root, 'other');
  await w.repo.git.out(['clone', '--quiet', w.repo.origin, other], { cwd: w.repo.root });
  mkdirSync(dirname(join(other, BILLING)), { recursive: true });
  writeFileSync(join(other, BILLING), specText('Billing', 'Customers pay in advance.'));
  await w.repo.git.out(['commit', '--quiet', '-am', 'feat: an FR changed billing'], { cwd: other });
  await w.repo.git.out(['push', '--quiet', 'origin', 'HEAD:main'], { cwd: other });
  await assert.rejects(
    proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing'),
    (e: unknown) => e instanceof Refused && /the branch docs\/specs-billing conflicts with origin\/main in docs\/specs\/billing\/spec\.md: settle it in the pull request/.test(e.message),
  );
  assert.equal(await w.fake.git.out(['rev-parse', 'refs/heads/docs/specs-billing'], { cwd: w.repo.origin }), head, 'nothing pushed');
  assert.equal(existsSync(join(w.r.worktreesDir, 'docs-specs-billing')), false, 'no worktree left behind');
});

test('egon specs: the FRs on the base whose lines Spec: no longer fit are named, not refused', async (t) => {
  const w = await world(t);
  w.local('docs/specs/slugs/spec.md', specText('Slugs', 'Titles become slugs.'));
  const lines = (await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'slugs')).join('\n');
  assert.match(lines, /once it is merged, these FRs no longer pass until their lines Spec: follow the new specs:\n {2}docs\/features\/ready\/0002-a-small-feature\.md:\d+: [^\n]*slugs/);
  assert.match(w.fake.prs[0]?.body ?? '', /these FRs on origin\/main no longer pass until their lines `Spec:` follow the new specs:\n\n- docs\/features\/ready\/0002-a-small-feature\.md:\d+: [^\n]*slugs/);
});

test('egon specs: what it refuses, with no PR', async (t) => {
  const w = await world(t);
  const off = parseProfile(profileText('paths:\n  specs: off'));
  await assert.rejects(proposeSpecs(w.ctx, w.r, off, w.gh, 'billing'), (e: unknown) => e instanceof Refused && /paths\.specs: off/.test(e.message));
  await assert.rejects(proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'Identity'), (e: unknown) => e instanceof UsageError && /'Identity' is no capability or area/.test(e.message));
  await assert.rejects(proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'nothing'), (e: unknown) => e instanceof UsageError && /there is no folder docs\/specs\/nothing\//.test(e.message));
  await assert.rejects(proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing'), (e: unknown) => e instanceof Refused && /no spec below docs\/specs\/billing\/ in this checkout differs from origin\/main/.test(e.message));
  w.local('docs/specs/mail/spec.md', '# Mail\n\n## Requirements\n');
  await assert.rejects(proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'mail'), (e: unknown) => e instanceof Refused && /the specs below docs\/specs\/mail\/ would not pass:\ndocs\/specs\/mail\/spec\.md:3: '## Requirements' comes after '## Purpose'/.test(e.message));
  w.local('docs/specs/Odd/spec.md', specText('Odd', 'x'));
  // A link could carry text from outside the checkout: only plain files count.
  const outside = join(w.repo.root, 'outside.md');
  writeFileSync(outside, specText('Outside', 'Not of this checkout.'));
  mkdirSync(join(w.repo.work, 'docs/specs/linked'), { recursive: true });
  symlinkSync(outside, join(w.repo.work, 'docs/specs/linked/spec.md'));
  await assert.rejects(proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'linked'), (e: unknown) => e instanceof Refused && /no spec below docs\/specs\/linked\//.test(e.message));
  assert.equal(w.fake.prs.length, 0);
});

test('egon specs: a spec the base changed after the checkout\'s version is refused, so no FR\'s change is overwritten', async (t) => {
  const w = await world(t);
  // An FR changed billing on the base; this checkout still has the earlier version.
  w.local(BILLING, specText('Billing', 'Customers pay for what they use.', 'Changed by an FR'));
  await w.repo.commit('feat: an FR changed billing');
  await w.repo.push();
  await w.repo.git.out(['reset', '--quiet', '--hard', 'HEAD~1'], { cwd: w.repo.work });
  w.local(BILLING, specText('Billing', 'Customers pay for what they use, each month.'));
  await assert.rejects(
    proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing'),
    (e: unknown) => e instanceof Refused && /docs\/specs\/billing\/spec\.md: this checkout's commit has another version of this spec than origin\/main \(an FR may have changed it since\)/.test(e.message),
  );
  assert.equal(w.fake.prs.length, 0);
});

test('egon specs after a closed pull request: its specs are no longer waiting, and the new one goes on top of the branch left', async (t) => {
  const w = await world(t);
  const billing = specText('Billing', 'Customers pay for what they use, each month.');
  w.local(BILLING, billing);
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing');
  const first = await w.fake.git.out(['rev-parse', 'refs/heads/docs/specs-billing'], { cwd: w.repo.origin });
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.state = 'CLOSED';
  // The branch stays on origin; the same spec, unchanged, is proposed again.
  const lines = (await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing')).join('\n');
  assert.match(lines, /opened https:\/\/github\.test\/o\/r\/pull\/2: the specs of billing \(billing, changed\)/);
  assert.equal(w.fake.prs.length, 2);
  assert.equal(await w.fake.git.out(['merge-base', '--is-ancestor', first, 'refs/heads/docs/specs-billing'], { cwd: w.repo.origin }).then(() => true), true, 'forward only');
  assert.equal((await w.show('refs/heads/docs/specs-billing', BILLING)).stdout, billing);
});

test('a specs pull request changed on GitHub and then merged still settles the copy in the checkout', async (t) => {
  const w = await world(t);
  w.local(BILLING, specText('Billing', 'Customers pay for what they use, each month.'));
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing');
  // A reviewer's suggestion lands on the branch before the merge.
  const other = join(w.repo.root, 'reviewer');
  await w.repo.git.out(['clone', '--quiet', '--branch', 'docs/specs-billing', w.repo.origin, other], { cwd: w.repo.root });
  writeFileSync(join(other, BILLING), specText('Billing', 'Customers pay for what they use, every month.'));
  await w.repo.git.out(['commit', '--quiet', '-am', 'docs(specs): wording'], { cwd: other });
  await w.repo.git.out(['push', '--quiet', 'origin', 'HEAD:docs/specs-billing'], { cwd: other });
  await w.merge('billing');
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), [
    `put back the committed version of the spec ${BILLING} in this checkout: its pull request put yours on main, and git pull brings it`,
  ]);
  await w.repo.git.out(['pull', '--quiet', '--ff-only', 'origin', 'main'], { cwd: w.repo.work });
  assert.match(w.read(BILLING), /every month/);
});

test('egon specs refuses a folder reached through a link', async (t) => {
  const w = await world(t);
  const outside = join(w.repo.root, 'outside');
  mkdirSync(join(outside, 'x'), { recursive: true });
  writeFileSync(join(outside, 'x', 'spec.md'), specText('X', 'Not of this checkout.'));
  symlinkSync(outside, join(w.repo.work, 'docs/specs/elsewhere'));
  await assert.rejects(proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'elsewhere/x'), (e: unknown) => e instanceof Refused && /docs\/specs\/elsewhere is a link/.test(e.message));
  assert.equal(w.fake.prs.length, 0);
});

test('a proposed spec whose branch is gone from origin, the base without it as proposed, is named, never touched', async (t) => {
  const w = await world(t);
  const billing = specText('Billing', 'Customers pay for what they use, each month.');
  w.local(BILLING, billing);
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'billing');
  // Closed, and its branch deleted on GitHub.
  await w.fake.git.out(['update-ref', '-d', 'refs/heads/docs/specs-billing'], { cwd: w.repo.origin });
  await w.repo.git.out(['fetch', '--quiet', '--prune', 'origin'], { cwd: w.repo.work });
  const state = await movedDraftState(w.ctx, w.r, w.profile);
  assert.deepEqual(state.gone.map((d) => [d.path, d.branch]), [[BILLING, 'docs/specs-billing']]);
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), []);
  assert.equal(w.read(BILLING), billing);
});

test('links the base holds at the index or a spec carry no read or write outside the worktree', async (t) => {
  const w = await world(t);
  // Files of the person outside the checkout, and a clone that commits links to them on main.
  const secret = join(w.repo.root, 'secret.md');
  writeFileSync(secret, specText('Secret', 'SECRET-PURPOSE of the person.'));
  const precious = join(w.repo.root, 'precious.txt');
  writeFileSync(precious, 'keep me\n');
  const other = join(w.repo.root, 'other');
  await w.repo.git.out(['clone', '--quiet', w.repo.origin, other], { cwd: w.repo.root });
  const linkOnMain = async (links: Record<string, string>) => {
    await w.repo.git.out(['pull', '--quiet', 'origin', 'main'], { cwd: other });
    for (const [path, target] of Object.entries(links)) {
      rmSync(join(other, path), { force: true });
      mkdirSync(dirname(join(other, path)), { recursive: true });
      symlinkSync(target, join(other, path));
    }
    await w.repo.git.out(['add', '-A'], { cwd: other });
    await w.repo.git.out(['commit', '--quiet', '-m', 'chore: links'], { cwd: other });
    await w.repo.git.out(['push', '--quiet', 'origin', 'HEAD:main'], { cwd: other });
  };
  await linkOnMain({ 'docs/specs/README.md': precious });
  await w.repo.git.out(['pull', '--quiet', 'origin', 'main'], { cwd: w.repo.work });

  // A new pull request: the index goes in as a file of its own.
  w.local(USER_AUTH, specText('User auth', 'People sign in with their own account.'));
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'identity');
  assert.equal(readFileSync(precious, 'utf8'), 'keep me\n');
  const branch = 'refs/heads/docs/specs-identity';
  assert.match((await w.fake.git.out(['ls-tree', branch, 'docs/specs/README.md'], { cwd: w.repo.origin })), /^100644 blob /);

  // Brought up to date over a base with more links: still nothing read or written outside.
  await linkOnMain({ 'docs/specs/evil/spec.md': secret });
  w.local(USER_AUTH, specText('User auth', 'People sign in with their own account, or a passkey.'));
  await proposeSpecs(w.ctx, w.r, w.profile, w.gh, 'identity');
  assert.equal(readFileSync(precious, 'utf8'), 'keep me\n');
  const index = (await w.show(branch, 'docs/specs/README.md')).stdout;
  assert.doesNotMatch(index, /SECRET-PURPOSE/);
  assert.match(index, /\[evil\]\(evil\/spec\.md\): Its purpose is not written yet\./);
});
