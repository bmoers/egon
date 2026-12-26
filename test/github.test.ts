// GitHub part 1: client, reserve, publish, CI.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Failure, Refused } from '../core/errors.ts';
import { baseProtection, verdictOf, waitForChecks, failedJobLog, checksOf, logExcerpt, LOG_LINES, plainLog, type CheckInfo } from '../core/github/ci.ts';
import { GitHub, parseIncluded } from '../core/github/client.ts';
import { locateRepo } from '../core/repo.ts';
import { readFrState, updateFrState } from '../core/state.ts';
import { parseProfile } from '../core/profile.ts';
import { publish, titleProblem } from '../core/steps/publish.ts';
import { reserve } from '../core/steps/reserve.ts';
import { result, testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { appendFileSync } from 'node:fs';

const PROFILE = profileText('commands:\n  setup: "true"\n  verify: "true"');

async function world(t: TestContext, profile = PROFILE) {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profile, 'docs/features/ready/0001-a-small-feature.md': frText() });
  await repo.commit('docs: profile and FR');
  await repo.push();
  appendFileSync(join(repo.work, '.git', 'info', 'exclude'), '.egon/\n');
  const fake = new FakeGitHub(repo.origin, repo.env);
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  return { repo, fake, ctx, r, gh, profile: parseProfile(profile) };
}

test('parseIncluded reads status and body of gh api -i', () => {
  assert.deepEqual(parseIncluded('HTTP/2.0 201 Created\nA: b\n\n{"x":1}'), { status: 201, body: '{"x":1}' });
  assert.deepEqual(parseIncluded('HTTP/2.0 204 No Content\nA: b\n'), { status: 204, body: '' });
  assert.throws(() => parseIncluded('gh: connection refused'), Failure);
});

test('reserve: 201 creates fr/<id> on origin, a worktree, frozen profile, state, baseline after setup', async (t) => {
  const w = await world(t);
  const r = await reserve(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.equal(r.reserved, true);
  const main = await w.fake.refSha('refs/heads/main');
  // The reservation is a commit of its own on the base commit, with no file changed, that names
  // the instance (ADR-013 §2.4); the base commit stays the base.
  const reserved = (await w.fake.refSha('refs/heads/fr/0001')) ?? '';
  const inOrigin = (args: string[]) => w.fake.git.out(args, { cwd: w.repo.origin });
  assert.equal(await inOrigin(['rev-parse', `${reserved}^`]), main);
  assert.equal(await inOrigin(['rev-parse', `${reserved}^{tree}`]), await inOrigin(['rev-parse', `${main}^{tree}`]));
  assert.equal((await inOrigin(['show', '-s', '--format=%B', reserved])).trim(), 'chore(fr): reserve 0001\n\nEgon-Instance: owner');
  assert.ok(existsSync(join(w.r.worktreesDir, '0001', 'README.md')));
  assert.equal(await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: join(w.r.worktreesDir, '0001') }), reserved);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.baseSha, main);
  assert.equal(state?.reservation?.sha, reserved);
  assert.equal(state?.reservation?.instance, 'owner');
  assert.match(state?.reservation?.at ?? '', /^[0-9]{4}-[0-9]{2}-[0-9]{2}T/);
  assert.equal(state?.title, 'A small feature', 'the title for the local page');
  assert.match(state?.path ?? '', /^docs\/features\/ready\/0001-[a-z0-9-]+\.md$/, 'the FR file, for its link on the local page');
  assert.equal(state?.stage, 'build');
  assert.deepEqual(state?.agentConfigBaseline, {});
  assert.equal(state?.commands[0]?.name, 'setup');
});

