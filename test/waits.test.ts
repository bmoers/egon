// A pull request that waits for a person says whether it needs an approval or a merge (FR 0053).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ConsoleChannel, type Notice } from '../core/channels.ts';
import { main } from '../core/cli.ts';
import { report } from '../core/commands/implement.ts';
import { decideClosed } from '../core/commands/resume.ts';
import { follow } from '../core/commands/watch.ts';
import { dashboardPage } from '../core/dashboard.ts';
import { EXIT } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { LocalChannel } from '../core/local-channel.ts';
import { locateRepo, type Repo } from '../core/repo.ts';
import { initialFrState, readFrState, updateFrState, waitStep, writeFrState, type FrState } from '../core/state.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { makeWorld, VERIFY, type World } from './helpers/run-world.ts';

const PR = 'https://github.test/o/r/pull/1';
const MANUAL = profileText(`${VERIFY}\nmerge: manual`);
const CHECKLIST = { 'docs/features/ready/0001-a-small-feature.md': frText().replace('## Owner checklist\n\nNone.\n', '## Owner checklist\n\nBefore the merge: set the secret.\n') };

/** The one notice of a wait among those the run sent. */
function waiting(w: World): Notice {
  const [notice, ...more] = w.channel.notices.filter((n) => n.event === 'waiting_approval');
  assert.ok(notice);
  assert.equal(more.length, 0);
  return notice;
}

/** A run that watches for one pause. */
const watchOnce = (w: World) => {
  let pauses = 0;
  return w.run(undefined, {
    once: false,
    sleep: async (ms) => {
      w.clock.t += ms;
      if (ms === 120_000) pauses += 1;
    },
    stopWatching: () => pauses > 0,
  });
};

const STOP = async () => ({ status: 'stop', stop: { condition: '4', evidence: 'needs left-pad', needed: 'Name it in new_dependencies.' } });

test('FR 0053 R1.1: an owner checklist waits for the merge, and the next step does not speak of an approval', async (t) => {
  const w = await makeWorld(t, { frs: CHECKLIST });
  assert.equal((await watchOnce(w)).end, 'waiting_approval');
  const n = waiting(w);
  assert.equal(n.needs, 'merge');
  assert.ok(n.next.includes(PR), n.next);
  assert.match(n.next, /a person merges it; egon is watching and continues after the merge$/);
  assert.doesNotMatch(n.next, /approval/);
  assert.equal(readFrState(w.r, '0001')?.needs, 'merge');
});

test('FR 0053 R1.2: merge: manual with --once: start egon run again after the merge', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  const r = await w.run();
  assert.equal(r.end, 'waiting_approval');
  assert.equal(r.needs, 'merge');
  const n = waiting(w);
  assert.equal(n.needs, 'merge');
  assert.ok(n.next.includes(PR), n.next);
  assert.match(n.next, /after the merge, start egon run again$/);
  assert.doesNotMatch(n.next, /approval/);
  // Once it is merged, the FR needs nobody any more.
  await w.mergeByHand(1);
  await w.run();
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(readFrState(w.r, '0001')?.needs, undefined);
});

test('FR 0053 R1.3: a pending code owner review alone waits for the approval', async (t) => {
  const w = await makeWorld(t);
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  assert.equal((await watchOnce(w)).end, 'waiting_approval');
  const n = waiting(w);
  assert.equal(n.needs, 'approval');
  assert.ok(n.next.includes(PR), n.next);
  assert.match(n.next, /egon is watching and continues after the approval$/);
  assert.equal(readFrState(w.r, '0001')?.needs, 'approval');
});

test('FR 0053 R1.4: a pending review and an owner checklist: approve, then merge, at the first look', async (t) => {
  const w = await makeWorld(t, { frs: CHECKLIST });
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  await watchOnce(w);
  const n = waiting(w);
  assert.equal(n.needs, 'merge');
  assert.match(n.next, /approve it, then merge it; egon is watching and continues after the merge$/);
  // Why the merge is a person's is said beside the review.
  assert.match(n.line, /a review by a code owner is pending; the FR has an owner checklist/);
});

