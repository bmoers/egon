// GitHub part 2: merge-gate, merge, post_merge, finish, on the fake GitHub.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyFr } from '../core/checks/verify.ts';
import { Failure, Refused } from '../core/errors.ts';
import { openFr, type FrContext } from '../core/frctx.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { readHalt } from '../core/runstate.ts';
import { readFrState, updateFrState } from '../core/state.ts';
import { finalize } from '../core/steps/finalize.ts';
import { finish } from '../core/steps/finish.ts';
import { mergeGate } from '../core/steps/gate.ts';
import { merge } from '../core/steps/merge.ts';
import { haltStillRed, postMerge } from '../core/steps/post-merge.ts';
import { publish } from '../core/steps/publish.ts';
import { reserve } from '../core/steps/reserve.ts';
import { testCtx } from './helpers/ctx.ts';
import { readEvents } from './helpers/events.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

const FR = frText({ append: '' });
/** With an owner checklist, egon never merges by itself: a person does (Boris, 2026-12-02). */
const WITH_CHECKLIST = FR.replace('## Owner checklist\n\nNone.\n', '## Owner checklist\n\nAfter the merge: protect main.\n');
const PROFILE = profileText('commands:\n  setup: "true"\n  verify: test -f src/a.ts\n  post_merge: test -n "$EGON_MERGE_SHA"');

/** Up to a published PR with a clean review and green CI on a protected base. */
async function published(t: TestContext, profileSource = PROFILE, fr = FR) {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileSource, 'docs/features/ready/0001-a-small-feature.md': fr });
  await repo.commit('docs: profile and FR');
  await repo.push();
  appendFileSync(join(repo.work, '.git', 'info', 'exclude'), '.egon/\n');
  const fake = new FakeGitHub(repo.origin, repo.env);
  fake.protection = { protected: true, requiredChecks: ['quality'] };
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const profile = parseProfile(profileSource);

  const reserved = await reserve(ctx, r, gh, profile, '0001');
  assert.ok(reserved.reserved);
  const wt = reserved.frc.worktree;
  const commit = async (files: Record<string, string>, message: string) => {
    for (const [p, c] of Object.entries(files)) {
      const full = join(wt, p);
      await repo.git.out(['-C', wt, 'status'], { cwd: wt });
      const { mkdirSync } = await import('node:fs');
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, c);
    }
    await repo.git.out(['add', '--all'], { cwd: wt });
    await repo.git.out(['commit', '--quiet', '-m', message], { cwd: wt });
  };
  await commit({ 'src/a.test.ts': 'x\n' }, 'test: add tests');
  await commit({ 'src/a.ts': 'export const a = 1;\n' }, 'feat: add a');
  assert.deepEqual((await verifyFr(ctx, await openFr(ctx, '0001', r))).findings, []);
  const fin = await finalize(ctx, await openFr(ctx, '0001', r));
  updateFrState(r, '0001', (s) => ({ ...s, reviewed: { sha: fin.sha, at: 'x', file: 'review-1.json', clean: true } }));
  const frc = await openFr(ctx, '0001', r);
  const pr = await publish(ctx, frc, gh, { title: 'feat: a small feature', body: '1 → src/a.test.ts', comment: 'no findings' });
  fake.checks.set(fin.sha, [{ name: 'quality' }, { name: 'security' }]);
  const input = { kind: 'code' as const, number: pr.number, head: fin.sha, fr: frc.fr, profile, state: readFrState(r, '0001') };
  return { repo, fake, ctx, r, gh, profile, frc, pr, head: fin.sha, input, commit };
}

const quick = { sleep: async () => {}, pollSeconds: 0 };

