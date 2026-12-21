// Whose FRs an instance takes (ADR-013 §2.2, §2.3; FR 0026): `take` in the local settings, the
// person's login, and the queue that leaves someone else's FR to them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { EXIT, UsageError } from '../core/errors.ts';
import { someoneElses } from '../core/fr.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { NoPersonLogin, whoIsHere } from '../core/instance.ts';
import { parseLocal } from '../core/local.ts';
import { loadBaseProfile } from '../core/repo.ts';
import { withLock } from '../core/runstate.ts';
import { frStateDir, readFrState } from '../core/state.ts';
import { startConversation } from '../core/steps/implement.ts';
import { testCtx } from './helpers/ctx.ts';
import { frText } from './helpers/fr.ts';
import { defaultScript, makeWorld, type World } from './helpers/run-world.ts';

const local = (yaml: string) => parseLocal(`---\n${yaml}\n---\n`);
const READY = (id: string) => `docs/features/ready/${id}-a-small-feature.md`;
/** 0015 is mona's, 0016 is ben's. */
const THEIRS_AND_MINE = { [READY('0015')]: frText({ id: '0015', frontmatter: 'ready_by: mona' }), [READY('0016')]: frText({ id: '0016', frontmatter: 'ready_by: ben' }) };
const settings = (w: World, yaml: string) => writeFileSync(join(w.repo.work, '.claude', 'egon.local.md'), `---\n${yaml}\n---\n`);

test('R3.1, R3.2: take is mine attended and all autonomous; mine with autonomous operation is refused', () => {
  assert.equal(local('').take, 'mine');
  assert.equal(local('operation: autonomous').take, 'all');
  assert.equal(local('take: all').take, 'all');
  assert.equal(local('operation: autonomous\ntake: all').take, 'all');
  assert.throws(() => local('operation: autonomous\ntake: mine'), (e: unknown) => e instanceof UsageError && /take cannot be mine with operation: autonomous/.test(e.message));
  assert.throws(() => local('take: ours'), /take/);
});

test('who is here: one question to gh for the name and the login; none autonomous, or with a name and take all', async (t) => {
  const w = await makeWorld(t);
  w.fake.user = () => 'ben';
  assert.deepEqual(await whoIsHere(w.ctx, w.r, local('')), { instance: 'ben', take: 'mine', login: 'ben' });
  assert.deepEqual(await whoIsHere(w.ctx, w.r, local('instance: studio')), { instance: 'studio', take: 'mine', login: 'ben' });
  assert.equal(w.fake.restCalls().filter((c) => c === 'GET user').length, 2);
  assert.deepEqual(await whoIsHere(w.ctx, w.r, local('instance: studio\ntake: all')), { instance: 'studio', take: 'all' });
  assert.deepEqual(await whoIsHere(w.ctx, w.r, local('operation: autonomous')), { instance: 'autonomous', take: 'all' });
  assert.equal(w.fake.restCalls().filter((c) => c === 'GET user').length, 2, 'nobody asked for those two');
});

test('R3.3: take mine without a login refuses the run at its start, with both ways out and no notice', async (t) => {
  const w = await makeWorld(t);
  settings(w, 'instance: studio');
  w.fake.userEnd = { code: 4, stderr: 'gh auth login' };
  await assert.rejects(w.run(), (e: unknown) => {
    assert.ok(e instanceof NoPersonLogin);
    assert.equal(e.exitCode, EXIT.refused);
    assert.deepEqual(e.turn?.steps.map((s) => s.copy?.[0] ?? s.say), ['gh auth login', 'Or let this checkout take every eligible FR, with a line `take: all` in .claude/egon.local.md.']);
    return true;
  });
  assert.deepEqual(w.channel.notices, []);
  assert.deepEqual(w.sessions, []);
});

test('R3.4: with a name and take all, the run needs no login and asks for none', async (t) => {
  const w = await makeWorld(t);
  settings(w, 'instance: studio\ntake: all');
  w.fake.userEnd = { code: 4, stderr: 'gh auth login' };
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(readFrState(w.r, '0001')?.reservation?.instance, 'studio');
  assert.equal(w.fake.restCalls().includes('GET user'), false);
});

test('R4.1: the run builds its person\'s FR, never reserves someone else\'s, and says once whose that is', async (t) => {
  const w = await makeWorld(t, { frs: THEIRS_AND_MINE });
  w.fake.user = () => 'ben';
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.equal(readFrState(w.r, '0016')?.status, 'complete');
  assert.equal(readFrState(w.r, '0015'), undefined);
  assert.equal(await w.fake.refSha('refs/heads/fr/0015'), undefined);
  const said = MESSAGES.en.leftToOthers([{ id: '0015', by: 'mona' }]);
  assert.equal(said, "left to whoever moved them to ready/: 0015 is mona's");
  assert.equal(w.channel.notices.filter((n) => n.line === said).length, 1, 'once, while it took its own');
  // With its own done, the end of the run names what is left and whose.
  assert.equal(r.message, `nothing to take; ${said}`);
});

