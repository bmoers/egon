// Several instances of egon on one repository (ADR-013): the instance's name, the reservation as a
// commit, the check of the own reservation, and a branch on origin without run state here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { dashboardPage } from '../core/dashboard.ts';
import { EXIT, Failure, Refused, UsageError } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { AUTONOMOUS_INSTANCE, instanceName, NoInstanceName, personLogin, StartRefused } from '../core/instance.ts';
import { parseLocal } from '../core/local.ts';
import { parseProfile } from '../core/profile.ts';
import { decideClosed } from '../core/commands/resume.ts';
import { dropOwnBranch, heldBranch, instanceIn, reservationMessage, reservationOf, reservationProblem, workCommits } from '../core/reservation.ts';
import { loadBaseProfile } from '../core/repo.ts';
import { readElsewhere, readLastFailure, withLock } from '../core/runstate.ts';
import { readFrState } from '../core/state.ts';
import { cancelConversation, startConversation } from '../core/steps/implement.ts';
import { reserve } from '../core/steps/reserve.ts';
import { verifyFr } from '../core/checks/verify.ts';
import { openFr } from '../core/frctx.ts';
import { testCtx } from './helpers/ctx.ts';
import { frText, profileText } from './helpers/fr.ts';
import { defaultScript, makeWorld, VERIFY, type World } from './helpers/run-world.ts';

const local = (yaml: string) => parseLocal(`---\n${yaml}\n---\n`);
const gh = (w: World) => new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);
const inOrigin = (w: World, args: string[], input?: string) => w.fake.git.out(args, { cwd: w.repo.origin, ...(input === undefined ? {} : { input }) });

/**
 * 0001, which the tests reserve elsewhere, and 0002 for the queue to go on with. Their `touches`
 * do not overlap: an FR that overlaps one built elsewhere waits for it (FR 0028, test/overlap.test.ts).
 */
const APART = { 'docs/features/ready/0001-a-small-feature.md': frText({ touches: '[docs/elsewhere.md]' }), 'docs/features/ready/0002-a-small-feature.md': frText({ id: '0002' }) };

/** A commit in origin with the tree of `parent`, unless `tree` names another. */
async function commitIn(w: World, parents: string[], message: string, tree?: string): Promise<string> {
  const of = tree ?? (await inOrigin(w, ['rev-parse', `${parents[0]}^{tree}`]));
  return inOrigin(w, ['-c', 'user.name=someone', '-c', 'user.email=someone@example.invalid', 'commit-tree', of, ...parents.flatMap((p) => ['-p', p]), '-m', message]);
}

/** fr/<id> on origin as another instance of egon reserves it; returns the reservation commit. */
async function reserveAs(w: World, id: string, instance: string): Promise<string> {
  const main = (await w.fake.refSha('refs/heads/main')) ?? '';
  const commit = await commitIn(w, [main], reservationMessage(id, instance));
  await inOrigin(w, ['update-ref', `refs/heads/fr/${id}`, commit]);
  return commit;
}

test('R1: instance in the local settings is a short name; anything else is refused with its key', () => {
  assert.equal(local('instance: mac-mini.2').instance, 'mac-mini.2');
  assert.equal(local('').instance, undefined);
  for (const bad of ['"a b"', `"${'a'.repeat(40)}"`, '"-a"', '""', '"a/b"']) {
    assert.throws(() => local(`instance: ${bad}`), (e: unknown) => e instanceof UsageError && /^\.claude\/egon\.local\.md: instance must be a short name/.test(e.message), bad);
  }
});

test('R1: the name is the local one, else autonomous without asking gh, else the person\'s login; without any, refused with both ways out', async (t) => {
  const w = await makeWorld(t);
  assert.equal(await instanceName(w.ctx, w.r, local('instance: studio')), 'studio');
  assert.equal(w.fake.calls.length, 0);
  assert.equal(await instanceName(w.ctx, w.r, local('operation: autonomous')), AUTONOMOUS_INSTANCE);
  assert.equal(w.fake.calls.length, 0, 'an autonomous Mac has no login to ask for');

  w.fake.user = () => 'mona';
  assert.equal(await instanceName(w.ctx, w.r, local('')), 'mona');
  // Asked as the person, also where the core acts as the app: no token goes along.
  assert.equal(w.fake.calls.at(-1)?.token, undefined);

  w.fake.user = () => 401;
  assert.equal(await personLogin(w.ctx), undefined);
  await assert.rejects(instanceName(w.ctx, w.r, local('')), (e: unknown) => {
    assert.ok(e instanceof Refused);
    assert.match(e.message, /no name among the instances/);
    assert.deepEqual(e.turn?.steps.map((s) => s.copy?.[0] ?? s.say), ['gh auth login', 'Or name this checkout yourself, as a line `instance: <name>` in .claude/egon.local.md.']);
    return true;
  });
  // A login that is no name is none: it would go into a commit message.
  w.fake.user = () => 'mona\nEgon-Instance: other';
  assert.equal(await personLogin(w.ctx), undefined);
});

