// A question about an FR ends when a person merges or closes the FR's pull request on GitHub
// (FR 0049; ADR-008 §2.1), and an FR a person merged by hand is let go or finished (ADR-005 §2.2).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { MESSAGES } from '../core/i18n.ts';
import { readFrState } from '../core/state.ts';
import { testCtx } from './helpers/ctx.ts';
import { readEvents } from './helpers/events.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeWorld, REVIEW_CLEAN, VERIFY, type World, type WorldOptions } from './helpers/run-world.ts';

const RED = { name: 'quality', conclusion: 'failure', id: 7, run: 4711 };
const GREEN = { name: 'quality', id: 8, run: 4711 };
const O = MESSAGES.en.ci.options;
const QUESTION = { status: 'question', question: { text: 'Which pool?', context: 'R1', options: ['a', 'b'] } };

/** A world whose CI is red without a log, so the core asks about it after the first push. */
async function askingWorld(t: TestContext, options: WorldOptions = {}): Promise<World> {
  const w = await makeWorld(t, options);
  w.fake.defaultChecks = [RED];
  w.script = async (s) => (s.kind === 'review' ? REVIEW_CLEAN : (await w.build(s.cwd), { status: 'done', summary: 'a' }));
  return w;
}

/** The pauses of the wait: `act` runs once, in the first one after the question went out. */
function whileWaiting(w: World, act: () => Promise<void> | void): { sleep: (ms: number) => Promise<void> } {
  let done = false;
  return {
    sleep: async (ms) => {
      w.clock.t += ms;
      if (done || w.channel.asked.length === 0) return;
      done = true;
      await act();
    },
  };
}

/** A person merges PR 1, and the base is green after it. */
async function merge(w: World): Promise<void> {
  await w.mergeByHand(1);
  w.fake.defaultChecks = [GREEN];
}

function close(w: World): void {
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.state = 'CLOSED';
}

async function statusText(w: World): Promise<string> {
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], ctx), EXIT.ok);
  return ctx.captured.stdout.join('\n');
}

/** The run is stopped while it waits: the question stays open in the run state. */
async function stopWhileWaiting(w: World): Promise<void> {
  w.channel.answer = () => {
    throw new Error('the run was stopped');
  };
  await assert.rejects(w.run(), /the run was stopped/);
  w.channel.answer = undefined;
  assert.match(await statusText(w), /question since /);
}

test('R1.1: merged while egon waits: the same run checks after the merge and finishes, and the channel is told once', async (t) => {
  const w = await askingWorld(t);
  assert.equal((await w.run(undefined, whileWaiting(w, () => merge(w)))).end, 'idle');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(state?.postMerged?.ok, true);
  assert.equal(state?.granted, undefined, 'nothing granted');
  assert.equal(state?.fixRound, 0);
  assert.equal(w.channel.asked.length, 1);
  assert.equal(state?.questions[0]?.answer, undefined);
  assert.equal(state?.questions[0]?.ended?.why, 'merged');
  assert.ok(Date.parse(state?.questions[0]?.ended?.at ?? '') > Date.parse(state?.questions[0]?.askedAt ?? ''));
  assert.deepEqual(w.channel.closed, [{ fr: '0001', by: 'GitHub', text: 'The pull request was merged.' }]);
  assert.ok(w.channel.events().includes('merged'));
  assert.ok(!w.channel.events().includes('stopped'));
  assert.equal(w.fake.prs.length, 1, 'no blocking PR');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  assert.ok(readEvents(w.r).some((e) => e.event === 'question-ended' && e.fr === '0001'));
});