test('FR 0053 R1.5: a blocking pull request needs an approval or a merge by the same rule', async (t) => {
  const review = await makeWorld(t);
  review.script = STOP;
  review.fake.newPrReview = 'REVIEW_REQUIRED';
  assert.equal((await review.run()).end, 'waiting_approval');
  assert.equal(waiting(review).needs, 'approval');
  assert.match(waiting(review).next, /after the approval, start egon run again$/);
  assert.equal(waiting(review).link, PR);
  assert.equal(readFrState(review.r, '0001')?.status, 'blocked');
  assert.equal(readFrState(review.r, '0001')?.needs, 'approval');

  const manual = await makeWorld(t, { profile: MANUAL });
  manual.script = STOP;
  assert.equal((await manual.run()).end, 'waiting_approval');
  assert.equal(waiting(manual).needs, 'merge');
  assert.match(waiting(manual).next, /after the merge, start egon run again$/);
  assert.equal(readFrState(manual.r, '0001')?.needs, 'merge');
  const ctx = testCtx({ cwd: manual.repo.work, env: manual.repo.env });
  assert.equal(await main(['status'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.join('\n'), /next: merge the blocking pull request \(https:\/\/github\.test\/o\/r\/pull\/1\); egon run goes on after it$/m);
});

test('FR 0053 R1.5: a blocking pull request GitHub still computes needs nobody: the run looks again and merges it', async (t) => {
  const w = await makeWorld(t);
  w.script = STOP;
  // More views than one gate asks for: its first answer is wait_checks.
  w.fake.newPr = { unknownViews: 8 };
  await w.run();
  assert.equal(w.fake.prs[0]?.unknownViews, 0);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.deepEqual(w.channel.notices.filter((n) => n.event === 'waiting_approval'), []);
});

test('FR 0053 R1.5: a blocking pull request GitHub never computes ends the looks after ci_minutes, without a need', async (t) => {
  const w = await makeWorld(t);
  w.script = STOP;
  w.fake.newPr = { unknownViews: 1_000_000 };
  const before = w.clock.t;
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /wait_checks: GitHub has not computed mergeability yet/);
  assert.ok(w.clock.t - before < 2 * 60 * 60_000, 'bounded by limits.ci_minutes');
  assert.deepEqual(w.channel.notices.filter((n) => n.event === 'waiting_approval'), []);
  assert.equal(w.channel.notices.at(-1)?.event, 'failed');
  assert.equal(readFrState(w.r, '0001')?.status, 'blocked');
  assert.equal(readFrState(w.r, '0001')?.needs, undefined);
});

test('FR 0053 R1: in conversation, finish comes next, after the approval or after the merge', () => {
  for (const [lang, approval, merge] of [['en', 'after the approval', 'after the merge'], ['de', 'nach der Freigabe', 'nach dem Merge']] as const) {
    const m = MESSAGES[lang];
    for (const [text, after] of [[m.afterApproval(PR, false, '0002'), approval], [m.afterMerge(PR, false, '0002'), merge], [m.afterApprovalAndMerge(PR, false, '0002'), merge]] as const) {
      assert.ok(text.startsWith(PR) && text.includes(after), text);
      assert.match(text, /egon implement finish 0002$/);
    }
    assert.doesNotMatch(m.afterMerge(PR, true), /approval|Freigabe/i);
  }
});

const waits = (needs?: FrState['needs'], id = '0004', n = 7): FrState => ({
  ...initialFrState({ id, base: 'main', baseSha: 'a'.repeat(40), worktree: '/w', startedAt: '2026-12-02T09:00:00Z' }),
  stage: 'review',
  status: 'waiting_approval',
  pr: { number: n, url: `https://github.com/o/r/pull/${n}` },
  ...(needs ? { needs } : {}),
});

/** The page with one FR's card and one notice, while the run watches. */
function page(state: FrState, needs: Notice['needs']): string {
  const notice: Notice = { event: 'waiting_approval', fr: '0004', line: 'merge: manual', next: 'x', ...(needs ? { needs } : {}) };
  return dashboardPage(
    {
      repo: 'o/r',
      questions: [],
      frs: [{ state }],
      notices: [{ at: '2026-12-02T09:30:00Z', notice }],
      watch: { since: '2026-12-02T09:58:00Z', next: '2026-12-02T10:00:00Z', end: 'waiting_approval', message: 'x' },
      look: true,
      formKey: 'k',
      version: '0',
      host: '127.0.0.1:1',
      startedAt: '2026-12-02T09:00:00Z',
      now: new Date('2026-12-02T10:00:00Z'),
      mark: '<svg></svg>',
    },
    MESSAGES.en,
  );
}
const looks = (html: string) => html.match(/action="\/look"/g)?.length;

test('FR 0053 R1.6: the page and the desktop notification name a merge', async (t) => {
  const html = page(waits('merge'), 'merge');
  assert.match(html, /<span class="notice__kind">Needs merge<\/span>/);
  assert.match(html, /<span class="badge tone-waiting-approval badge--solid">.*Waiting for merge<\/span>/);
  assert.equal(looks(html), 2, 'the banner and the card');
  assert.doesNotMatch(html, /approval</);

  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const { runner, calls } = fakeRunner(async () => result(''));
  for (const [m, text] of [[MESSAGES.en, 'FR 0004: waiting for merge'], [MESSAGES.de, 'FR 0004: wartet auf Merge']] as const) {
    const local = new LocalChannel(ctx, await locateRepo(ctx), { notify: 'osascript', runner, notifyM: m });
    await local.start();
    t.after(() => local.close());
    await local.notify({ event: 'waiting_approval', fr: '0004', line: 'x', next: 'y', needs: 'merge' });
    assert.equal(calls.at(-1)?.args.at(-1), text);
  }
});

test('FR 0053 R1.6: the page of a later run still says what an earlier notice needed', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  await w.run();
  const { runner } = fakeRunner(async () => result(''));
  const local = new LocalChannel(w.ctx, w.r, { notify: 'off', runner });
  const key = await local.start();
  t.after(() => local.close());
  const cookie = (await fetch(key, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0] ?? '';
  const html = await (await fetch(local.pageUrl(), { headers: { cookie } })).text();
  assert.match(html, /<span class="notice__kind">Needs merge<\/span>/);
});

/** A repository whose run state holds these FRs. */
async function withStates(t: TestContext, ...states: FrState[]): Promise<{ readonly r: Repo; readonly ctx: ReturnType<typeof testCtx> }> {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  for (const s of states) writeFrState(r, s);
  return { r, ctx };
}

test('FR 0053 R1.7: a wait recorded by an earlier release is shown as an approval, and no command fails', async (t) => {
  const html = page(waits(), undefined);
  assert.match(html, /Waiting for approval<\/span>/);
  assert.match(html, /<span class="notice__kind">Needs approval<\/span>/);
  assert.equal(looks(html), 2);
  const { ctx } = await withStates(t, waits());
  assert.equal(await main(['status'], ctx), EXIT.ok);
  assert.equal(await main(['watch', '0004'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.join('\n'), /next: approve the pull request/);
});

test('FR 0053 R1: what is needed goes with the wait', async (t) => {
  const { r } = await withStates(t, waits('merge'));
  assert.equal(updateFrState(r, '0004', (s) => ({ ...s, status: 'running' }), new Date()).needs, undefined);
});

test('FR 0053 R1.8: blocked outside a run, the FR drops what its own pull request needed', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  const gh = new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);
  /** Closes the last PR by hand, blocks the FR, and reads what the commands say before any run. */
  const blockByHand = async (): Promise<void> => {
    const pr = w.fake.prs.at(-1);
    assert.ok(pr);
    pr.state = 'CLOSED';
    await decideClosed(w.ctx, w.r, '0001', 'block', gh);
    const state = readFrState(w.r, '0001');
    assert.equal(state?.status, 'blocked');
    assert.equal(state?.needs, undefined);
    const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
    assert.equal(await main(['status'], ctx), EXIT.ok);
    await follow(ctx, w.r, '0001', { sleep: async () => undefined });
    const out = ctx.captured.stdout.join('\n');
    assert.match(out, /^FR 0001: \w+ \/ blocked$/m);
    assert.doesNotMatch(out, /(approve|merge) the/);
  };
  await w.run();
  assert.equal(readFrState(w.r, '0001')?.needs, 'merge');
  await blockByHand();
  // A run looks at the blocking pull request, a person closes that one too and blocks again.
  await w.run();
  assert.equal(readFrState(w.r, '0001')?.needs, 'merge', 'the blocking pull request has its own');
  await w.fake.git.out(['branch', '-D', 'fr/0001-block'], { cwd: w.repo.origin });
  await blockByHand();
});

test('FR 0053 R2.1, R2.2: the terminal prints waiting_approval or waiting_merge, in English', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  w.repo.write({ '.claude/egon.local.md': '---\nlanguage: de\n---\n' });
  w.channels.push(new ConsoleChannel(w.ctx));
  await w.run();
  assert.match(w.ctx.captured.stdout.join('\n'), /^\[waiting_merge\] FR 0001: merge: manual in the profile; a person merges\n {2}next: \S+; a person merges it; after the merge, start egon run again$/m);

  const v = await makeWorld(t);
  v.repo.write({ '.claude/egon.local.md': '---\nlanguage: de\n---\n' });
  v.fake.newPrReview = 'REVIEW_REQUIRED';
  v.channels.push(new ConsoleChannel(v.ctx));
  await v.run();
  assert.match(v.ctx.captured.stdout.join('\n'), /^\[waiting_approval\] FR 0001: a review by a code owner is pending\n {2}next: \S+; after the approval, start egon run again$/m);
});