test('R4.2, R4.3: a login compares without regard to case, and an FR without ready_by is anyone\'s', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: frText({ id: '0015', frontmatter: 'ready_by: Ben' }) } });
  w.fake.user = () => 'ben';
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0015')?.status, 'complete');
  const nobody = await makeWorld(t);
  nobody.fake.user = () => 'ben';
  assert.equal((await nobody.run()).end, 'idle');
  assert.equal(readFrState(nobody.r, '0001')?.status, 'complete');
});

test('R4.4: with take all the run builds someone else\'s FR too, and names nobody\'s', async (t) => {
  const w = await makeWorld(t, { frs: THEIRS_AND_MINE });
  settings(w, 'take: all');
  w.fake.user = () => 'ben';
  // Two candidates: the pick session chooses, and both are its to choose from.
  let offered = '';
  w.script = async (s) => {
    if (s.kind !== 'pick') return defaultScript(w, s);
    offered = s.prompt;
    return { status: 'done', id: '0015', reason: 'the older one' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.match(offered, /^\/egon:pick/);
  assert.equal(readFrState(w.r, '0015')?.status, 'complete', 'mona\'s, built here all the same');
  assert.equal(w.channel.notices.some((n) => /left to whoever/.test(n.line)), false);
});

test('R4.5: only someone else\'s FRs: nothing to take, no session, and the notice names whose they are', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: frText({ id: '0015', frontmatter: 'ready_by: mona' }) } });
  w.fake.user = () => 'ben';
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.equal(r.message, "nothing to take; left to whoever moved them to ready/: 0015 is mona's");
  // The way on is theirs, not "move an FR to ready/".
  assert.equal(w.channel.notices.at(-1)?.next, 'their egon builds them, or one set to take: all');
  assert.deepEqual(w.sessions, []);
  assert.equal(await w.fake.refSha('refs/heads/fr/0015'), undefined);
});

test('R4: an FR of mine that depends on someone else\'s waits for that one to be done', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: frText({ id: '0015', frontmatter: 'ready_by: mona' }), [READY('0016')]: frText({ id: '0016', frontmatter: 'ready_by: ben', dependsOn: '["0015"]' }) } });
  w.fake.user = () => 'ben';
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.match(r.message, /^nothing to take; waiting: 0016 -> 0015; left to whoever moved them to ready\/: 0015 is mona's$/);
  assert.deepEqual(w.sessions, []);
});

test('R5.1: egon next lists an FR left to someone else by whose it is, apart from the eligible ones', async (t) => {
  const w = await makeWorld(t, { frs: THEIRS_AND_MINE });
  w.fake.user = () => 'ben';
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /^eligible: 0016$/m);
  assert.match(out, /^left to mona: 0015$/m);
  // Set to take all, both are eligible.
  settings(w, 'take: all');
  const all = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next'], all), EXIT.ok);
  assert.match(all.captured.stdout.join('\n'), /^eligible: 0015, 0016$/m);
  assert.doesNotMatch(all.captured.stdout.join('\n'), /left to/);
});

test('R6.1 (FR 0033 R1.1, R1.2): a person who names an FR in egon implement start takes it, and is told whose it is', async (t) => {
  const w = await makeWorld(t, { frs: THEIRS_AND_MINE });
  w.fake.user = () => 'ben';
  const { profile } = await loadBaseProfile(w.ctx, w.r);
  const gh = new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const theirs = await withLock(w.r, 'implement start', w.ctx.now(), () => startConversation(w.ctx, w.r, gh, profile, '0015'));
  assert.equal(theirs.started, true);
  assert.equal(theirs.whose, 'mona');
  assert.equal(readFrState(w.r, '0015')?.conversation?.by, 'ben');
  assert.ok(await w.fake.refSha('refs/heads/fr/0015'));

  const own = await makeWorld(t, { frs: THEIRS_AND_MINE });
  own.fake.user = () => 'ben';
  const mine = await withLock(own.r, 'implement start', own.ctx.now(), () => startConversation(own.ctx, own.r, new GitHub(own.ctx, { owner: 'o', name: 'r' }, async () => undefined), profile, '0016'));
  assert.equal(mine.whose, undefined);
  assert.equal(mine.started, true);
  assert.ok(await own.fake.refSha('refs/heads/fr/0016'));
});

test('R6: someone else\'s FR, for a person who names it: by ready_by, never for their own, nobody\'s, or without a login', () => {
  const fr = (readyBy?: string) => ({ meta: { ...(readyBy === undefined ? {} : { readyBy }) } }) as Parameters<typeof someoneElses>[0];
  assert.equal(someoneElses(fr('mona'), 'ben'), 'mona');
  assert.equal(someoneElses(fr('Ben'), 'ben'), undefined);
  assert.equal(someoneElses(fr(), 'ben'), undefined);
  assert.equal(someoneElses(fr('mona'), undefined), undefined);
  assert.equal(someoneElses(undefined, 'ben'), undefined);
});