test('R1.4: without a name nothing is reserved, and GitHub is asked nothing but who the person is', async (t) => {
  const w = await makeWorld(t);
  w.fake.user = () => 401;
  await assert.rejects(reserve(w.ctx, w.r, gh(w), parseProfile(profileText(VERIFY)), '0001'), Refused);
  assert.deepEqual(w.fake.restCalls(), ['GET user']);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined);
});

test('R1.4: egon run refuses at its start without a name', async (t) => {
  const w = await makeWorld(t);
  w.fake.user = () => 401;
  // Attended takes its person's FRs (take: mine, FR 0026): without a login it cannot tell whose they are.
  await assert.rejects(w.run(), (e: unknown) => e instanceof StartRefused && /take: mine.*gh has no login/.test(e.message));
  // Set to take all, the name is what is missing.
  writeFileSync(join(w.repo.work, '.claude', 'egon.local.md'), '---\ntake: all\n---\n');
  await assert.rejects(w.run(), (e: unknown) => e instanceof NoInstanceName && /no name among the instances/.test(e.message));
  assert.deepEqual(w.sessions, []);
});

test('R2: the instance of the local settings is the one the reservation names', async (t) => {
  const w = await makeWorld(t);
  writeFileSync(join(w.repo.work, '.claude', 'egon.local.md'), '---\ninstance: studio\n---\n');
  const r = await reserve(w.ctx, w.r, gh(w), parseProfile(profileText(VERIFY)), '0001');
  assert.equal(r.reserved, true);
  assert.equal(readFrState(w.r, '0001')?.reservation?.instance, 'studio');
  const reserved = (await w.fake.refSha('refs/heads/fr/0001')) ?? '';
  assert.equal(instanceIn('0001', await inOrigin(w, ['show', '-s', '--format=%B', reserved])), 'studio');
  assert.equal(w.fake.restCalls().includes('GET user'), false);
});

test('a reservation\'s message: exactly header, empty line and trailer; anything else names nobody (R5.5)', () => {
  assert.equal(instanceIn('0015', reservationMessage('0015', 'mona')), 'mona');
  assert.equal(instanceIn('0015', 'chore(fr): reserve 0015\n\nEgon-Instance: mona'), 'mona');
  const none = [
    reservationMessage('0016', 'mona'),
    'chore(fr): reserve 0015\nEgon-Instance: mona',
    'chore(fr): reserve 0015\n\nEgon-Instance: mona\nEgon-Instance: other',
    'chore(fr): reserve 0015\n\nSigned-off-by: mona',
    'chore(fr): reserve 0015\n\nEgon-Instance: mo na',
    'chore(fr): reserve 0015\n\nEgon-Instance: mona\u001b[31m',
    'chore(fr): reserve 0015\n\nEgon-Instance: mona\u2028x',
    `chore(fr): reserve 0015\n\nEgon-Instance: ${'m'.repeat(200)}`,
    'feat: reserve 0015\n\nEgon-Instance: mona',
    '',
  ];
  for (const message of none) assert.equal(instanceIn('0015', message), undefined, JSON.stringify(message));
});