test('FR 0053 R4.1: status says to merge the one and to approve the other, and that egon run goes on', async (t) => {
  const { ctx } = await withStates(t, waits('merge', '0004', 7), waits('approval', '0005', 8));
  assert.equal(await main(['status'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /^FR 0004: [^\n]+\n {2}next: merge the pull request \(https:\/\/github\.com\/o\/r\/pull\/7\); egon run goes on after it$/m);
  assert.match(out, /^FR 0005: [^\n]+\n {2}next: approve the pull request \(https:\/\/github\.com\/o\/r\/pull\/8\); egon run goes on after it$/m);
});

test('FR 0053 R4.2: watch of an FR that waits for a merge ends with the merge and the link', async (t) => {
  const { r, ctx } = await withStates(t, waits('merge'));
  await follow(ctx, r, '0004', { sleep: async () => undefined });
  assert.equal(ctx.captured.stdout.at(-1), 'FR 0004 waits: merge the pull request (https://github.com/o/r/pull/7); egon run goes on after it');
});

test('FR 0053 R4: implement finish that ends at a wait names the merge or the approval, with the link', () => {
  const ctx = testCtx({});
  assert.equal(report(ctx, '0004', waits('merge'), { end: 'waiting_approval', message: 'merge: manual', waits: false }), EXIT.ok);
  assert.equal(report(ctx, '0004', waits('approval'), { end: 'waiting_approval', message: 'a review is pending', waits: false }), EXIT.ok);
  assert.deepEqual(ctx.captured.stdout, [
    "FR 0004 waits for a person's merge: merge: manual (https://github.com/o/r/pull/7). Call egon implement finish 0004 again after the merge.",
    'FR 0004 waits for an approval: a review is pending (https://github.com/o/r/pull/7). Call egon implement finish 0004 again after the approval.',
  ]);
});

test('FR 0053 R4: in conversation status names finish too, but not for a blocking pull request', () => {
  const s: FrState = { ...waits('merge'), conversation: { by: 'owner', at: '2026-12-02T09:00:00Z', path: 'docs/features/ready/0004-x.md' } };
  assert.match(waitStep(s, { needs: 'merge', blocking: false }), /egon run goes on after it, or in the conversation egon implement finish 0004$/);
  assert.match(waitStep(s, { needs: 'merge', blocking: true }), /^merge the blocking pull request; egon run goes on after it$/);
});
