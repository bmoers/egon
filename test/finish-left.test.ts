// A merged FR is finished whatever its working copies hold (FR 0058, ADR-005 §2.4): a worktree or
// a clone with uncommitted changes stays, the person hears it once, and the core's record names
// which of its own commands changed the clone.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { execProfileCommand } from '../core/exec.ts';
import { readFrState } from '../core/state.ts';
import { prepareWork } from '../core/work.ts';
import { autonomousWorld } from './helpers/autonomous-world.ts';
import { testCtx } from './helpers/ctx.ts';
import { readEvents } from './helpers/events.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';
import { frText, profileText } from './helpers/fr.ts';
import { defaultScript, makeWorld, VERIFY, type World } from './helpers/run-world.ts';

const FILES = { 'package.json': '{}\n', 'docs/features/ready/0001-a-small-feature.md': frText() };
const SECOND = { 'docs/features/ready/0002-a-small-feature.md': frText({ id: '0002' }) };
const MANUAL = profileText(`${VERIFY}\nmerge: manual`);

const cloneOf = (w: World, id = '0001') => join(w.r.main, '.egon', 'work', id);
const treeOf = (w: World, id = '0001') => join(w.r.main, '.egon', 'worktrees', id);
const events = (w: { readonly r: World['r'] }, event: string) => readEvents(w.r).filter((e) => e.event === event);
const hasBranch = (w: World, branch: string) => w.repo.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: w.repo.work });
const status = (w: World, cwd: string) => w.repo.git.out(['status', '--porcelain'], { cwd });

/** FR 0001 waits for a person's merge; its worktree and clone are as egon left them. */
async function waiting(t: TestContext, frs: Record<string, string> = FILES): Promise<World> {
  const w = await makeWorld(t, { profile: MANUAL, frs });
  w.script = async (s) => {
    if (s.kind !== 'build' || !s.cwd.endsWith('0002')) return defaultScript(w, s);
    await w.build(s.cwd, { 'src/b.ts': 'export const b = 1;\n' }, { 'src/b.test.ts': 'test T1 and T2 of b\n' });
    return { status: 'done', summary: 'built b' };
  };
  assert.equal((await w.run()).end, 'waiting_approval');
  return w;
}

test('FR 0058 R1.1: a tracked file deleted in the clone: the FR is finished, the clone stays as it is, and the run takes the next FR', async (t) => {
  const w = await waiting(t, { ...FILES, ...SECOND });
  rmSync(join(cloneOf(w), 'package.json'));
  await w.mergeByHand(1);
  await w.run();
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(events(w, 'finished').filter((e) => e.fr === '0001').length, 1);
  assert.equal(existsSync(treeOf(w)), false);
  assert.equal(await hasBranch(w, 'fr/0001'), false);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined, 'the reservation on origin goes');
  assert.ok(existsSync(join(cloneOf(w), '.git')));
  assert.equal(await w.repo.git.out(['status', '--porcelain'], { cwd: cloneOf(w) }).then((s) => s.trim()), 'D package.json');
  assert.ok(existsSync(join(cloneOf(w), 'src', 'a.ts')), 'nothing else changed');
  assert.equal(readFrState(w.r, '0002')?.status, 'waiting_approval', 'the same run took FR 0002');
});

test('FR 0058 R1.2: an untracked file in the worktree: the worktree and its branch stay, the clone goes', async (t) => {
  const w = await waiting(t);
  writeFileSync(join(treeOf(w), 'scratch.txt'), 'mine\n');
  await w.mergeByHand(1);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(readFileSync(join(treeOf(w), 'scratch.txt'), 'utf8'), 'mine\n');
  assert.equal(await status(w, treeOf(w)), '?? scratch.txt');
  assert.equal(await hasBranch(w, 'fr/0001'), true);
  assert.equal(existsSync(cloneOf(w)), false);
  assert.match(w.channel.notices.at(-2)?.line ?? '', /worktrees\/0001/, 'the notice names the worktree');
});