test('R3: the reservation is not the branch\'s work: tests first means first after it; alone, the branch has no commits', async (t) => {
  const w = await makeWorld(t);
  const r = await reserve(w.ctx, w.r, gh(w), parseProfile(profileText(VERIFY)), '0001');
  assert.ok(r.reserved);
  const worktree = r.frc.worktree;
  const reserved = readFrState(w.r, '0001')?.reservation?.sha;

  assert.deepEqual(await workCommits(w.ctx, worktree, 'origin/main', '0001'), { commits: [], reservation: reserved });
  const empty = await verifyFr(w.ctx, await openFr(w.ctx, '0001', w.r));
  assert.deepEqual(empty.findings.filter((f) => f.source === 'commits').map((f) => f.message), ['the branch has no commits']);

  await w.build(worktree);
  const built = await workCommits(w.ctx, worktree, 'origin/main', '0001');
  assert.deepEqual(built.commits.map((c) => c.message), ['test: cover T1 and T2', 'feat: add a']);
  const verified = await verifyFr(w.ctx, await openFr(w.ctx, '0001', w.r));
  assert.deepEqual(verified.findings, []);
  assert.equal(verified.testsCommit, built.commits[0]?.sha);
  assert.equal(readFrState(w.r, '0001')?.testsCommit, built.commits[0]?.sha);
});

test('R3.3: a branch that no longer starts at its reservation has a rewritten history', async (t) => {
  const w = await makeWorld(t);
  const r = await reserve(w.ctx, w.r, gh(w), parseProfile(profileText(VERIFY)), '0001');
  assert.ok(r.reserved);
  const reserved = readFrState(w.r, '0001')?.reservation?.sha ?? '';
  // Without the clone, the worktree alone is what verify reads.
  rmSync(r.frc.work, { recursive: true, force: true });
  await w.repo.git.out(['commit', '--quiet', '--amend', '--allow-empty', '-m', 'test: cover T1 and T2'], { cwd: r.frc.worktree });
  const found = await verifyFr(w.ctx, await openFr(w.ctx, '0001', w.r));
  assert.ok(found.findings.some((f) => f.message === `the branch does not start at its reservation ${reserved.slice(0, 7)} any more: the branch history was rewritten`));
});

test('R3: a run commits tests first after the reservation and merges; the squash on the base has no reservation commit', async (t) => {
  const w = await makeWorld(t);
  assert.equal((await w.run()).end, 'idle');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(await inOrigin(w, ['show', '-s', '--format=%s', state?.testsCommit ?? '']), 'test: cover T1 and T2');
  assert.doesNotMatch(await inOrigin(w, ['log', '--format=%s', 'refs/heads/main']), /reserve 0001/);
});

test('R4.1: fr/<id> gone on origin while the FR is in work: Failed, no branch made anew, the commits stay', async (t) => {
  const w = await makeWorld(t);
  w.script = async (s) => {
    if (s.kind === 'review') await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0001']);
    return defaultScript(w, s);
  };
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /^fr\/0001 is gone on origin while FR 0001 is in work here: nothing is pushed/);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined, 'git alone would have created it anew');
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
  assert.match(await w.repo.git.out(['log', '--format=%s', 'fr/0001'], { cwd: w.repo.work }), /feat: add a/);
  assert.deepEqual(w.fake.prs, []);
});

test('R4.2: fr/<id> reserved again by another instance on the same base commit: Failed before any push, and it says whose', async (t) => {
  const w = await makeWorld(t);
  let theirs = '';
  w.script = async (s) => {
    if (s.kind === 'review') {
      await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0001']);
      theirs = await reserveAs(w, '0001', 'mona');
    }
    return defaultScript(w, s);
  };
  const r = await w.run();
  assert.equal(r.end, 'failed');
  const mine = readFrState(w.r, '0001')?.reservation?.sha ?? '';
  assert.match(r.message, new RegExp(`^fr/0001 on origin does not contain this instance's reservation ${mine.slice(0, 7)}: it was reserved again by mona on [0-9T:.Z-]+; nothing is pushed`));
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), theirs, 'their reservation is as they made it');
  assert.deepEqual(w.fake.prs, []);
});

test('R4: the next look at an FR of its own asks origin again, before any session', async (t) => {
  const w = await makeWorld(t);
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  assert.equal((await w.run()).end, 'waiting_approval');
  const sessions = w.sessions.length;
  await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0001']);
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /^fr\/0001 is gone on origin/);
  assert.equal(w.sessions.length, sessions);
});

