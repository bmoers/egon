// The run against GitHub's own verdict (ruleset, code owners) and against unexpected errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { sayFailure } from '../core/run.ts';
import { readLastFailure } from '../core/runstate.ts';
import { readFrState } from '../core/state.ts';
import { testCtx } from './helpers/ctx.ts';
import { makeWorld, REVIEW_CLEAN } from './helpers/run-world.ts';

const merges = (w: Awaited<ReturnType<typeof makeWorld>>) => w.fake.calls.filter((c) => c.args[0] === 'pr' && c.args[1] === 'merge').length;

test('ruleset: reviewDecision empty, GitHub BLOCKED, a review requested: Waiting for Approval, no merge tried; after the approval the core merges', async (t) => {
  const w = await makeWorld(t);
  w.fake.newPr = { mergeStateStatus: 'BLOCKED', reviewRequests: ['owner'] };
  const first = await w.run();
  assert.equal(first.end, 'waiting_approval');
  assert.match(first.message, /a review is requested from owner/);
  assert.equal(merges(w), 0);
  assert.equal(readFrState(w.r, '0001')?.status, 'waiting_approval');
  const notice = w.channel.notices.find((n) => n.event === 'waiting_approval');
  assert.match(notice?.line ?? '', /a review is requested from owner/);

  w.fake.approve(1);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

test('ruleset: changes requested is Waiting for Approval, no fix round', async (t) => {
  const w = await makeWorld(t);
  w.fake.newPr = { mergeStateStatus: 'BLOCKED', latestReviews: [{ login: 'owner', state: 'CHANGES_REQUESTED' }] };
  const r = await w.run();
  assert.equal(r.end, 'waiting_approval');
  assert.match(r.message, /changes requested by owner/);
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  assert.equal(readFrState(w.r, '0001')?.fixRound, 0);
  assert.equal(merges(w), 0);
});

test('BLOCKED with green checks and no review asked for: Failed with a notice, nothing waits for what never comes', async (t) => {
  const w = await makeWorld(t);
  w.fake.newPr = { mergeStateStatus: 'BLOCKED' };
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /GitHub blocks the merge \(mergeStateStatus BLOCKED\) for a reason it does not name/);
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
  assert.ok(w.channel.notices.some((n) => n.event === 'failed' && n.fr === '0001' && /reason it does not name/.test(n.line)));
  assert.equal(merges(w), 0);
});

test('UNKNOWN: asked again a few seconds later, then merged', async (t) => {
  const w = await makeWorld(t);
  w.fake.newPr = { unknownViews: 3 };
  const before = w.clock.t;
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal(w.fake.prs[0]?.unknownViews, 0);
  assert.ok(w.clock.t - before >= 3_000, 'the gate waited before asking again');
});

test('UNKNOWN that never ends is never taken as fine: no merge', async (t) => {
  const w = await makeWorld(t);
  w.fake.newPr = { unknownViews: 1_000_000 };
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /200 steps/);
  assert.equal(merges(w), 0);
});

// Every step: an unexpected error reaches the channels before the run ends.
const STEPS: { step: string; gh?: (args: readonly string[]) => boolean; session?: 'build' | 'review' }[] = [
  { step: 'reserve', gh: (a) => a[3] === 'POST' && /git\/refs$/.test(a[4] ?? '') },
  { step: 'build session', session: 'build' },
  { step: 'review session', session: 'review' },
  { step: 'publish', gh: (a) => a[3] === 'POST' && /pulls$/.test(a[4] ?? '') },
  { step: 'CI', gh: (a) => a[3] === 'GET' && /check-runs/.test(a[4] ?? '') },
  { step: 'gate', gh: (a) => a[0] === 'pr' && a[1] === 'view' },
  { step: 'merge', gh: (a) => a[0] === 'pr' && a[1] === 'merge' },
  { step: 'finish', gh: (a) => a[3] === 'DELETE' && /git\/refs/.test(a[4] ?? '') },
];

for (const s of STEPS) {
  test(`an unexpected error in ${s.step} reaches the channels before the run ends`, async (t) => {
    const w = await makeWorld(t);
    if (s.gh) w.fake.failOn = s.gh;
    if (s.session) {
      w.script = async (c) => {
        if (c.kind === s.session) throw new Error(`injected failure in the ${s.session} session`);
        if (c.kind === 'review') return REVIEW_CLEAN;
        await w.build(c.cwd);
        return { status: 'done', summary: 'a' };
      };
    }
    let ended: string;
    try {
      ended = (await w.run()).end;
    } catch (error) {
      ended = `threw: ${(error as Error).message}`;
    }
    const failed = w.channel.notices.filter((n) => n.event === 'failed');
    assert.ok(failed.length > 0, `no failed notice; the run ended with ${ended}`);
    assert.equal(failed.at(-1)?.fr, '0001');
    assert.match(failed.at(-1)?.line ?? '', /injected failure/);
  });
}