test('R4: someone else\'s FR with a problem is theirs to hear of: left to them, not refused here', async (t) => {
  // An entry of touches that is agent configuration: refused by every check of the FR.
  const w = await makeWorld(t, { frs: { [READY('0015')]: frText({ id: '0015', frontmatter: 'ready_by: mona', touches: '[.claude/]' }), [READY('0016')]: frText({ id: '0016', frontmatter: 'ready_by: ben' }) } });
  w.fake.user = () => 'ben';
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /^left to mona: 0015$/m);
  assert.doesNotMatch(out, /not taken: 0015/);
  // Set to take all, it is this instance's to report.
  settings(w, 'take: all');
  const all = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['next'], all), EXIT.ok);
  assert.match(all.captured.stdout.join('\n'), /^not taken: 0015/m);
});

/** `egon <args>` from ben's checkout, with what it said. */
async function egon(w: World, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  const code = await main(args, ctx);
  // The block "Your turn" wraps its lines: compared with every run of whitespace as one blank.
  return { code, out: ctx.captured.stdout.join('\n'), err: ctx.captured.stderr.join('\n').replace(/\s+/g, ' ') };
}

/** Nothing of the FR was made: no reservation, no worktree, no run state. */
async function assertNothingReserved(w: World, id: string): Promise<void> {
  assert.equal(await w.fake.refSha(`refs/heads/fr/${id}`), undefined);
  assert.equal(readFrState(w.r, id), undefined);
  assert.equal(existsSync(frStateDir(w.r, id)), false);
  assert.equal(existsSync(join(w.r.main, '.egon', 'work', id)), false);
  assert.equal(existsSync(join(w.r.worktreesDir, id)), false);
}

/**
 * The test world's origin is a local path, so `egon reserve` ends at `connect` there: an FR it
 * does not refuse gets that far, and nothing is said about whose it is.
 */
function assertPastWhose(r: { code: number; out: string; err: string }): void {
  assert.match(r.err, /GitHub/);
  assert.doesNotMatch(`${r.out}\n${r.err}`, /ready_by|you named it|cannot be taken/);
}

test('FR 0033 R2.1: egon reserve refuses someone else\'s FR with take mine, with the ways on, and reserves nothing', async (t) => {
  const w = await makeWorld(t, { frs: THEIRS_AND_MINE });
  w.fake.user = () => 'ben';
  const r = await egon(w, 'reserve', '0015');
  assert.equal(r.code, EXIT.refused);
  for (const part of ['0015', 'mona', 'ready_by', 'take: all', '.claude/egon.local.md', 'pull request', 'egon implement start 0015']) assert.ok(r.err.includes(part), `names ${part}: ${r.err}`);
  await assertNothingReserved(w, '0015');
});

test('FR 0033 R2.2: with take all egon reserve takes someone else\'s FR and says nothing about whose it is', async (t) => {
  const w = await makeWorld(t, { frs: THEIRS_AND_MINE });
  settings(w, 'take: all');
  w.fake.user = () => 'ben';
  assertPastWhose(await egon(w, 'reserve', '0015'));
});

test('FR 0033 R2.3: egon reserve takes the person\'s own FR, without regard to case, and nobody\'s', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: frText({ id: '0015', frontmatter: 'ready_by: Ben' }), [READY('0016')]: frText({ id: '0016' }) } });
  w.fake.user = () => 'ben';
  assertPastWhose(await egon(w, 'reserve', '0015'));
  assertPastWhose(await egon(w, 'reserve', '0016'));
});

test('FR 0033 R2.4: egon reserve with take mine and no login refuses with both ways out', async (t) => {
  const w = await makeWorld(t, { frs: THEIRS_AND_MINE });
  settings(w, 'instance: studio');
  w.fake.userEnd = { code: 4, stderr: 'gh auth login' };
  const r = await egon(w, 'reserve', '0015');
  assert.equal(r.code, EXIT.refused);
  assert.ok(r.err.includes('gh auth login') && r.err.includes('take: all'), r.err);
  await assertNothingReserved(w, '0015');
});

test('FR 0033 R2.5: egon reserve refuses someone else\'s FR as theirs, not for its problems', async (t) => {
  const w = await makeWorld(t, { frs: { [READY('0015')]: frText({ id: '0015', frontmatter: 'ready_by: mona', touches: '[.claude/]' }) } });
  w.fake.user = () => 'ben';
  const r = await egon(w, 'reserve', '0015');
  assert.equal(r.code, EXIT.refused);
  assert.match(r.err, /FR 0015 is mona's/);
  assert.doesNotMatch(r.err, /cannot be taken/);
  await assertNothingReserved(w, '0015');
});