test('R4.5: an FR reserved by an earlier release goes by its base commit: there, its own; gone, Failed', async (t) => {
  const w = await makeWorld(t);
  const main = (await w.fake.refSha('refs/heads/main')) ?? '';
  const state = { id: '0009', base: 'main', baseSha: main };
  assert.match((await reservationProblem(w.ctx, w.r, gh(w), state)) ?? '', /^fr\/0009 is gone on origin/);
  await inOrigin(w, ['update-ref', 'refs/heads/fr/0009', await commitIn(w, [main], 'test: work of before')]);
  assert.equal(await reservationProblem(w.ctx, w.r, gh(w), state), undefined);
  // A branch someone made again elsewhere does not contain a commit that is not the base's.
  assert.match((await reservationProblem(w.ctx, w.r, gh(w), { ...state, reservation: { sha: await commitIn(w, [main], reservationMessage('0009', 'owner')), instance: 'owner', at: '2026-12-01T09:00:00.000Z' } })) ?? '', /it was made again by someone else/);
});

test('R5.1: another instance\'s reservation is named once with who and since when, never driven, and kept for egon status', async (t) => {
  const w = await makeWorld(t, { frs: APART });
  const theirs = await reserveAs(w, '0001', 'mona');
  const since = new Date(await inOrigin(w, ['show', '-s', '--format=%cI', theirs])).toISOString();
  const r = await w.run();
  assert.equal(r.end, 'idle');
  const said = MESSAGES.en.reservedElsewhere([{ id: '0001', instance: 'mona', since }]);
  assert.match(said, /^FR 0001 is built elsewhere: mona, since /);
  assert.equal(w.channel.notices.filter((n) => n.line === said).length, 1, 'said once, though the run looked several times');
  assert.equal(readFrState(w.r, '0001'), undefined);
  assert.equal(readFrState(w.r, '0002')?.status, 'complete', 'the queue went on with the next FR');
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), theirs);
  assert.deepEqual(readElsewhere(w.r)?.frs, [{ id: '0001', instance: 'mona', since }]);

  // Gone on origin, gone from the record.
  await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0001']);
  await inOrigin(w, ['update-ref', 'refs/heads/fr/0001', (await w.fake.refSha('refs/heads/main')) ?? '']);
  await w.run();
  assert.deepEqual(readElsewhere(w.r)?.frs, [{ id: '0001' }], 'a branch without a reservation commit names nobody');
  await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0001']);
  await w.run();
  assert.equal(readElsewhere(w.r), undefined);
});