test('R1.1: a merge seen after the deadline has passed is no stop 11', async (t) => {
  const w = await askingWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  answer_hours: 1`) });
  const waiting = whileWaiting(w, async () => {
    w.clock.t += 2 * 3_600_000;
    await merge(w);
  });
  assert.equal((await w.run(undefined, waiting)).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.ok(!w.channel.events().includes('stopped'));
});

test('R1.2: closed while egon waits: the run ends at the FR with the two ways, nothing is blocked, no open question', async (t) => {
  const w = await askingWorld(t);
  const r = await w.run(undefined, whileWaiting(w, () => close(w)));
  assert.deepEqual(r, { end: 'closed', message: 'PR #1 was closed without a merge' });
  const notice = w.channel.notices.at(-1);
  assert.equal(notice?.line, 'PR #1 was closed without a merge');
  assert.match(notice?.next ?? '', /egon resume 0001 --rebuild/);
  assert.match(notice?.next ?? '', /egon resume 0001 --block/);
  assert.equal(w.fake.prs.length, 1, 'no blocking PR');
  assert.ok(!w.channel.events().includes('stopped'));
  assert.deepEqual(w.channel.closed, [{ fr: '0001', by: 'GitHub', text: 'The pull request was closed without a merge.' }]);
  assert.equal(readFrState(w.r, '0001')?.questions[0]?.ended?.why, 'closed');
  const status = await statusText(w);
  assert.match(status, /^FR 0001: /m);
  assert.doesNotMatch(status, /question since|waiting_input/);
});

test("R1.3: a session's question ends by the merge too: the session is not resumed, the FR is complete", async (t) => {
  const w = await makeWorld(t);
  w.fake.defaultChecks = [RED];
  w.fake.jobLogs.set(7, 'not ok 1 - T1');
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    if (builds > 1) return QUESTION;
    await w.build(s.cwd);
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run(undefined, whileWaiting(w, () => merge(w)))).end, 'idle');
  assert.equal(w.channel.asked[0]?.text, 'Which pool?');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review', 'build'], 'not resumed');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(state?.questions[0]?.ended?.why, 'merged');
});

test('R1.4: merged between two runs: the next run waits for no answer, finishes the FR and ends the question', async (t) => {
  const w = await askingWorld(t);
  await stopWhileWaiting(w);
  await merge(w);
  let polls = 0;
  w.channel.answer = () => {
    polls += 1;
    return undefined;
  };
  assert.equal((await w.run()).end, 'idle');
  assert.equal(polls, 0, 'no wait for an answer');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(state?.questions[0]?.ended?.why, 'merged');
  assert.deepEqual(w.channel.closed.map((c) => c.by), ['GitHub']);
});

test('R1.5: a look GitHub does not answer changes nothing: the answer of the next poll is taken and carried out', async (t) => {
  const w = await askingWorld(t);
  let polls = 0;
  let failed = 0;
  w.fake.failOn = (args) => {
    if (polls !== 1 || args[0] !== 'pr' || args[1] !== 'view') return false;
    failed += 1;
    return true;
  };
  w.channel.answer = () => {
    polls += 1;
    return polls === 1 ? undefined : { text: O.block, sender: 'boris', at: '2026-12-01T10:00:00Z' };
  };
  await w.run();
  assert.equal(failed, 1, 'one look failed');
  assert.equal(polls, 2);
  const events = readEvents(w.r);
  assert.ok(events.some((e) => e.event === 'ci-answer' && e.detail === 'block'));
  assert.ok(w.channel.events().includes('stopped'), 'it does what the answer says');
  assert.deepEqual(w.channel.closed, []);
});

test('R1.5: a look that fails after the deadline is no stop 11: egon looks again, sees the merge and finishes the FR', async (t) => {
  const w = await askingWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  answer_hours: 1`) });
  let failures = 0;
  const waiting = whileWaiting(w, async () => {
    w.clock.t += 2 * 3_600_000;
    await merge(w);
    failures = 2;
  });
  w.fake.failOn = (args) => args[0] === 'pr' && args[1] === 'view' && failures > 0 && (failures -= 1) >= 0;
  assert.equal((await w.run(undefined, waiting)).end, 'idle');
  assert.equal(failures, 0, 'both looks failed');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(readFrState(w.r, '0001')?.questions[0]?.ended?.why, 'merged');
  assert.ok(!w.channel.events().includes('stopped'));
  assert.equal(w.fake.prs.length, 1, 'no blocking PR');
  assert.equal(readEvents(w.r).filter((e) => e.event === 'pr-look-failed').length, 1, 'logged once for the row');
});

test('R1.5: the pull request seen open after the deadline, once GitHub answers again, is stop 11 as before', async (t) => {
  const w = await askingWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  answer_hours: 1`) });
  let failures = 0;
  const waiting = whileWaiting(w, () => {
    w.clock.t += 2 * 3_600_000;
    failures = 1;
  });
  w.fake.failOn = (args) => args[0] === 'pr' && args[1] === 'view' && failures > 0 && (failures -= 1) >= 0;
  await w.run(undefined, waiting);
  assert.equal(failures, 0);
  assert.ok(w.channel.events().includes('stopped'));
  assert.equal(w.fake.prs[0]?.state, 'CLOSED');
  assert.deepEqual(w.channel.closed, []);
});

test('R2.1: done by hand: the FR is let go, its question closed with its pull request, and the run takes the next FR', async (t) => {
  const w = await askingWorld(t, {
    frs: {
      'docs/features/ready/0001-a-small-feature.md': frText(),
      'docs/features/ready/0002-another.md': frText({ id: '0002', dependsOn: '["0001"]' }),
    },
  });
  await stopWhileWaiting(w);
  close(w);
  await w.pushToBase({ 'docs/features/done/0001-a-small-feature.md': frText(), 'src/b.ts': 'export const b = 1;\n' }, 'feat: by hand');
  await w.repo.git.out(['rm', '--quiet', 'docs/features/ready/0001-a-small-feature.md'], { cwd: w.repo.work });
  await w.repo.commit('chore: done by hand');
  await w.repo.push();
  w.fake.defaultChecks = [GREEN];
  assert.equal((await w.run()).end, 'idle');
  const kept = readdirSync(join(w.r.stateDir, 'fr')).find((d) => d.startsWith('0001-'));
  assert.ok(kept, 'the run state is kept');
  const line = w.channel.notices.find((n) => n.event === 'info' && n.fr === '0001')?.line ?? '';
  assert.ok(line.includes(kept), `says where: ${line}`);
  assert.deepEqual(w.channel.closed, [{ fr: '0001', by: 'GitHub', text: 'The pull request was closed without a merge.' }]);
  assert.equal(readFrState(w.r, '0002')?.status, 'complete');
});

test('R2.2: the pull request merged by a person: finished as merged, not released', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.mergeByHand(1);
  assert.equal((await w.run()).end, 'idle');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(state?.postMerged?.ok, true);
  assert.match(w.channel.notices.find((n) => n.event === 'merged')?.line ?? '', /^FR 0001 is merged \([0-9a-f]{7}\)$/);
  assert.ok(!w.channel.notices.some((n) => n.event === 'info' && n.fr === '0001'), 'not said to be released');
});