test('the whole way: gate ok, squash merge with the core message, post_merge, finish', async (t) => {
  const w = await published(t);
  const outcome = await merge(w.ctx, w.r, w.gh, w.input, 'Completes feature request 0001.');
  assert.equal(outcome.merged, true);
  assert.ok(outcome.merged);
  const main = await w.fake.refSha('refs/heads/main');
  assert.equal(main, outcome.sha);
  const message = await w.fake.git.out(['log', '-1', '--format=%B', 'main'], { cwd: w.repo.origin });
  assert.equal(message, 'feat: a small feature (#1)\n\nCompletes feature request 0001.');
  const mergeCall = w.fake.calls.find((c) => c.args[1] === 'merge');
  assert.ok(mergeCall?.args.includes('--match-head-commit'));
  assert.ok(!mergeCall?.args.includes('--admin'));

  w.fake.checks.set(outcome.sha, [{ name: 'quality' }, { name: 'release' }]);
  const frc = await openFr(w.ctx, '0001', w.r);
  assert.deepEqual(await postMerge(w.ctx, frc, w.gh, outcome.sha, quick), { ok: true });

  const done = await finish(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.equal(done.afterMerge, undefined, 'None. is nothing to do');
  assert.equal(existsSync(frc.worktree), false);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined);
  assert.equal(await w.repo.git.ok(['rev-parse', '--verify', '--quiet', 'refs/heads/fr/0001'], { cwd: w.repo.work }), false);
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  // The person's checkout, on main and clean, follows the base.
  assert.equal(await w.repo.git.out(['rev-parse', 'main'], { cwd: w.repo.work }), outcome.sha);
  assert.equal(readEvents(w.r).at(-1)?.event, 'base-followed');
});