test('R5.2: a reservation that names this instance without run state here is said, not Failed, and the queue goes on', async (t) => {
  const w = await makeWorld(t, { frs: APART });
  const mine = await reserveAs(w, '0001', 'owner');
  // Also with a local branch left here: the commit says whose it is, not what lies around.
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  await w.repo.git.out(['branch', 'fr/0001', mine], { cwd: w.repo.work });
  const r = await w.run();
  assert.equal(r.end, 'idle');
  const said = w.channel.notices.filter((n) => /under this instance's name, but without run state here: fr\/0001 \(since /.test(n.line));
  assert.equal(said.length, 1);
  assert.equal(said[0]?.next, MESSAGES.en.restoreOrDelete);
  assert.equal(w.channel.notices.some((n) => n.event === 'failed'), false);
  assert.equal(readFrState(w.r, '0002')?.status, 'complete');
  assert.equal(readElsewhere(w.r)?.frs[0]?.mine, true);
});

test('R5.5: a commit that only looks like a reservation is none: it changes a file, or has two parents', async (t) => {
  const w = await makeWorld(t);
  const main = (await w.fake.refSha('refs/heads/main')) ?? '';
  const empty = await inOrigin(w, ['mktree'], '');
  await inOrigin(w, ['update-ref', 'refs/heads/fr/0003', await commitIn(w, [main], reservationMessage('0003', 'mona'), empty)]);
  const real = await commitIn(w, [main], reservationMessage('0004', 'mona'));
  await inOrigin(w, ['update-ref', 'refs/heads/fr/0004', await commitIn(w, [real, main], reservationMessage('0004', 'mona'))]);
  await inOrigin(w, ['update-ref', 'refs/heads/fr/0005', await commitIn(w, [main], reservationMessage('0006', 'mona'))]);
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  assert.equal(await reservationOf(w.ctx, w.r, 'origin/main', 'refs/remotes/origin/fr/0003', '0003'), undefined, 'a changed tree');
  assert.equal((await reservationOf(w.ctx, w.r, 'origin/main', 'refs/remotes/origin/fr/0004', '0004'))?.sha, real, 'the oldest commit is the real one');
  assert.equal(await reservationOf(w.ctx, w.r, 'origin/main', 'refs/remotes/origin/fr/0005', '0005'), undefined, 'another FR\'s reservation');
  assert.equal(await reservationOf(w.ctx, w.r, 'origin/main', 'refs/remotes/origin/fr/0099', '0099'), undefined, 'no such branch');
});

test('R5.6: the reservation is still found after the other instance merged the base into its branch', async (t) => {
  const w = await makeWorld(t);
  const reserved = await reserveAs(w, '0001', 'mona');
  const work = await commitIn(w, [reserved], 'test: cover it');
  await w.pushToBase({ 'docs/elsewhere.md': 'x\n' });
  const main = (await w.fake.refSha('refs/heads/main')) ?? '';
  const merged = await commitIn(w, [work, main], "Merge branch 'main' into fr/0001", await inOrigin(w, ['rev-parse', `${main}^{tree}`]));
  await inOrigin(w, ['update-ref', 'refs/heads/fr/0001', merged]);
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  const found = await reservationOf(w.ctx, w.r, 'origin/main', 'refs/remotes/origin/fr/0001', '0001');
  assert.equal(found?.sha, reserved);
  assert.equal(found?.instance, 'mona');
});

test('R6.1: egon status lists what the last run saw reserved elsewhere, without asking origin', async (t) => {
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0001-a-small-feature.md': frText() } });
  const theirs = await reserveAs(w, '0001', 'mona');
  const since = new Date(await inOrigin(w, ['show', '-s', '--format=%cI', theirs])).toISOString();
  assert.equal((await w.run()).end, 'idle');
  // No gh and no claude in this context: status reads the run state alone.
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.join('\n'), new RegExp(`\\nno FR in progress\\nreserved elsewhere, as the last run saw on origin at 2026-12-01T[0-9:.]+Z:\\n  FR 0001 \\(mona, since ${since.replace(/\./g, '\\.')}\\)$`));
  const json = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status', '--json'], json), EXIT.ok);
  assert.deepEqual((JSON.parse(json.captured.stdout.join('')) as { elsewhere?: { frs: unknown[] } }).elsewhere?.frs, [{ id: '0001', instance: 'mona', since }]);
});