test('reserve: taken when fr/<id> exists; other HTTP answers are failures, never a reservation', async (t) => {
  const w = await world(t);
  const main = await w.fake.refSha('refs/heads/main');
  await w.fake.git.out(['update-ref', 'refs/heads/fr/0001', main ?? ''], { cwd: w.repo.origin });
  const taken = await reserve(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.deepEqual(taken, { reserved: false, reason: 'fr/0001 already exists on origin (HTTP 422)' });
  assert.equal(readFrState(w.r, '0001'), undefined);
  assert.equal(existsSync(join(w.r.worktreesDir, '0001')), false, 'no worktree');
  assert.equal(await w.repo.git.ok(['rev-parse', '--verify', '--quiet', 'refs/heads/fr/0001'], { cwd: w.repo.work }), false, 'no local branch');

  w.fake.forceRefStatus = 403;
  await assert.rejects(reserve(w.ctx, w.r, w.gh, w.profile, '0002'), /HTTP 403; not reserved/);

  // A reservation commit GitHub refuses: nothing is reserved, and the ref is never asked for.
  w.fake.forceRefStatus = undefined;
  w.fake.forceCommitStatus = 403;
  const before = w.fake.restCalls().filter((c) => c.endsWith('git/refs')).length;
  await assert.rejects(reserve(w.ctx, w.r, w.gh, w.profile, '0002'), /the reservation commit: HTTP 403 forced; not reserved/);
  assert.equal(w.fake.restCalls().filter((c) => c.endsWith('git/refs')).length, before);
  assert.equal(await w.fake.refSha('refs/heads/fr/0002'), undefined);
});

test('reserve: leftovers of an earlier attempt are never reset', async (t) => {
  const w = await world(t);
  await w.repo.git.out(['branch', 'fr/0001'], { cwd: w.repo.work });
  await assert.rejects(reserve(w.ctx, w.r, w.gh, w.profile, '0001'), /local branch fr\/0001 already exists/);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined);
});

test('reserve: a failing setup is Failed, recorded in the state', async (t) => {
  const w = await world(t, profileText('commands:\n  setup: echo broken; exit 1'));
  await assert.rejects(reserve(w.ctx, w.r, w.gh, w.profile, '0001'), /setup failed \(exit code 1\)/);
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
});

test('publish: only the reviewed commit; push, PR, review comment; a second publish updates', async (t) => {
  const w = await world(t);
  const r = await reserve(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.ok(r.reserved);
  const wt = r.frc.worktree;
  await w.repo.git.out(['commit', '--quiet', '--allow-empty', '-m', 'test: add tests'], { cwd: wt });
  const sha = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: wt });
  const input = { title: 'feat: a small feature', body: 'Maps 1 → T1.', comment: 'Review: no findings.' };

  await assert.rejects(publish(w.ctx, r.frc, w.gh, input), (e: unknown) => e instanceof Refused && /no clean review result/.test(e.message));
  updateFrState(w.r, '0001', (s) => ({ ...s, reviewed: { sha, at: 'x', file: 'r.json', clean: true } }));
  await assert.rejects(publish(w.ctx, r.frc, w.gh, { ...input, title: 'Add feature' }), /not a Conventional Commit/);
  await assert.rejects(publish(w.ctx, r.frc, w.gh, { ...input, body: 'x [skip ci]' }), /skip marker/);

  const pr = await publish(w.ctx, r.frc, w.gh, input);
  assert.deepEqual(pr, { number: 1, url: 'https://github.test/o/r/pull/1' });
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), sha);
  assert.equal(w.fake.prs[0]?.title, 'feat: a small feature');
  assert.deepEqual(w.fake.prs[0]?.comments, ['Review: no findings.']);
  assert.deepEqual(readFrState(w.r, '0001')?.pr, pr);

  await w.repo.git.out(['commit', '--quiet', '--allow-empty', '-m', 'fix: round 1'], { cwd: wt });
  const sha2 = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: wt });
  updateFrState(w.r, '0001', (s) => ({ ...s, reviewed: { sha: sha2, at: 'y', file: 'r2.json', clean: true } }));
  await publish(w.ctx, r.frc, w.gh, { ...input, title: 'feat: a smaller feature', comment: 'Review 2.' });
  assert.equal(w.fake.prs.length, 1);
  assert.equal(w.fake.prs[0]?.title, 'feat: a smaller feature');
  assert.deepEqual(w.fake.prs[0]?.comments, ['Review: no findings.', 'Review 2.']);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), sha2);
  assert.ok(w.fake.restCalls().includes('PATCH repos/o/r/pulls/1'));
});