test('FR 0058 R1: a worktree that stays with another branch checked out does not keep fr/<id>', async (t) => {
  const w = await waiting(t);
  await w.repo.git.out(['checkout', '--quiet', '--detach'], { cwd: treeOf(w) });
  writeFileSync(join(treeOf(w), 'scratch.txt'), 'mine\n');
  await w.mergeByHand(1);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.ok(existsSync(join(treeOf(w), 'scratch.txt')));
  assert.equal(await hasBranch(w, 'fr/0001'), false);
});

test('FR 0058 R1: post_merge runs on the FR although a person left the worktree on another commit', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\n  post_merge: test -f src/a.ts\nmerge: manual`), frs: FILES });
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.mergeByHand(1);
  // A commit of its own on top of the base: neither before nor after fr/0001.
  await w.repo.git.out(['checkout', '--quiet', '-b', 'mine', 'origin/main'], { cwd: treeOf(w) });
  writeFileSync(join(treeOf(w), 'mine.txt'), 'mine\n');
  await w.repo.git.out(['add', 'mine.txt'], { cwd: treeOf(w) });
  await w.repo.git.out(['commit', '--quiet', '-m', 'docs: mine'], { cwd: treeOf(w) });
  writeFileSync(join(treeOf(w), 'scratch.txt'), 'mine\n');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(events(w, 'post_merge_ok').length, 1);
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(await status(w, treeOf(w)), '?? scratch.txt');
  assert.equal(await hasBranch(w, 'mine'), true);
  assert.equal(await hasBranch(w, 'fr/0001'), false);
});

/** FR 0001 merged by a person, post_merge still to come, and a commit in the clone the core has not taken. */
async function lateCommit(t: TestContext): Promise<{ w: World; late: string }> {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\n  post_merge: test -f late.txt\nmerge: manual`), frs: FILES });
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.mergeByHand(1);
  writeFileSync(join(cloneOf(w), 'late.txt'), 'late\n');
  await w.repo.git.out(['add', 'late.txt'], { cwd: cloneOf(w) });
  await w.repo.git.out(['commit', '--quiet', '-m', 'docs: late'], { cwd: cloneOf(w) });
  return { w, late: await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: cloneOf(w) }) };
}

const shaOf = (w: World, ref: string) => w.repo.git.out(['rev-parse', ref], { cwd: w.repo.work });

test('FR 0058 R1: a folder git no longer lists is no worktree: the checkout of the person never moves', async (t) => {
  const { w } = await lateCommit(t);
  const before = await shaOf(w, 'refs/heads/main');
  await w.repo.git.out(['worktree', 'remove', '--force', treeOf(w)], { cwd: w.repo.work });
  mkdirSync(treeOf(w), { recursive: true });
  writeFileSync(join(treeOf(w), '.DS_Store'), 'x');
  await assert.rejects(w.run(), /FR 0001 has no worktree/);
  assert.equal(await shaOf(w, 'refs/heads/main'), before);
});

test("FR 0058 R1: a late commit in the clone never moves a person's branch in the worktree, and the FR is finished", async (t) => {
  for (const own of [false, true]) {
    const { w } = await lateCommit(t);
    // Behind the FR, where a fast-forward would go through; or with a commit of its own, where git refuses it.
    await w.repo.git.out(['checkout', '--quiet', '-b', 'mine', `${await shaOf(w, 'refs/heads/fr/0001')}~1`], { cwd: treeOf(w) });
    if (own) await w.repo.git.out(['commit', '--quiet', '--allow-empty', '-m', 'docs: mine'], { cwd: treeOf(w) });
    const mine = await shaOf(w, 'refs/heads/mine');
    assert.equal((await w.run()).end, 'idle');
    assert.equal(events(w, 'post_merge_ok').length, 1);
    assert.equal(readFrState(w.r, '0001')?.status, 'complete');
    assert.equal(await shaOf(w, 'refs/heads/mine'), mine);
  }
});

