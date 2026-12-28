// The same unexpected end three times in a row makes its FR Failed (FR 0058): it waits for a
// person instead of being started again for hours.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { clearHalt, setHalt } from '../core/runstate.ts';
import { readFrState } from '../core/state.ts';
import { autonomousWorld } from './helpers/autonomous-world.ts';
import { profileText } from './helpers/fr.ts';
import { originAway } from './helpers/repo.ts';
import { makeWorld, VERIFY, type World } from './helpers/run-world.ts';

type Gh = (args: readonly string[]) => boolean;
const checks: Gh = (a) => a[3] === 'GET' && /check-runs/.test(a[4] ?? '');
const pulls: Gh = (a) => a[0] === 'pr' && a[1] === 'view';
const refs: Gh = (a) => a[3] === 'POST' && /git\/refs$/.test(a[4] ?? '');

/** `times` runs, each ending with the injected error. */
async function ends(w: World, times: number, on: Gh): Promise<void> {
  w.fake.failOn = on;
  for (let i = 0; i < times; i += 1) await assert.rejects(w.run(), /injected failure/);
  w.fake.failOn = undefined;
}

const statusOf = (w: World) => readFrState(w.r, '0001')?.status;
const failedNotices = (w: World) => w.channel.notices.filter((n) => n.event === 'failed');

test('FR 0058 R4.1, R4.2: autonomous, the third same end makes the FR Failed; the next start waits for the person and lives on', async (t) => {
  const { w } = await autonomousWorld(t);
  await ends(w, 2, checks);
  assert.equal(failedNotices(w).length, 1, 'said once so far');
  assert.equal(statusOf(w), 'running');
  await ends(w, 1, checks);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'failed');
  assert.match(state?.failure?.message ?? '', /^fake gh: injected failure in api .*$/);
  assert.equal(failedNotices(w).length, 2);
  assert.equal(failedNotices(w)[1]?.fr, '0001');
  assert.ok(failedNotices(w)[1]?.line.includes(state?.failure?.message ?? '?'));
  assert.match(failedNotices(w)[1]?.next ?? '', /egon host do resume 0001/);

  const calls = w.fake.calls.length;
  let reached = false;
  w.fake.failOn = (a) => {
    reached ||= checks(a);
    return checks(a);
  };
  let looks = 0;
  const r = await w.run(undefined, { once: false, stopWatching: () => ++looks >= 3 });
  assert.equal(r.end, 'refused');
  assert.equal(looks, 3, 'it waited and looked again until the test stopped it');
  assert.equal(reached, false);
  assert.equal(w.fake.calls.length, calls);
  const waiting = w.channel.notices.filter((n) => n.event === 'waiting');
  assert.deepEqual(waiting.map((n) => n.waiting), [{ for: 'failed_frs', frs: ['0001'] }]);
});

test('FR 0058 R4.1, R4.5: attended too, with egon resume; after it the count starts at zero', async (t) => {
  const w = await makeWorld(t);
  await ends(w, 3, checks);
  assert.equal(statusOf(w), 'failed');
  assert.equal(failedNotices(w).length, 3, 'one per end');
  assert.match(failedNotices(w)[2]?.next ?? '', /egon resume 0001/);
  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  await ends(w, 2, checks);
  assert.equal(statusOf(w), 'running', 'the first and the second after the resume');
  await ends(w, 1, checks);
  assert.equal(statusOf(w), 'failed');
});

test('FR 0058 R4.3: after the first and the second end the next start works on the FR again', async (t) => {
  const w = await makeWorld(t);
  await ends(w, 1, checks);
  assert.equal(statusOf(w), 'running');
  await ends(w, 1, checks);
  assert.equal(statusOf(w), 'running');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(statusOf(w), 'complete');
});

test('FR 0058 R4.4: another error in between starts the count anew', async (t) => {
  const w = await makeWorld(t);
  await ends(w, 2, checks);
  await ends(w, 1, pulls);
  assert.equal(statusOf(w), 'running');
  await ends(w, 2, checks);
  assert.equal(statusOf(w), 'running');
});

test('FR 0058 R4: a run in between that ends in another way starts the count anew', async (t) => {
  const w = await makeWorld(t);
  await ends(w, 2, checks);
  setHalt(w.r, { fr: '0009', reason: 'stop condition 9: red on main', at: '2026-12-01T08:00:00.000Z' });
  assert.equal((await w.run()).end, 'refused');
  clearHalt(w.r);
  await ends(w, 2, checks);
  assert.equal(statusOf(w), 'running');
});

test('FR 0058 R4.6: without an FR nothing is counted: the fourth start runs as the first did', async (t) => {
  const w = await makeWorld(t);
  const back = originAway(w.repo);
  for (let i = 0; i < 3; i += 1) await assert.rejects(w.run(), /origin/);
  assert.equal(readFrState(w.r, '0001'), undefined);
  assert.ok(failedNotices(w).every((n) => n.fr === undefined));
  await assert.rejects(w.run(), /origin/);
  back();
  assert.equal((await w.run()).end, 'idle');
  assert.equal(statusOf(w), 'complete');
});

test('FR 0058 R4: an FR egon could not even reserve is Failed too, and after egon resume it is taken anew', async (t) => {
  const w = await makeWorld(t);
  await ends(w, 2, refs);
  assert.equal(readFrState(w.r, '0001'), undefined);
  await ends(w, 1, refs);
  assert.equal(statusOf(w), 'failed');
  assert.match(failedNotices(w).at(-1)?.next ?? '', /egon resume 0001/);
  assert.equal((await w.run()).end, 'refused');
  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(statusOf(w), 'complete');
});

test('FR 0058 R4: a blocked FR whose blocking PR keeps failing is blocked again after egon resume', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  w.script = () => ({ status: 'stop', stop: { condition: '4', evidence: 'needs left-pad', needed: 'Name it in new_dependencies.' } });
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.equal(statusOf(w), 'blocked');
  await ends(w, 3, pulls);
  assert.equal(statusOf(w), 'failed');
  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  assert.equal(statusOf(w), 'blocked');
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.equal(readFrState(w.r, '0001')?.needs, 'merge');
});
