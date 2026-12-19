// Overlap of `touches` across instances, and a reservation left behind (ADR-013 §2.6, §2.7;
// FR 0028): an instance waits with an FR that overlaps one built elsewhere, and names a
// reservation nobody seems to work on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../core/cli.ts';
import { leftBehind } from '../core/elsewhere.ts';
import { EXIT } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { overlapNote, overlapsElsewhere, queueView } from '../core/queue.ts';
import { reservationMessage } from '../core/reservation.ts';
import { loadBaseProfile, remoteFrBranches } from '../core/repo.ts';
import { readElsewhere, setElsewhere, withLock } from '../core/runstate.ts';
import { readFrState } from '../core/state.ts';
import { startConversation } from '../core/steps/implement.ts';
import { doneAt } from '../core/steps/release.ts';
import { loadFrSet } from '../core/store.ts';
import { overlap } from '../core/touches.ts';
import { testCtx } from './helpers/ctx.ts';
import { readEvents } from './helpers/events.ts';
import { frText } from './helpers/fr.ts';
import { makeWorld, type World } from './helpers/run-world.ts';

const READY = (id: string) => `docs/features/ready/${id}-a-small-feature.md`;
const HOUR = 60 * 60 * 1000;
const gh = (w: World) => new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);
const inOrigin = (w: World, args: string[], env: Record<string, string> = {}) => w.fake.git.out(args, { cwd: w.repo.origin, env });

/** fr/<id> on origin as another instance reserves it, `hoursAgo` before the world's clock. */
async function reserveAs(w: World, id: string, instance: string, hoursAgo = 0): Promise<string> {
  const at = new Date(w.clock.t - hoursAgo * HOUR).toISOString();
  const base = (await w.fake.refSha('refs/heads/main')) ?? '';
  const tree = await inOrigin(w, ['rev-parse', `${base}^{tree}`]);
  const commit = await inOrigin(w, ['-c', 'user.name=someone', '-c', 'user.email=someone@example.invalid', 'commit-tree', tree, '-p', base, '-m', reservationMessage(id, instance)], { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at });
  await inOrigin(w, ['update-ref', `refs/heads/fr/${id}`, commit]);
  return at;
}

/** An open pull request from `head`, as another instance's core opens it. */
const openPr = (w: World, head: string) => gh(w).call('POST', gh(w).path('pulls'), { head, base: 'main', title: 'feat: theirs', body: '' }, [201]);
/** Not merged: no FR of these tests lies in done/, unless a test puts it there. */
const open = async () => false;
const askedForPulls = (w: World) => w.fake.restCalls().filter((c) => /pulls\?state=open&head=/.test(c));

/** 0015 is held elsewhere; 0016 names the same file; the build of the test world writes src/a.ts. */
const PRICE = {
  [READY('0015')]: frText({ id: '0015', touches: '[src/price.ts]' }),
  [READY('0016')]: frText({ id: '0016', touches: '[src/price.ts, src/a.ts, src/a.test.ts]' }),
};
const FREE = { [READY('0017')]: frText({ id: '0017', touches: '[src/a.ts, src/a.test.ts, docs/tax.md]' }) };
const WAITS = 'nothing to take; waiting: 0016 -> 0015 elsewhere (src/price.ts)';

test('R1.1: the same file overlaps', () => {
  assert.deepEqual(overlap(['src/price.ts', 'test/price.test.ts'], ['src/price.ts']), ['src/price.ts']);
});

test('R1.2: a file in the other\'s folder overlaps, from either side', () => {
  assert.deepEqual(overlap(['src/billing/'], ['src/billing/tax.ts']), ['src/billing/tax.ts']);
  assert.deepEqual(overlap(['src/billing/tax.ts'], ['src/billing/']), ['src/billing/tax.ts']);
});

test('R1.3: folders overlap where one contains the other or both are the same; the covered entry is named', () => {
  assert.deepEqual(overlap(['src/', 'docs/a.md'], ['src/billing/', 'docs/b.md']), ['src/billing/']);
  assert.deepEqual(overlap(['src/'], ['src/']), ['src/']);
  // Each covered entry once, sorted.
  assert.deepEqual(overlap(['src/', 'b.md', 'a.md'], ['src/x.ts', 'src/a/', 'b.md', 'a.md']), ['a.md', 'b.md', 'src/a/', 'src/x.ts']);
});