test("FR 0058 R1: a commit on a detached HEAD of a clean worktree stays on a branch, which the notice names", async (t) => {
  const w = await waiting(t);
  await w.repo.git.out(['checkout', '--quiet', '--detach'], { cwd: treeOf(w) });
  await w.repo.git.out(['commit', '--quiet', '--allow-empty', '-m', 'docs: mine'], { cwd: treeOf(w) });
  const mine = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: treeOf(w) });
  await w.mergeByHand(1);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(existsSync(treeOf(w)), false);
  assert.equal(await hasBranch(w, 'fr/0001'), false);
  assert.equal(await shaOf(w, 'refs/heads/fr/0001-kept-1'), mine);
  assert.match(w.channel.notices.find((n) => n.event === 'merged')?.line ?? '', /fr\/0001-kept-1/);
  assert.equal(events(w, 'commits-kept').length, 1);
  assert.deepEqual(events(w, 'left'), [], 'no folder stayed');
});

test('FR 0058 R1.3, R3.2: commands that change nothing: both folders go, nothing is recorded or said', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\n  pr: "true"\n  post_merge: "true"`), frs: FILES });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(existsSync(treeOf(w)), false);
  assert.equal(existsSync(cloneOf(w)), false);
  assert.deepEqual(events(w, 'left'), []);
  assert.deepEqual(events(w, 'clone-changed'), []);
  assert.ok(events(w, 'post_merge_ok').length === 1);
});

test('FR 0058 R2.1, R2.2: what stays is said once, after merged, with its path and changes; a later run says nothing', async (t) => {
  const w = await waiting(t);
  rmSync(join(cloneOf(w), 'package.json'));
  await w.mergeByHand(1);
  assert.equal((await w.run()).end, 'idle');
  const kinds = w.channel.notices.map((n) => [n.event, n.fr]);
  const merged = kinds.findIndex(([event]) => event === 'merged');
  const infos = w.channel.notices.filter((n) => n.event === 'info' && n.fr === '0001');
  assert.equal(infos.length, 1);
  assert.deepEqual(kinds[merged + 1], ['info', '0001'], 'right after merged');
  assert.ok(infos[0]?.line.includes(cloneOf(w)), infos[0]?.line);
  assert.ok(infos[0]?.line.includes(' D package.json'), infos[0]?.line);
  assert.doesNotMatch(infos[0]?.line ?? '', /post_merge|worktrees/, 'no command recorded, and the worktree is gone');
  assert.match(infos[0]?.next ?? '', /egon cleanup/);
  assert.equal(events(w, 'left').length, 1);
  assert.equal(events(w, 'left')[0]?.fr, '0001');

  const before = w.channel.notices.length;
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.channel.notices.slice(before).filter((n) => n.fr === '0001'), []);
  assert.equal(events(w, 'left').length, 1);
});

test('FR 0058 R2: the notice names the first ten changes, and an odd character of a name as \\uXXXX', async (t) => {
  const w = await waiting(t);
  for (let i = 10; i < 22; i += 1) writeFileSync(join(cloneOf(w), `x${i}.txt`), '');
  writeFileSync(join(cloneOf(w), 'a\nb.txt'), '');
  await w.mergeByHand(1);
  await w.run();
  const line = w.channel.notices.find((n) => n.event === 'info' && n.fr === '0001')?.line ?? '';
  assert.equal(line.match(/\?\? /g)?.length, 10);
  assert.ok(line.includes('?? a\\u000ab.txt'), line);
  assert.doesNotMatch(line, /\n/);
});

test('FR 0058 R2.3: autonomous, the next step names egon host do cleanup', async (t) => {
  const { w, host } = await autonomousWorld(t, { profile: profileText(`${VERIFY}\n  post_merge: rm package.json`), frs: FILES });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.ok(existsSync(join(host, 'work', '0001', '.git')));
  const info = w.channel.notices.find((n) => n.event === 'info' && n.fr === '0001');
  assert.match(info?.next ?? '', /egon host do cleanup/);
});

test('FR 0058 R3.1: post_merge deletes a tracked file: recorded, passed all the same, and named in the notice', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\n  post_merge: rm package.json`), frs: FILES });
  assert.equal((await w.run()).end, 'idle');
  const changed = events(w, 'clone-changed');
  assert.equal(changed.length, 1);
  assert.equal(changed[0]?.fr, '0001');
  assert.match(changed[0]?.detail ?? '', /^post_merge\b.* D package\.json$/);
  assert.equal(events(w, 'post_merge_ok').length, 1);
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.match(w.channel.notices.find((n) => n.event === 'info' && n.fr === '0001')?.line ?? '', /post_merge/);
});