test('an unexpected end is kept, egon status shows it until a run gets past it; autonomous, the same one is said once', async (t) => {
  const w = await makeWorld(t);
  w.fake.failOn = (a) => a[3] === 'POST' && /git\/refs$/.test(a[4] ?? '');
  for (let i = 0; i < 2; i += 1) await w.run().catch(() => undefined);
  // Attended, a person started each run: each says it.
  assert.equal(w.channel.notices.filter((n) => n.event === 'failed').length, 2);
  // Autonomous, launchd starts it again every few minutes: the same end once, a new one again.
  const same = { fr: '0001', message: 'git clone …: dubious ownership' };
  assert.equal(sayFailure(true, same, same), false);
  assert.equal(sayFailure(true, undefined, same), true);
  assert.equal(sayFailure(true, same, { ...same, message: 'something else' }), true);
  assert.equal(sayFailure(true, same, { message: same.message }), true, 'another FR, or none');
  assert.equal(sayFailure(false, same, same), true);
  const last = readLastFailure(w.r);
  assert.equal(last?.fr, '0001');
  assert.match(last?.message ?? '', /injected failure/);
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  await main(['status'], ctx);
  assert.match(ctx.captured.stdout.join('\n'), /^last run ended at .* \(FR 0001\) on an unexpected error: .*injected failure/m);

  // A file that cannot be read is said; status still shows the rest.
  writeFileSync(join(w.r.stateDir, 'last-failure.json'), '{ cut off');
  const broken = testCtx({ cwd: w.repo.work, env: w.repo.env });
  await main(['status'], broken);
  assert.match(broken.captured.stdout.join('\n'), /^last failure: the last failure in .* cannot be read/m);
  assert.match(broken.captured.stdout.join('\n'), /^halt: none$/m);

  // A run that gets past it ends on its own: the last failure is over.
  w.fake.failOn = undefined;
  await w.run();
  assert.equal(readLastFailure(w.r), undefined);
});

const CODE_OWNERS = (dismiss: boolean) => [{ type: 'pull_request', parameters: { require_code_owner_review: true, dismiss_stale_reviews_on_push: dismiss } }];

test('a push dismissed the approval: Waiting for Approval with a notice, never Failed; egon asks the reviewer again; after the new approval the next run merges', async (t) => {
  const w = await makeWorld(t);
  w.fake.rules = CODE_OWNERS(true);
  w.fake.newPr = { mergeStateStatus: 'BLOCKED', latestReviews: [{ login: 'owner', state: 'DISMISSED' }] };
  const r = await w.run();
  assert.equal(r.end, 'waiting_approval');
  assert.match(r.message, /a push dismissed the approval of owner; a review is requested from owner/);
  assert.ok(w.fake.restCalls().includes('POST repos/o/r/pulls/1/requested_reviewers'));
  assert.deepEqual(w.fake.prs[0]?.reviewRequests, ['owner']);
  assert.ok(w.channel.notices.some((n) => n.event === 'waiting_approval' && /dismissed the approval of owner/.test(n.line)));
  assert.equal(merges(w), 0);

  w.fake.approve(1);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

test('GitHub asked the code owner again itself: egon does not ask a second time', async (t) => {
  const w = await makeWorld(t);
  w.fake.rules = CODE_OWNERS(true);
  w.fake.newPr = { mergeStateStatus: 'BLOCKED', latestReviews: [{ login: 'owner', state: 'DISMISSED' }], reviewRequests: ['owner'] };
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.ok(!w.fake.restCalls().some((c) => c.includes('requested_reviewers')));
});

test('a code owner review that survives a push: run refuses merge: auto, a person merges', async (t) => {
  const w = await makeWorld(t);
  w.fake.rules = CODE_OWNERS(false);
  const r = await w.run();
  assert.equal(r.end, 'waiting_approval');
  assert.match(r.message, /keeps approvals after a push \(dismiss_stale_reviews_on_push is off\)/);
  assert.equal(merges(w), 0);
});