test('R1.4: a name that only starts like a folder, and files side by side, do not overlap', () => {
  assert.deepEqual(overlap(['src/billing/', 'docs/a.md'], ['src/bill.ts', 'docs/b.md']), []);
  assert.deepEqual(overlap([], ['src/']), []);
});

test('R2.1: an FR that overlaps one reserved elsewhere is not reserved; the run says so once, and what goes on', async (t) => {
  const w = await makeWorld(t, { frs: PRICE });
  await reserveAs(w, '0015', 'mona');
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.equal(r.message, WAITS);
  assert.equal(readFrState(w.r, '0016'), undefined);
  assert.equal(await w.fake.refSha('refs/heads/fr/0016'), undefined);
  assert.deepEqual(w.sessions, []);
  assert.equal(w.channel.notices.filter((n) => n.line.includes('0016')).length, 1);
  // The way on is the other FR's merge or a person, not a new FR in ready/.
  assert.equal(w.channel.notices.at(-1)?.next, MESSAGES.en.overlapNext);
  assert.match(MESSAGES.en.overlapNext, /merged or let go.*\/egon:implement <id>/);
});

test('R2.2: it does not hold the queue: the run builds an FR that is free, and names the waiting one once', async (t) => {
  const w = await makeWorld(t, { frs: { ...PRICE, ...FREE } });
  await reserveAs(w, '0015', 'mona');
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.equal(readFrState(w.r, '0017')?.status, 'complete');
  assert.equal(readFrState(w.r, '0016'), undefined);
  const said = MESSAGES.en.waitsForElsewhere([{ id: '0016', with: [{ id: '0015', entries: ['src/price.ts'] }] }]);
  assert.equal(said, 'FR 0016 waits for FR 0015, built elsewhere: their touches overlap in src/price.ts');
  assert.equal(w.channel.notices.filter((n) => n.line === said).length, 1, 'once, while it took another');
  assert.equal(r.message, WAITS);
});

test('R2.3: once the branch elsewhere is gone, the FR is taken', async (t) => {
  const w = await makeWorld(t, { frs: PRICE });
  await reserveAs(w, '0015', 'mona');
  assert.equal((await w.run()).message, WAITS);
  const next = async () => {
    const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
    assert.equal(await main(['next'], ctx), EXIT.ok);
    return ctx.captured.stdout.join('\n');
  };
  assert.match(await next(), /^eligible: none\nwaiting: 0016 on 0015 elsewhere \(src\/price\.ts\)$/m);
  // The other instance let it go: egon next reads origin's branches anew, and nothing waits.
  await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0015']);
  const after = await next();
  assert.match(after, /^eligible: 0015, 0016$/m);
  assert.doesNotMatch(after, /waiting|elsewhere/);
});

test('R2.4: an FR built from a draft elsewhere is not on the base and holds nothing', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0016')]: PRICE[READY('0016')] ?? '' } });
  await reserveAs(w, '0020', 'mona');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0016')?.status, 'complete');
  assert.equal(w.channel.notices.some((n) => /waits for/.test(n.line)), false);
});

test('R2.5: a folder in the other\'s folder waits too', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: frText({ id: '0015', touches: '[src/]' }), [READY('0016')]: frText({ id: '0016', touches: '[src/billing/]' }) } });
  await reserveAs(w, '0015', 'mona');
  const r = await w.run();
  assert.equal(r.message, 'nothing to take; waiting: 0016 -> 0015 elsewhere (src/billing/)');
  assert.deepEqual(w.sessions, []);
});