test('finish leaves the checkout where following the base is not safe, and says why', async (t) => {
  const w = await published(t);
  const outcome = await merge(w.ctx, w.r, w.gh, w.input, 'Completes feature request 0001.');
  assert.ok(outcome.merged);
  w.fake.checks.set(outcome.sha, [{ name: 'quality' }]);
  assert.deepEqual(await postMerge(w.ctx, await openFr(w.ctx, '0001', w.r), w.gh, outcome.sha, quick), { ok: true });
  const before = await w.repo.git.out(['rev-parse', 'main'], { cwd: w.repo.work });
  writeFileSync(join(w.repo.work, '.claude', 'egon.md'), 'a person edits\n');
  await finish(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete', 'the FR is finished all the same');
  assert.equal(await w.repo.git.out(['rev-parse', 'main'], { cwd: w.repo.work }), before);
  assert.deepEqual(readEvents(w.r).at(-1), { at: readEvents(w.r).at(-1)?.at, event: 'base-not-followed', fr: '0001', detail: 'the checkout has uncommitted changes' });
});

test('finish completes the FR when git refuses to follow the base', async (t) => {
  const w = await published(t);
  const outcome = await merge(w.ctx, w.r, w.gh, w.input, 'Completes feature request 0001.');
  assert.ok(outcome.merged);
  w.fake.checks.set(outcome.sha, [{ name: 'quality' }]);
  assert.deepEqual(await postMerge(w.ctx, await openFr(w.ctx, '0001', w.r), w.gh, outcome.sha, quick), { ok: true });
  // Another git process holds the index of the checkout.
  writeFileSync(join(w.repo.work, '.git', 'index.lock'), '');
  await finish(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  const last = readEvents(w.r).at(-1);
  assert.equal(last?.event, 'base-not-followed');
  assert.match(last?.detail ?? '', /index\.lock/);
});

test('merge: manual, an unprotected base, or an owner checklist means waiting for a person, after a passing gate', async (t) => {
  const w = await published(t, PROFILE.replace('commands:', 'merge: manual\ncommands:'));
  const manual = await merge(w.ctx, w.r, w.gh, w.input, 'b');
  assert.equal(manual.merged, false);
  assert.ok(!manual.merged && manual.waitingApproval);
  assert.match(manual.reason, /merge: manual/);

  const v = await published(t);
  v.fake.protection = { protected: true, requiredChecks: [] };
  const unprotected = await merge(v.ctx, v.r, v.gh, v.input, 'b');
  assert.ok(!unprotected.merged && unprotected.waitingApproval);
  assert.match(unprotected.reason, /not protected with at least one required check/);
  assert.equal(v.fake.prs[0]?.state, 'OPEN');

  const c = await published(t, PROFILE, WITH_CHECKLIST);
  const checklist = await merge(c.ctx, c.r, c.gh, c.input, 'b');
  assert.ok(!checklist.merged && checklist.waitingApproval);
  assert.match(checklist.reason, /the FR has an owner checklist: a person does what it lists for before the merge, then merges/);
  assert.equal(c.fake.prs[0]?.state, 'OPEN');
});

test('gate: red, pending, missing required check, no result', async (t) => {
  const w = await published(t);
  const gate = (required: string[] = ['quality']) => mergeGate(w.ctx, w.r, w.gh, { ...w.input, requiredChecks: required });
  w.fake.checks.set(w.head, [{ name: 'quality' }, { name: 'security', conclusion: 'failure' }]);
  assert.equal((await gate()).verdict, 'red');
  w.fake.checks.set(w.head, [{ name: 'quality', status: 'in_progress', conclusion: null }]);
  assert.equal((await gate()).verdict, 'wait_checks');
  w.fake.checks.set(w.head, [{ name: 'security' }]);
  assert.equal((await gate()).verdict, 'wait_checks');
  w.fake.checks.set(w.head, [{ name: 'quality', conclusion: 'cancelled' }]);
  assert.equal((await gate()).verdict, 'no_result');
  w.fake.checks.set(w.head, [{ name: 'quality' }]);
  assert.equal((await gate()).verdict, 'ok');
});

// FR 0019: a path with a control character or a line separator hides from a reader and from a pattern.
test('gate: a path with a line separator or a control character is refused', async (t) => {
  const v = await published(t);
  await v.commit({ 'src/v2\u2028/x.ts': 'y\n', 'src/a\tb.ts': 'z\n' }, 'feat: odd names');
  const head = await v.repo.git.out(['rev-parse', 'HEAD'], { cwd: v.frc.worktree });
  await v.repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/fr/0001'], { cwd: v.frc.worktree });
  v.fake.checks.set(head, [{ name: 'quality' }]);
  const r = await mergeGate(v.ctx, v.r, v.gh, { ...v.input, head, state: { ...v.input.state!, reviewed: { sha: head, at: 'x', file: 'f', clean: true } }, requiredChecks: [] });
  assert.equal(r.verdict, 'refused');
  const said = r.reasons.map((x) => x.message);
  // Each odd character written out, so a person sees it.
  assert.ok(said.includes('src/v2\\u2028/x.ts: a path with a control character or a line separator; a person needs to look at it (FR 0019)'), said.join('\n'));
  assert.ok(said.includes('src/a\\u0009b.ts: a path with a control character or a line separator; a person needs to look at it (FR 0019)'), said.join('\n'));
});

// FR 0019, R2.3
test('gate: a required check missing from the head is named, though every check there is green', async (t) => {
  const w = await published(t);
  w.fake.checks.set(w.head, [{ name: 'quality' }, { name: 'security' }]);
  const gate = await mergeGate(w.ctx, w.r, w.gh, { ...w.input, requiredChecks: ['quality', 'ci'] });
  assert.equal(gate.verdict, 'wait_checks');
  assert.deepEqual(gate.reasons.map((r) => r.message), ['required check(s) not on the head: ci']);
});

test('gate: code owner pending, conflict, draft, wrong head, bad title, no review', async (t) => {
  const w = await published(t);
  const gate = (input = w.input) => mergeGate(w.ctx, w.r, w.gh, { ...input, requiredChecks: [] });
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'REVIEW_REQUIRED';
  assert.equal((await gate()).verdict, 'wait_approval');
  pr.reviewDecision = '';
  pr.mergeable = 'CONFLICTING';
  assert.equal((await gate()).verdict, 'refused');
  pr.mergeable = 'MERGEABLE';
  pr.isDraft = true;
  assert.equal((await gate()).verdict, 'refused');
  pr.isDraft = false;
  pr.title = 'Add a feature';
  assert.match((await gate()).reasons.map((r) => r.message).join('\n'), /not a Conventional Commit/);
  pr.title = 'feat: a small feature';
  const unknown = await gate({ ...w.input, head: 'f'.repeat(40) });
  assert.equal(unknown.verdict, 'refused');
  assert.match(unknown.reasons.map((r) => r.message).join('\n'), /is not the checked commit[\s\S]*is not in this repository/);
  const unreviewed = { ...w.input, state: { ...w.input.state!, reviewed: { sha: w.head, at: 'x', file: 'f', clean: false } } };
  assert.match((await gate(unreviewed)).reasons.map((r) => r.message).join('\n'), /no review result without open findings/);
  assert.equal((await gate()).verdict, 'ok');
});

// FR 0015 R6.1
test('gate: with the stage remote, a code PR waits for a green uat of its head', async (t) => {
  const remote = parseProfile(profileText('test_env: [remote]\ndeploy_url: ["https://test.example.com"]\ncommands:\n  setup: "true"\n  verify: test -f src/a.ts\n  uat: "true"'));
  const w = await published(t);
  const gate = (state = w.input.state) => mergeGate(w.ctx, w.r, w.gh, { ...w.input, profile: remote, state, requiredChecks: [] });
  const missing = await gate();
  assert.equal(missing.verdict, 'refused');
  assert.match(missing.reasons.map((r) => r.message).join('\n'), /no green uat on the test system for [0-9a-f]{7} \(test_env remote\)/);
  const red = await gate({ ...w.input.state!, uatRemote: { sha: w.head, ok: false, url: 'https://test.example.com', deployment: 1, at: 'x' } });
  assert.match(red.reasons.map((r) => r.message).join('\n'), /: it failed against https:\/\/test\.example\.com/);
  const green = await gate({ ...w.input.state!, uatRemote: { sha: w.head, ok: true, url: 'https://test.example.com', deployment: 1, at: 'x' } });
  assert.equal(green.verdict, 'ok', green.reasons.map((r) => r.message).join('; '));
});

test('gate: a base that moved on is "behind"; a path outside touches is refused', async (t) => {
  const w = await published(t);
  const gate = () => mergeGate(w.ctx, w.r, w.gh, { ...w.input, requiredChecks: [] });
  w.repo.write({ 'NEWS.md': 'someone else\n' });
  await w.repo.commit('docs: news');
  await w.repo.push();
  assert.equal((await gate()).verdict, 'behind');

  const v = await published(t);
  await v.commit({ 'lib/x.ts': 'y\n' }, 'feat: sneak');
  const head = await v.repo.git.out(['rev-parse', 'HEAD'], { cwd: v.frc.worktree });
  await v.repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/fr/0001'], { cwd: v.frc.worktree });
  v.fake.checks.set(head, [{ name: 'quality' }]);
  const r = await mergeGate(v.ctx, v.r, v.gh, {
    ...v.input,
    head,
    state: { ...v.input.state!, reviewed: { sha: head, at: 'x', file: 'f', clean: true } },
    requiredChecks: [],
  });
  assert.equal(r.verdict, 'refused');
  assert.match(r.reasons.map((x) => x.message).join('\n'), /lib\/x\.ts: outside touches/);
});

test('post_merge: red on the base halts the queue (stop condition 9); so does a red post_merge', async (t) => {
  const w = await published(t);
  const outcome = await merge(w.ctx, w.r, w.gh, w.input, 'b');
  assert.ok(outcome.merged);
  w.fake.checks.set(outcome.sha, [{ name: 'release', conclusion: 'failure' }]);
  const frc = await openFr(w.ctx, '0001', w.r);
  const red = await postMerge(w.ctx, frc, w.gh, outcome.sha, quick);
  assert.equal(red.ok, false);
  assert.match(readHalt(w.r)?.reason ?? '', /stop condition 9: red on main after the merge: release/);

  const v = await published(t, PROFILE.replace('test -n "$EGON_MERGE_SHA"', 'exit 3'));
  const o2 = await merge(v.ctx, v.r, v.gh, v.input, 'b');
  assert.ok(o2.merged);
  v.fake.checks.set(o2.sha, [{ name: 'quality' }]);
  const r2 = await postMerge(v.ctx, await openFr(v.ctx, '0001', v.r), v.gh, o2.sha, quick);
  assert.equal(r2.ok, false);
  assert.match(readHalt(v.r)?.reason ?? '', /post_merge failed \(exit code 3\)/);
});

test('stop 9 names how to re-run the failed jobs; resume looks at the merge commit first', async (t) => {
  const w = await published(t);
  const outcome = await merge(w.ctx, w.r, w.gh, w.input, 'b');
  assert.ok(outcome.merged);
  w.fake.checks.set(outcome.sha, [{ name: 'check' }, { name: 'deploy', conclusion: 'failure', run: 4711 }, { name: 'release', conclusion: 'skipped', run: 4711 }]);
  const red = await postMerge(w.ctx, await openFr(w.ctx, '0001', w.r), w.gh, outcome.sha, quick);
  assert.equal(red.ok, false);
  const halt = readHalt(w.r);
  assert.ok(halt);
  assert.equal(halt.cause, 'checks');
  assert.deepEqual(halt.rerun, ['gh run rerun 4711 --failed -R o/r']);

  // Still red: resume refuses, and the person's steps stand apart from the line (2026-12-06);
  // still running: it waits; green: it lifts.
  const still = await haltStillRed(w.gh, halt, 'main');
  assert.ok(still instanceof Refused);
  assert.match(still.message, /^main is still red at [0-9a-f]{7}: deploy \(https:\/\/github\.test\/o\/r\/actions\/runs\/4711\/job\/\d+\)$/);
  assert.deepEqual(
    still.turn?.steps.map((s) => [s.say, ...(s.copy ?? [])]),
    [
      ['Fix the cause, then re-run the failed jobs:', 'gh run rerun 4711 --failed -R o/r'],
      ['Then lift the halt:', 'egon resume'],
      ['Or lift it while it is red:', 'egon resume --accept-red'],
    ],
  );
  w.fake.checks.set(outcome.sha, [{ name: 'check' }, { name: 'deploy', status: 'in_progress', conclusion: null, run: 4711 }]);
  const running = await haltStillRed(w.gh, halt, 'main');
  assert.match(running?.message ?? '', /^the checks of [0-9a-f]{7} are still running: deploy$/);
  assert.deepEqual(running?.turn?.steps[0]?.copy, ['egon resume']);
  w.fake.checks.set(outcome.sha, [{ name: 'check' }, { name: 'deploy', run: 4711 }, { name: 'release', run: 4711 }]);
  assert.equal(await haltStillRed(w.gh, halt, 'main'), undefined);
  // A red post_merge command is no check on GitHub: the person's word counts.
  assert.equal(await haltStillRed(w.gh, { ...halt, cause: 'post_merge' }, 'main'), undefined);
});

// FR 0019: on a base without protection, post_merge waits for the profile's named checks on main.
test('post_merge without protection: the named check on main is waited for; red halts, missing is no pass', async (t) => {
  const unprotected = PROFILE.replace('commands:', 'merge: auto-unprotected\nrequired_checks: [ci]\ncommands:');
  const w = await published(t, unprotected);
  w.fake.protection = { protected: false, requiredChecks: [] };
  w.fake.checks.set(w.head, [{ name: 'ci' }]);
  const outcome = await merge(w.ctx, w.r, w.gh, w.input, 'b');
  assert.ok(outcome.merged);
  assert.deepEqual(outcome.unprotected, { rules: false });
  const frc = await openFr(w.ctx, '0001', w.r);
  // Nothing on main within post_merge_minutes: before FR 0019 it passed after the grace as "no
  // checks". A clock that moves with each pause, so the wait ends without real time.
  const clock = { t: Date.now() };
  Object.assign(w.ctx, { now: () => new Date(clock.t) });
  await assert.rejects(postMerge(w.ctx, frc, w.gh, outcome.sha, { sleep: async (ms) => void (clock.t += ms), pollSeconds: 30 }), /checks of the merge commit [0-9a-f]{7} ended without a result \(timeout\)/);
  w.fake.checks.set(outcome.sha, [{ name: 'ci', conclusion: 'failure' }]);
  const red = await postMerge(w.ctx, frc, w.gh, outcome.sha, quick);
  assert.equal(red.ok, false);
  assert.match(readHalt(w.r)?.reason ?? '', /stop condition 9: red on main after the merge: ci/);
});

test('post_merge: a check without result is Failed, not a halt', async (t) => {
  const w = await published(t);
  const outcome = await merge(w.ctx, w.r, w.gh, w.input, 'b');
  assert.ok(outcome.merged);
  w.fake.checks.set(outcome.sha, [{ name: 'quality', conclusion: 'timed_out' }]);
  await assert.rejects(postMerge(w.ctx, await openFr(w.ctx, '0001', w.r), w.gh, outcome.sha, quick), Failure);
  assert.equal(readHalt(w.r), undefined);
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
});

test('finish never removes a worktree with uncommitted changes, and finishes the FR all the same (FR 0058)', async (t) => {
  const w = await published(t);
  writeFileSync(join(w.frc.worktree, 'scratch.txt'), 'mine\n');
  const done = await finish(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.deepEqual(done.left, { worktree: { path: w.frc.worktree, changes: ['?? scratch.txt'] } });
  assert.ok(existsSync(join(w.frc.worktree, 'scratch.txt')));
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
});

test('FR 0058 R1: a worktree that stays keeps fr/<id> only while it has the branch checked out', async (t) => {
  const w = await published(t);
  const branch = () => w.repo.git.ok(['rev-parse', '--verify', '--quiet', 'refs/heads/fr/0001'], { cwd: w.repo.work });
  await w.repo.git.out(['checkout', '--quiet', '--detach'], { cwd: w.frc.worktree });
  writeFileSync(join(w.frc.worktree, 'scratch.txt'), 'mine\n');
  await finish(w.ctx, w.r, w.gh, w.profile, '0001');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.ok(existsSync(join(w.frc.worktree, 'scratch.txt')));
  assert.equal(await branch(), false);
});

test("FR 0058 R1: a worktree on the FR's own commit, or on a branch of the person's, leaves no branch behind", async (t) => {
  for (const args of [['--detach', 'HEAD~1'], ['-b', 'mine']]) {
    const w = await published(t);
    await w.repo.git.out(['checkout', '--quiet', ...args], { cwd: w.frc.worktree });
    if (args[1] === 'mine') await w.repo.git.out(['commit', '--quiet', '--allow-empty', '-m', 'docs: mine'], { cwd: w.frc.worktree });
    const done = await finish(w.ctx, w.r, w.gh, w.profile, '0001');
    assert.equal(done.kept, undefined);
    assert.equal(existsSync(w.frc.worktree), false);
    const fr = await w.repo.git.out(['for-each-ref', '--format=%(refname)', 'refs/heads/fr/', 'refs/heads/fr'], { cwd: w.repo.work });
    assert.equal(fr, '');
  }
});

export type { FrContext };