test('publish: a commit whose review has open findings only once no fix round is left, never one built in conversation (FR 0046)', async (t) => {
  const w = await world(t, profileText('limits:\n  fix_rounds: 1'));
  const r = await reserve(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.ok(r.reserved);
  const wt = r.frc.worktree;
  await w.repo.git.out(['commit', '--quiet', '--allow-empty', '-m', 'test: add tests'], { cwd: wt });
  const sha = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: wt });
  const input = { title: 'feat: a small feature', body: 'x', comment: 'Review: findings.' };
  const refused = () => assert.rejects(publish(w.ctx, r.frc, w.gh, input), (e: unknown) => e instanceof Refused && /no clean review result/.test(e.message));
  updateFrState(w.r, '0001', (s) => ({ ...s, reviewed: { sha, at: 'x', file: 'r.json', clean: false } }));
  await refused();
  updateFrState(w.r, '0001', (s) => ({ ...s, fixRound: 1, granted: 1 }));
  await refused();
  updateFrState(w.r, '0001', (s) => ({ ...s, fixRound: 2, conversation: { by: 'boris', at: 'x', path: 'p' } }));
  await refused();
  // Another commit than the reviewed one is never published.
  updateFrState(w.r, '0001', ({ conversation: _c, ...s }) => ({ ...s, reviewed: { sha: 'f'.repeat(40), at: 'x', file: 'r.json', clean: false } }));
  await refused();
  assert.equal(w.fake.prs.length, 0);
  updateFrState(w.r, '0001', (s) => ({ ...s, reviewed: { sha, at: 'x', file: 'r.json', clean: false } }));
  await publish(w.ctx, r.frc, w.gh, input);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), sha);
  assert.deepEqual(w.fake.prs[0]?.comments, ['Review: findings.']);
});

test('PR titles', () => {
  assert.equal(titleProblem('feat(model): add tables'), undefined);
  assert.match(titleProblem('feat: a\nb') ?? '', /one line/);
  assert.match(titleProblem('feat: x [ci skip]') ?? '', /skip marker/);
  // The problem goes into a block's evidence: it never quotes a title with a skip marker.
  assert.equal(titleProblem('Add x [ci skip]'), 'the PR title contains a CI skip marker');
});

const check = (name: string, result: CheckInfo['result']): CheckInfo => ({ name, kind: 'check_run', result, detail: '', url: '' });

test('verdict over all checks: no result beats red beats pending; required ones must be present', () => {
  assert.equal(verdictOf([], []), 'none');
  assert.equal(verdictOf([check('a', 'success')], []), 'green');
  assert.equal(verdictOf([check('a', 'success')], ['a', 'b']), 'pending');
  assert.equal(verdictOf([check('a', 'red'), check('b', 'pending')], []), 'red');
  assert.equal(verdictOf([check('a', 'red')], ['b']), 'red');
  assert.equal(verdictOf([check('a', 'red'), check('b', 'success')], []), 'red');
  assert.equal(verdictOf([check('a', 'red'), check('b', 'no_result')], []), 'no_result');
});

test('check runs and statuses are classified as ADR-005 asks', async (t) => {
  const w = await world(t);
  w.fake.checks.set('abc', [
    { name: 'quality', conclusion: 'success' },
    { name: 'skipped', conclusion: 'skipped' },
    { name: 'security', conclusion: 'failure' },
    { name: 'flaky', conclusion: 'cancelled' },
    { name: 'slow', status: 'in_progress', conclusion: null },
  ]);
  w.fake.statuses.set('abc', [
    { context: 'legacy', state: 'error' },
    { context: 'legacy', state: 'success' },
  ]);
  const checks = await checksOf(w.gh, 'abc');
  assert.deepEqual(
    checks.map((c) => `${c.name}:${c.result}`),
    ['quality:success', 'skipped:success', 'security:red', 'flaky:no_result', 'slow:pending', 'legacy:no_result'],
  );
});

test('waiting for CI: pending until done; time limit; none after the grace period without checks', async (t) => {
  const w = await world(t);
  let clock = Date.parse('2026-12-01T09:00:00Z');
  const ctx = { ...w.ctx, now: () => new Date(clock) };
  const sleep = async (ms: number) => {
    clock += ms;
  };
  w.fake.checks.set('a1', [{ name: 'ci', status: 'in_progress', conclusion: null }]);
  w.fake.onChecksRead = (sha, reads) => {
    if (sha === 'a1' && reads >= 3) w.fake.checks.set('a1', [{ name: 'ci', conclusion: 'failure' }]);
  };
  const red = await waitForChecks(ctx, w.gh, 'a1', { minutes: 60, expected: [], expectChecks: true, sleep, doing: { what: 'wait' } });
  assert.equal(red.verdict, 'red');

  w.fake.checks.set('a2', [{ name: 'ci', status: 'queued', conclusion: null }]);
  const slow = await waitForChecks(ctx, w.gh, 'a2', { minutes: 5, expected: [], expectChecks: true, sleep, doing: { what: 'wait' } });
  assert.equal(slow.verdict, 'timeout');

  const none = await waitForChecks(ctx, w.gh, 'a3', { minutes: 60, expected: [], expectChecks: false, sleep, doing: { what: 'wait' } });
  assert.equal(none.verdict, 'none');

  const missing = await waitForChecks(ctx, w.gh, 'a4', { minutes: 10, expected: ['quality'], expectChecks: true, sleep, doing: { what: 'wait' } });
  assert.equal(missing.verdict, 'timeout');
});