test('R6.2: egon next names a branch of another instance as reserved elsewhere, in ready/ or not, never as in progress or left over', async (t) => {
  const w = await makeWorld(t, { frs: APART });
  await reserveAs(w, '0001', 'mona');
  // Built from draft/ there: no FR 0007 in ready/ on the base.
  await reserveAs(w, '0007', 'mona');
  await reserveAs(w, '0008', 'owner');
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /^reserved elsewhere: 0001 \(mona, since [0-9T:.Z-]+\), 0007 \(mona, since [0-9T:.Z-]+\)$/m);
  assert.match(out, /^reserved without run state here: 0008 \(under this instance's name, since [0-9T:.Z-]+, but without run state here\); restore the run state, or delete the branch$/m);
  assert.match(out, /^eligible: 0002$/m);
  assert.doesNotMatch(out, /in progress|leftover branch/);
  const json = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next', '--json'], json), EXIT.ok);
  const view = JSON.parse(json.captured.stdout.join('')) as { inProgress: string[]; leftovers: string[]; elsewhere: { id: string; instance?: string }[] };
  assert.deepEqual([view.inProgress, view.leftovers, view.elsewhere.map((f) => `${f.id} ${f.instance}`)], [[], [], ['0001 mona', '0007 mona', '0008 owner']]);
});

test('R6: the page shows who builds an FR elsewhere, escaped; without one the section is not there', () => {
  const data = { repo: 'o/r', questions: [], frs: [], notices: [], formKey: 'k', version: '0.42.0', host: 'h', startedAt: '2026-12-02T09:00:00Z', now: new Date('2026-12-02T10:00:00Z'), mark: '' };
  assert.doesNotMatch(dashboardPage(data, MESSAGES.en), /id="elsewhere"/);
  const page = dashboardPage({ ...data, elsewhere: { lookedAt: '2026-12-02T09:59:00.000Z', frs: [{ id: '0015', instance: 'mona', since: '2026-12-02T08:00:00.000Z' }, { id: '0016' }, { id: '0017', instance: 'owner', since: '2026-12-02T08:00:00.000Z', mine: true }] } }, MESSAGES.en);
  assert.match(page, /<h2 class="section__title" id="elsewhere-t">Built elsewhere<\/h2><span class="section__count">3 FRs<\/span>/);
  assert.match(page, /<span class="id" id="elsewhere-0015-id">FR 0015<\/span><h3 class="card__title" id="elsewhere-0015-t">Built by mona<\/h3>/);
  assert.match(page, /id="elsewhere-0016-t">Built by someone unknown</);
  assert.match(page, /id="elsewhere-0017-t">Reserved under this instance&#39;s name, without run state here</);
  assert.match(dashboardPage({ ...data, elsewhere: { lookedAt: '2026-12-02T09:59:00.000Z', frs: [{ id: '0015' }] } }, MESSAGES.de), />Anderswo in Arbeit</);
});

test('R4.6: letting go of an FR whose branch is someone else\'s now keeps its commits and leaves their reservation where it is', async (t) => {
  const w = await makeWorld(t);
  let theirs = '';
  w.script = async (s) => {
    if (s.kind === 'review') {
      await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0001']);
      theirs = await reserveAs(w, '0001', 'mona');
    }
    return defaultScript(w, s);
  };
  assert.equal((await w.run()).end, 'failed');
  assert.equal(w.channel.notices.find((n) => n.event === 'failed')?.next, 'a person decides: egon resume 0001 --rebuild lets the FR go here and keeps its commits on a branch');
  // egon status names the same way on, not "fix the cause, then egon resume", which would only fail again.
  const status = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], status), EXIT.ok);
  assert.match(status.captured.stdout.join('\n'), /^ {2}next: egon resume 0001 --rebuild lets the FR go here and keeps its commits on a branch$/m);
  assert.doesNotMatch(status.captured.stdout.join('\n'), /fix the cause, then egon resume 0001/);
  // The plain resume has nothing to decide about a pull request, and nothing was closed.
  await assert.rejects(decideClosed(w.ctx, w.r, '0001', 'block', gh(w)), /no pull request yet/);
  const said = await decideClosed(w.ctx, w.r, '0001', 'rebuild', gh(w));
  assert.match(said, /^FR 0001 released here \(run state kept as .*, its work on fr\/0001-blocked-1\); whoever holds fr\/0001 on origin builds it/);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), theirs, 'never deleted: it is not this instance\'s');
  assert.equal(readFrState(w.r, '0001'), undefined);
  assert.match(await w.repo.git.out(['log', '--format=%s', 'fr/0001-blocked-1'], { cwd: w.repo.work }), /feat: add a/);
  // The next run leaves it to them.
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(readElsewhere(w.r)?.frs.map((f) => f.instance), ['mona']);
});

test('R4.6: with the branch gone, --rebuild lets the FR go and the next run reserves it anew', async (t) => {
  const w = await makeWorld(t);
  let gone = false;
  w.script = async (s) => {
    if (s.kind === 'review' && !gone) {
      gone = true;
      await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0001']);
    }
    return defaultScript(w, s);
  };
  assert.equal((await w.run()).end, 'failed');
  await decideClosed(w.ctx, w.r, '0001', 'rebuild', gh(w));
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
});

test('R4.5: an FR of an earlier release whose branch carries a reservation commit now is someone else\'s', async (t) => {
  const w = await makeWorld(t);
  const main = (await w.fake.refSha('refs/heads/main')) ?? '';
  await reserveAs(w, '0009', 'mona');
  // Their reservation descends from the base commit, which is all an earlier release's state has.
  assert.match((await reservationProblem(w.ctx, w.r, gh(w), { id: '0009', base: 'main', baseSha: main })) ?? '', /it was reserved again by mona on /);
  assert.deepEqual((await heldBranch(w.ctx, w.r, gh(w), { id: '0009', base: 'main', baseSha: main })).kind, 'foreign');
  assert.equal(await dropOwnBranch(w.ctx, w.r, gh(w), '0009', { id: '0009', base: 'main', baseSha: main }), false);
  assert.ok(await w.fake.refSha('refs/heads/fr/0009'));
});