test('R2: an FR that waits for depends_on is named for that, and one that overlaps two FRs elsewhere names both', async (t) => {
  const w = await makeWorld(t, {
    frs: {
      [READY('0015')]: frText({ id: '0015', touches: '[src/price.ts]' }),
      [READY('0014')]: frText({ id: '0014', touches: '[docs/]' }),
      [READY('0016')]: frText({ id: '0016', touches: '[src/, docs/tax.md]' }),
      [READY('0018')]: frText({ id: '0018', touches: '[src/price.ts]', dependsOn: '["0016"]' }),
    },
  });
  await reserveAs(w, '0015', 'mona');
  await reserveAs(w, '0014', 'ben');
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  const view = queueView(await loadFrSet(w.ctx, w.r, 'origin/main', (await loadBaseProfile(w.ctx, w.r)).profile), await remoteFrBranches(w.ctx, w.r), new Set(['0014', '0015']));
  assert.deepEqual(view.eligible, []);
  assert.deepEqual(view.waiting, [{ id: '0018', on: ['0016'] }]);
  assert.deepEqual(view.overlapping, [{ id: '0016', with: [{ id: '0014', entries: ['docs/tax.md'] }, { id: '0015', entries: ['src/price.ts'] }] }]);
});

test('R3.1: egon next lists the FR as waiting, with the FR elsewhere and the entries', async (t) => {
  const w = await makeWorld(t, { frs: { ...PRICE, ...FREE } });
  await reserveAs(w, '0015', 'mona');
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /^waiting: 0016 on 0015 elsewhere \(src\/price\.ts\)$/m);
  assert.match(out, /^eligible: 0017$/m);
  const json = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next', '--json'], json), EXIT.ok);
  assert.deepEqual((JSON.parse(json.captured.stdout.join('')) as { overlapping: unknown }).overlapping, [{ id: '0016', with: [{ id: '0015', entries: ['src/price.ts'] }] }]);
});

test('R3.2: a person who names the FR takes it all the same, and is told which FR elsewhere overlaps it where', async (t) => {
  const w = await makeWorld(t, { frs: PRICE });
  await reserveAs(w, '0015', 'mona');
  const { profile } = await loadBaseProfile(w.ctx, w.r);
  const started = await withLock(w.r, 'implement start', w.ctx.now(), () => startConversation(w.ctx, w.r, gh(w), profile, '0016'));
  assert.equal(started.started, true);
  assert.deepEqual(started.overlaps, [{ id: '0015', entries: ['src/price.ts'] }]);
  assert.ok(await w.fake.refSha('refs/heads/fr/0016'));
  assert.equal(
    overlapNote('0016', started.overlaps ?? []),
    'FR 0016 overlaps FR 0015, built elsewhere, in src/price.ts: you named it, so it is taken here all the same; the one merged second catches up with the base.',
  );

  // Without an overlap, nothing is said.
  const free = await makeWorld(t, { frs: { ...PRICE, ...FREE } });
  await reserveAs(free, '0015', 'mona');
  const other = await withLock(free.r, 'implement start', free.ctx.now(), () => startConversation(free.ctx, free.r, gh(free), profile, '0017'));
  assert.equal(other.overlaps, undefined);
});

test('R4.1: a reservation elsewhere older than 24 hours without a pull request is named once, with its instance, its date and the ways on', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '', ...FREE } });
  const since = await reserveAs(w, '0015', 'mona', 30);
  // The run looks at the queue several times while it builds 0017.
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0017')?.status, 'complete');
  const said = MESSAGES.en.leftBehind([{ id: '0015', instance: 'mona', since, left: true }]);
  assert.match(said, /^FR 0015 was reserved by mona on .*, more than 24 hours ago, and has no open pull request: nobody may be working on it$/);
  const notices = w.channel.notices.filter((n) => n.line === said);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.next, MESSAGES.en.leftBehindNext);
  assert.match(MESSAGES.en.leftBehindNext, /egon resume <id> --rebuild.*egon implement cancel <id>.*delete fr\/<id> on origin/);
  // Nothing is deleted, and the FR stays reserved.
  assert.ok(await w.fake.refSha('refs/heads/fr/0015'));
  assert.equal(readFrState(w.r, '0015'), undefined);
  // What egon status shows of it.
  assert.deepEqual(readElsewhere(w.r)?.frs, [{ id: '0015', instance: 'mona', since, left: true, told: true }]);
  const status = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], status), EXIT.ok);
  assert.match(status.captured.stdout.join('\n'), /FR 0015 \(mona, since [0-9T:.Z-]+, left behind: older than 24 hours and no open pull request\)$/m);
});