test('FR 0058 R3.3: a change that was there before the command is not recorded as its own', async (t) => {
  const w = await makeFrWorktree(t, { state: true, files: { 'a.txt': 'a\n' }, profile: profileText('commands:\n  verify: touch b.txt') });
  const frc = await w.open();
  await prepareWork(w.ctx, frc);
  rmSync(join(frc.work, 'a.txt'));
  assert.equal((await execProfileCommand(w.ctx, frc, 'verify')).ok, true);
  const [event, ...more] = events(w, 'clone-changed');
  assert.deepEqual(more, []);
  assert.match(event?.detail ?? '', /^verify\b.*\?\? b\.txt$/);
  assert.doesNotMatch(event?.detail ?? '', /a\.txt/);
  // The same command again changes nothing more.
  await execProfileCommand(w.ctx, frc, 'verify');
  assert.equal(events(w, 'clone-changed').length, 1);
});

test('FR 0058 R3: a red command is recorded too and stays red; a clone that cannot be read after a command changes no result', async (t) => {
  const w = await makeFrWorktree(t, { state: true, profile: profileText('commands:\n  verify: touch b.txt; exit 3\n  pr: mv .git/HEAD .git/gone') });
  const frc = await w.open();
  const red = await execProfileCommand(w.ctx, frc, 'verify');
  assert.deepEqual([red.ok, red.exitCode], [false, 3]);
  assert.equal(events(w, 'clone-changed').length, 1);
  assert.equal((await execProfileCommand(w.ctx, frc, 'pr')).ok, true);
  assert.equal(events(w, 'clone-changed').length, 1);
});

test("FR 0058 R3: a session's own call records nothing", async (t) => {
  const w = await makeFrWorktree(t, { state: true, profile: profileText('commands:\n  verify: touch b.txt') });
  const session = await w.session();
  assert.equal(await main(['exec', 'verify'], session.ctx), EXIT.ok);
  assert.ok(existsSync(join(session.work, 'b.txt')));
  assert.deepEqual(events(w, 'clone-changed'), []);
});

test('FR 0058 R5.1: merged by a person and not finished yet: the stage is deploy, in egon status too', async (t) => {
  const w = await waiting(t);
  assert.equal(readFrState(w.r, '0001')?.stage, 'review');
  await w.mergeByHand(1);
  w.fake.failOn = (a) => a[3] === 'DELETE' && /git\/refs/.test(a[4] ?? '');
  await assert.rejects(w.run(), /injected failure/);
  assert.deepEqual([readFrState(w.r, '0001')?.stage, readFrState(w.r, '0001')?.status], ['deploy', 'running']);
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  await main(['status'], ctx);
  assert.match(ctx.captured.stdout.join('\n'), /^FR 0001: deploy \/ running/m);
});

test('FR 0058 R5: merged by egon, the stage is deploy before post_merge has a result', async (t) => {
  const w = await makeWorld(t);
  let merged = false;
  w.fake.failOn = (a) => {
    if (a[0] === 'pr' && a[1] === 'merge') merged = true;
    return merged && /check-runs/.test(a[4] ?? '');
  };
  await assert.rejects(w.run(), /injected failure/);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal(readFrState(w.r, '0001')?.stage, 'deploy');
});

test('FR 0058 R5: merged by a person with the worktree gone: the stage is deploy although the run cannot go on', async (t) => {
  const w = await waiting(t);
  await w.mergeByHand(1);
  rmSync(treeOf(w), { recursive: true, force: true });
  await assert.rejects(w.run(), /worktree/);
  assert.equal(readFrState(w.r, '0001')?.stage, 'deploy');
});