test('R4.6: an FR built in a conversation is let go by egon implement cancel, the command the notice, egon status and the page name', async (t) => {
  // From a draft of the checkout alone: egon resume --rebuild would refuse it, in no folder of the base.
  const w = await makeWorld(t, { frs: {} });
  w.repo.write({ 'docs/features/draft/0002-a-small-feature.md': frText({ id: '0002' }) });
  const { profile } = await loadBaseProfile(w.ctx, w.r);
  await withLock(w.r, 'implement start', w.ctx.now(), () => startConversation(w.ctx, w.r, gh(w), profile, '0002'));
  await inOrigin(w, ['update-ref', '-d', 'refs/heads/fr/0002']);
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /^fr\/0002 is gone on origin/);
  assert.equal(w.channel.notices.find((n) => n.event === 'failed')?.next, 'a person decides: egon implement cancel 0002 lets the FR go here and keeps its commits on a branch');
  const state = readFrState(w.r, '0002');
  assert.equal(state?.failure?.lost, true);
  const status = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], status), EXIT.ok);
  assert.match(status.captured.stdout.join('\n'), /^ {2}next: egon implement cancel 0002 lets the FR go here and keeps its commits on a branch$/m);
  assert.ok(state);
  const page = dashboardPage({ repo: 'o/r', questions: [], frs: [{ state }], notices: [], formKey: 'k', version: '0.42.0', host: 'h', startedAt: '2026-12-02T09:00:00Z', now: new Date('2026-12-02T10:00:00Z'), mark: '' }, MESSAGES.en);
  assert.match(page, /egon implement cancel 0002 lets the FR go here/);
  await assert.rejects(decideClosed(w.ctx, w.r, '0002', 'rebuild', gh(w)), /is in no folder on origin\/main/);
  await cancelConversation(w.ctx, w.r, gh(w), '0002');
  assert.equal(readFrState(w.r, '0002'), undefined);
});

test('R2.5: a reservation whose commit cannot be fetched is taken back, so the FR is free again', async (t) => {
  const w = await makeWorld(t);
  // GitHub's API says 201, and its git side never shows the ref.
  w.fake.forceRefStatus = 201;
  await assert.rejects(reserve(w.ctx, w.r, gh(w), parseProfile(profileText(VERIFY)), '0001'), /^Failure: fr\/0001 was reserved at [0-9a-f]{7}, but that commit could not be fetched \(.*\); the reservation was taken back, and nothing was started here$/);
  assert.equal(w.fake.restCalls().at(-1), 'DELETE repos/o/r/git/refs/heads/fr/0001');
  assert.equal(readFrState(w.r, '0001'), undefined);
  assert.equal(await w.repo.git.ok(['rev-parse', '--verify', '--quiet', 'refs/heads/fr/0001'], { cwd: w.repo.work }), false);
  // The next look reserves it as if nothing had been.
  w.fake.forceRefStatus = undefined;
  assert.equal((await reserve(w.ctx, w.r, gh(w), parseProfile(profileText(VERIFY)), '0001')).reserved, true);
});

test('R4.5: another instance\'s reservation on a base commit this checkout has not fetched is still someone else\'s', async (t) => {
  const w = await makeWorld(t);
  const b0 = (await w.fake.refSha('refs/heads/main')) ?? '';
  // The base moves on origin alone, and the other instance reserves on the new commit.
  const b2 = await commitIn(w, [b0], 'docs: elsewhere');
  await inOrigin(w, ['update-ref', 'refs/heads/main', b2]);
  const theirs = await reserveAs(w, '0009', 'mona');
  assert.equal(await w.repo.git.out(['rev-parse', 'origin/main'], { cwd: w.repo.work }), b0, 'not fetched here');
  const earlier = { id: '0009', base: 'main', baseSha: b0 };
  const held = await heldBranch(w.ctx, w.r, gh(w), earlier);
  assert.equal(held.kind, 'foreign');
  assert.equal(held.kind === 'foreign' ? held.by?.sha : undefined, theirs);
  assert.equal(await dropOwnBranch(w.ctx, w.r, gh(w), '0009', earlier), false);
  assert.equal(await w.fake.refSha('refs/heads/fr/0009'), theirs);
});