test('R4.2, R4.3: with an open pull request of the FR, or an open blocking one, it is not left behind', async (t) => {
  for (const head of ['fr/0015', 'fr/0015-block']) {
    const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '' } });
    const since = await reserveAs(w, '0015', 'mona', 30);
    await openPr(w, head);
    assert.equal(await leftBehind(gh(w), { id: '0015', instance: 'mona', since }, w.ctx.now(), open), false, head);
    assert.equal((await w.run()).end, 'idle');
    assert.equal(w.channel.notices.some((n) => /no open pull request/.test(n.line)), false, head);
    assert.deepEqual(readElsewhere(w.r)?.frs, [{ id: '0015', instance: 'mona', since }], head);
  }
});

test('R4.4: a reservation younger than 24 hours is not left behind, and GitHub is not asked for its pull requests', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '' } });
  const since = await reserveAs(w, '0015', 'mona', 23);
  assert.equal(await leftBehind(gh(w), { id: '0015', instance: 'mona', since }, w.ctx.now(), open), false);
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(askedForPulls(w), []);
  assert.equal(w.channel.notices.some((n) => /no open pull request/.test(n.line)), false);
  // An hour and a bit later it is old enough, and asked about.
  assert.equal(await leftBehind(gh(w), { id: '0015', instance: 'mona', since }, new Date(w.ctx.now().getTime() + 2 * HOUR), open), true);
  assert.equal(askedForPulls(w).length, 2, 'the FR\'s branch and its blocking branch');
});

test('R4.5: a branch without a reservation commit has no age and is never left behind', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '' } });
  await inOrigin(w, ['update-ref', 'refs/heads/fr/0015', (await w.fake.refSha('refs/heads/main')) ?? '']);
  assert.equal(await leftBehind(gh(w), { id: '0015' }, w.ctx.now(), open), false);
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(askedForPulls(w), []);
  assert.equal(w.channel.notices.some((n) => /no open pull request/.test(n.line)), false);
  assert.deepEqual(readElsewhere(w.r)?.frs, [{ id: '0015' }]);
});

test('R4: a branch under this instance\'s own name without run state is named as that, not as left behind', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '' } });
  await reserveAs(w, '0015', 'owner', 30);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.channel.notices.some((n) => /no open pull request/.test(n.line)), false);
  assert.deepEqual(askedForPulls(w), []);
});

test('R4: where GitHub does not say whether an old reservation has a pull request, the run goes on, records it once, and names nothing', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '', ...FREE } });
  const since = await reserveAs(w, '0015', 'mona', 30);
  w.fake.forcePullsStatus = 502;
  // Several looks at the queue while it builds 0017: asked once, and again only after a while.
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0017')?.status, 'complete');
  assert.equal(w.channel.notices.some((n) => /no open pull request/.test(n.line)), false);
  assert.deepEqual(readElsewhere(w.r)?.frs, [{ id: '0015', instance: 'mona', since }]);
  const unknown = readEvents(w.r).filter((e) => e.event === 'left-behind-unknown');
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0]?.fr, '0015');
  assert.match(unknown[0]?.detail ?? '', /HTTP 502/);
});

test('R4.6: a reservation whose FR is merged is not left behind, and GitHub is not asked', async (t) => {
  // FR 0015 lies in done/ on the base: a person merged its pull request, and the branch waits for its instance.
  const w = await makeWorld(t, { frs: { 'docs/features/done/0015-a-small-feature.md': PRICE[READY('0015')] ?? '', ...FREE } });
  const since = await reserveAs(w, '0015', 'mona', 30);
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  assert.equal(await doneAt(w.ctx, w.r, 'origin/main', 'docs/features', '0015'), true);
  assert.equal(await doneAt(w.ctx, w.r, 'origin/main', 'docs/features', '0017'), false);
  assert.equal(await leftBehind(gh(w), { id: '0015', instance: 'mona', since }, w.ctx.now(), () => doneAt(w.ctx, w.r, 'origin/main', 'docs/features', '0015')), false);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0017')?.status, 'complete');
  assert.deepEqual(askedForPulls(w), []);
  assert.equal(w.channel.notices.some((n) => /no open pull request/.test(n.line)), false);
  assert.deepEqual(readElsewhere(w.r)?.frs, [{ id: '0015', instance: 'mona', since }]);
});