test('the failed job log: last lines of an Actions job, nothing for other apps', async (t) => {
  const w = await world(t);
  w.fake.jobLogs.set(7, Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n'));
  const log = await failedJobLog(w.gh, { name: 'ci', kind: 'check_run', result: 'red', detail: '', url: '', id: 7, app: 'github-actions' });
  assert.equal(log.kind, 'log');
  const text = log.kind === 'log' ? log.text : '';
  // No line marks a failure: the end, and one line that says what was left out.
  assert.equal(text.split('\n').length, 201);
  assert.match(text, /^\[… 100 lines left out\]\nline 101\n/);
  assert.deepEqual(await failedJobLog(w.gh, { name: 'x', kind: 'check_run', result: 'red', detail: '', url: '', id: 7, app: 'circleci' }), { kind: 'none' });
});

test('a job log with escape sequences: gh is asked to hand it over, and it reaches egon without them', async (t) => {
  // gh 2.97.0 and later keep such a body back unless asked (live, gh 2.106.0, 2026-12-14): until
  // then the core read an empty log, and the brief said "(no output)".
  const w = await world(t);
  w.fake.jobLogs.set(8, '\uFEFF2026-12-14T15:20:01.1234567Z \u001b[36;1mnpm test\u001b[0m\r\n2026-12-14T15:20:09.5Z \u001b[31m✖ 1 error\u001b[0m\n\u001b]8;;https://x.test\u0007link\u001b]8;;\u0007 \u009b1mbold\n');
  const log = await failedJobLog(w.gh, { name: 'verify', kind: 'check_run', result: 'red', detail: '', url: '', id: 8, app: 'github-actions' });
  assert.deepEqual(log, { kind: 'log', text: 'npm test\n✖ 1 error\nlink bold' });
  const call = w.fake.calls.find((c) => c.args[4]?.endsWith('actions/jobs/8/logs'));
  assert.ok(call?.args.includes('--allow-escape-sequences'));
});

test('a log gh keeps back is unreadable with its reason, never an empty log; request() fails on it', async (t) => {
  const w = await world(t);
  w.fake.jobLogs.set(9, '\u001b[31mred\u001b[0m');
  // Without the flag, as every gh call before: exit 1 with HTTP 200 and no body.
  await assert.rejects(w.gh.request('GET', w.gh.path('actions/jobs/9/logs')), /gh api GET repos\/o\/r\/actions\/jobs\/9\/logs: exit code 1 after HTTP 200: the response contains terminal escape sequences/);
  // With the flag, gh may still fail: the reason reaches the caller.
  const ghFails = new GitHub(testCtx({ cwd: w.repo.work, env: w.repo.env, gh: async () => result('HTTP/2.0 200 OK\n\n', 1, 'gh: stream error\n') }), { owner: 'o', name: 'r' }, async () => undefined);
  const log = await failedJobLog(ghFails, { name: 'verify', kind: 'check_run', result: 'red', detail: '', url: '', id: 9, app: 'github-actions' });
  assert.equal(log.kind, 'unreadable');
  assert.match(log.kind === 'unreadable' ? log.reason : '', /exit code 1 after HTTP 200: gh: stream error/);
  // 404 is GitHub's answer, read as such.
  assert.deepEqual(await failedJobLog(w.gh, { name: 'verify', kind: 'check_run', result: 'red', detail: '', url: '', id: 10, app: 'github-actions' }), { kind: 'unreadable', reason: 'GitHub answered HTTP 404 Not Found' });
  // A status from 400 on still comes back as a status: gh ends with 1 there by design.
  assert.equal((await w.gh.request('GET', w.gh.path('actions/jobs/10/logs'))).status, 404);
});

test('the excerpt of a log: places that look like the failure first, then the end', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i}`);
  lines[300] = "✖ 'unhandledRejection' was emitted after the test ended";
  lines[301] = 'Error: Connection terminated';
  lines[999] = '# pass 312, fail 0, 1 error';
  const out = logExcerpt(lines.join('\n')).split('\n');
  assert.ok(out.includes('Error: Connection terminated'), 'the error in the middle is in it');
  assert.ok(out.includes('line 297') && out.includes('line 313') && !out.includes('line 296'), 'with three lines before and twelve after');
  assert.equal(out.at(-1), '# pass 312, fail 0, 1 error');
  assert.equal(out.filter((l) => !l.startsWith('[…')).length, LOG_LINES);
  assert.match(out[0] ?? '', /^\[… 297 lines left out\]$/);
  assert.equal(logExcerpt('a\nb\n'), 'a\nb');
  assert.equal(logExcerpt('x'.repeat(600)), `${'x'.repeat(499)}…`);
});

test('plain log: escape sequences, control characters and the time before each line go', () => {
  assert.equal(plainLog('\u001b[1;31mA\u001b[0m\u0007\tB\u001b(B\r\nC\rD\u001b]0;title\u001b\\E\u0090F'), 'A\tB\nC\nDEF');
  assert.equal(plainLog('2026-12-14T15:20:01.1234567Z x\n2026-12-14T15:20:01Z y'), 'x\ny');
  // An OSC without its end takes the rest of its line, never the next one.
  assert.equal(plainLog('a\u001b]8;;no end\nb'), 'a\nb');
});

test('base protection: classic required checks and rulesets', async (t) => {
  const w = await world(t);
  const plain = { codeOwnerReview: false, dismissStale: false };
  assert.deepEqual(await baseProtection(w.gh, 'main'), { protected: false, requiredChecks: [], ...plain });
  w.fake.protection = { protected: true, requiredChecks: ['quality'] };
  w.fake.rules = [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'security' }] } }];
  assert.deepEqual(await baseProtection(w.gh, 'main'), { protected: true, requiredChecks: ['quality', 'security'], ...plain });
  w.fake.protection = { protected: false, requiredChecks: [] };
  w.fake.rules = 'not-found';
  assert.deepEqual(await baseProtection(w.gh, 'main'), { protected: false, requiredChecks: [], ...plain });
});

test('base protection: the rules query answers 403 on a private repository on GitHub Free; no rules on a branch that is not protected', async (t) => {
  // "Upgrade to GitHub Pro or make this repository public" (live 2026-12-13): until then egon
  // took only 200 and 404, and doctor, the CI wait and the merge stopped with HTTP 403.
  const w = await world(t);
  w.fake.rules = 'plan';
  w.fake.protection = { protected: false, requiredChecks: [] };
  assert.deepEqual(await baseProtection(w.gh, 'main'), { protected: false, requiredChecks: [], codeOwnerReview: false, dismissStale: false });
  // A protected branch has rules that must be read: a 403 there stays an error, with GitHub's
  // message (code review: a rate limit or SSO answers 403 too, and must not drop the rules).
  w.fake.protection = { protected: true, requiredChecks: [] };
  await assert.rejects(baseProtection(w.gh, 'main'), /GitHub GET rules of main: HTTP 403 Upgrade to GitHub Pro .*; main is protected, so its rules must be readable/);
});

test('base protection: a code owner review, and whether a push dismisses approvals, from rulesets and classic protection', async (t) => {
  const w = await world(t);
  const review = (dismiss: boolean) => ({ type: 'pull_request', parameters: { require_code_owner_review: true, dismiss_stale_reviews_on_push: dismiss } });
  w.fake.rules = [review(false)];
  // Rulesets alone: no classic protection to ask, even when the app may not read it.
  w.fake.reviewProtection = 'forbidden';
  assert.deepEqual(await baseProtection(w.gh, 'main'), { protected: true, requiredChecks: [], codeOwnerReview: true, dismissStale: false });
  w.fake.reviewProtection = undefined;
  w.fake.rules = [review(false), { type: 'pull_request', parameters: { dismiss_stale_reviews_on_push: true } }];
  assert.equal((await baseProtection(w.gh, 'main')).dismissStale, true, 'the strictest rule wins');
  w.fake.rules = [];
  w.fake.protection = { protected: true, requiredChecks: ['quality'] };
  w.fake.reviewProtection = { require_code_owner_reviews: true, dismiss_stale_reviews: false };
  assert.deepEqual(await baseProtection(w.gh, 'main'), { protected: true, requiredChecks: ['quality'], codeOwnerReview: true, dismissStale: false });
  w.fake.reviewProtection = 'forbidden';
  assert.equal((await baseProtection(w.gh, 'main')).dismissStale, undefined, 'classic protection the app may not read');
});