test('FR 0025 R2: no login is what gh says with exit 4 or GitHub with 401; GitHub out of reach is a failure that names no login', async (t) => {
  const w = await makeWorld(t);
  w.fake.userEnd = { code: 4, stderr: 'To get started with GitHub CLI, please run:  gh auth login' };
  assert.equal(await personLogin(w.ctx), undefined);
  await assert.rejects(instanceName(w.ctx, w.r, local('')), NoInstanceName);

  w.fake.userEnd = { code: 1, stderr: 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com' };
  for (const ask of [() => personLogin(w.ctx), () => instanceName(w.ctx, w.r, local(''))]) {
    await assert.rejects(ask(), (e: unknown) => {
      assert.ok(e instanceof Failure);
      assert.match(e.message, /^GitHub could not be asked who you are: gh api user: exit code 1: error connecting to api\.github\.com check your internet connection/);
      assert.doesNotMatch(e.message, /login/);
      return true;
    });
  }
  // A time limit is no login either, whatever gh's exit code was by then; and the error names
  // the way on that needs nobody to be asked.
  w.fake.userEnd = { code: 4, stderr: '', timedOut: true };
  await assert.rejects(personLogin(w.ctx), (e: unknown) => {
    assert.ok(e instanceof Failure);
    assert.equal(e.message, 'GitHub could not be asked who you are: gh api user reached its time limit');
    assert.match(e.turn?.steps[0]?.say ?? '', /name this checkout yourself, as a line `instance: <name>` in \.claude\/egon\.local\.md/);
    return true;
  });
  // Another answer than 200 or 401 is GitHub's to explain, not a missing login.
  w.fake.userEnd = undefined;
  w.fake.user = () => 503;
  await assert.rejects(personLogin(w.ctx), /^Failure: GitHub could not be asked who you are: HTTP 503/);
  // A name of the local settings needs nobody to be asked.
  assert.equal(await instanceName(w.ctx, w.r, local('instance: studio')), 'studio');
});

test('FR 0025 R3: a run asks once who the person is, and reserve uses that name', async (t) => {
  const w = await makeWorld(t);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  // Once at the run's start; the reservation asked nobody again.
  assert.equal(w.fake.restCalls().filter((c) => c === 'GET user').length, 1);
  assert.equal(readFrState(w.r, '0001')?.reservation?.instance, 'owner');

  // With the name handed over, reserve asks nobody at all.
  const direct = await makeWorld(t);
  const r = await reserve(direct.ctx, direct.r, gh(direct), parseProfile(profileText(VERIFY)), '0001', undefined, 'studio');
  assert.equal(r.reserved, true);
  assert.equal(readFrState(direct.r, '0001')?.reservation?.instance, 'studio');
  assert.equal(direct.fake.restCalls().includes('GET user'), false);
});

test('FR 0025 R4: egon run without a name is refused at the terminal; no notice as an unexpected error, no last failure', async (t) => {
  const w = await makeWorld(t);
  w.fake.userEnd = { code: 4, stderr: 'gh auth login' };
  await assert.rejects(w.run(), (e: unknown) => e instanceof StartRefused && e.exitCode === EXIT.refused && e.turn?.steps[0]?.copy?.[0] === 'gh auth login');
  assert.deepEqual(w.channel.notices, []);
  assert.equal(readLastFailure(w.r), undefined);
  // GitHub out of reach is another matter: that is a failure, and it is told.
  w.fake.userEnd = { code: 1, stderr: 'error connecting to api.github.com' };
  await assert.rejects(w.run(), Failure);
  const said: readonly { event: string }[] = w.channel.notices;
  assert.equal(said.filter((n) => n.event === 'failed').length, 1);
});

test('FR 0025 R5: egon next shows the queue whatever the name: local settings that do not parse, or no login', async (t) => {
  const w = await makeWorld(t);
  await reserveAs(w, '0007', 'owner');
  writeFileSync(join(w.repo.work, '.claude', 'egon.local.md'), '---\ninstanze: studio\n---\n');
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /^eligible: 0001$/m);
  assert.match(out, /^no branch and no FR is told apart as this instance's: .*instanze/m);
  // Not told apart without a name: listed as reserved elsewhere, never as this instance's.
  assert.match(out, /^reserved elsewhere: 0007 \(owner, since /m);
  assert.doesNotMatch(out, /without run state here/);

  writeFileSync(join(w.repo.work, '.claude', 'egon.local.md'), '---\n---\n');
  w.fake.userEnd = { code: 4, stderr: 'gh auth login' };
  const nameless = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next'], nameless), EXIT.ok);
  assert.match(nameless.captured.stdout.join('\n'), /^reserved elsewhere: 0007 \(owner, since /m);
});