test('R1: an entry with a control character or a line break is written out where people read it', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: frText({ id: '0015', touches: '["src/a\\nreserved elsewhere: none", "src/b\\u001b]0;x", "src/c\\u009b2J"]' }), [READY('0016')]: frText({ id: '0016', touches: '[src/]' }) } });
  const set = await loadFrSet(w.ctx, w.r, 'origin/main', (await loadBaseProfile(w.ctx, w.r)).profile);
  assert.deepEqual(overlapsElsewhere(set, new Set(['0015']), ['src/']), [{ id: '0015', entries: ['src/a\\u000areserved elsewhere: none', 'src/b\\u001b]0;x', 'src/c\\u009b2J'] }]);
  assert.equal(/[\u0000-\u001f\u007f-\u009f]/.test(JSON.parse(JSON.stringify(overlapsElsewhere(set, new Set(['0015']), ['src/']))).flatMap((o: { entries: string[] }) => o.entries).join('')), false);
  const view = queueView(set, await remoteFrBranches(w.ctx, w.r), new Set(['0015']));
  assert.equal(JSON.stringify(view.overlapping).includes('\\n'), false);
});

// FR 0029: the notice carries the reservations for a channel that leaves the machine, and each
// reservation is named once, across starts of the run.
const leftNotices = (w: World) => w.channel.notices.filter((n) => n.left !== undefined);

test('FR 0029 R1.1: the notice of a reservation left behind carries the FR, the instance and the date', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '' } });
  const since = await reserveAs(w, '0015', 'mona', 30);
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(leftNotices(w).map((n) => n.left), [[{ id: '0015', instance: 'mona', since, left: true }]]);
  // No other notice of the run has the field.
  assert.equal(w.channel.notices.filter((n) => /built elsewhere|nothing to take/.test(n.line)).every((n) => n.left === undefined), true);
});

test('FR 0029 R3.1, R3.2: a run that starts again does not name the reservation again; egon status still shows it', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '' } });
  await reserveAs(w, '0015', 'mona', 30);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(leftNotices(w).length, 1);
  assert.equal((await w.run()).end, 'idle');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(leftNotices(w).length, 1, 'once, over three runs');
  assert.equal(w.channel.notices.filter((n) => /no open pull request/.test(n.line)).length, 1);
  const status = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], status), EXIT.ok);
  assert.match(status.captured.stdout.join('\n'), /FR 0015 \(mona, since [0-9T:.Z-]+, left behind: older than 24 hours and no open pull request\)$/m);
});

test('FR 0029 R3.3: another reservation of the same FR is named; a second one beside a named one is named alone', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '' } });
  const first = await reserveAs(w, '0015', 'mona', 30);
  assert.equal((await w.run()).end, 'idle');
  // Gone and reserved again, and that one is left behind too: another reservation.
  await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0015']);
  const again = await reserveAs(w, '0015', 'mona', 26);
  assert.equal((await w.run()).end, 'idle');
  assert.notEqual(again, first);
  assert.deepEqual(leftNotices(w).map((n) => n.left?.map((f) => f.since)), [[first], [again]]);
  // A second reservation beside it: the notice names the new one alone.
  const other = await reserveAs(w, '0019', 'ben', 40);
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(leftNotices(w).at(-1)?.left, [{ id: '0019', instance: 'ben', since: other, left: true }]);
  assert.equal(leftNotices(w).length, 3);
});

test('FR 0029 R3: a notice the run could not send before it ended is sent by the next run', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: PRICE[READY('0015')] ?? '' } });
  const since = await reserveAs(w, '0015', 'mona', 30);
  // The run state as a run leaves it that saw the reservation and ended before it said so.
  assert.equal((await w.run()).end, 'idle');
  setElsewhere(w.r, { lookedAt: w.ctx.now().toISOString(), frs: [{ id: '0015', instance: 'mona', since, left: true }] });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(leftNotices(w).length, 2);
});
