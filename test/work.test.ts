// The agent's clone of an FR (ADR-010 §2.4): the two crossings of a session. Before it, the
// clone follows the core; after it, the core takes the clone's branch and judges it with its own
// git. What went apart is for a person.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readEvents } from './helpers/events.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';
import { prepareWork, removeWork, takeWork, takenRef, workState } from '../core/work.ts';

test('prepareWork: a clone of its own on fr/<id> at the core\'s commit, origin/<base> as the core has it', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const frc = await w.open();
  const git = (args: string[], cwd = frc.work) => w.repo.git.out(args, { cwd });
  const sha = await prepareWork(w.ctx, frc);
  assert.equal(frc.work, join(w.r.main, '.egon', 'work', '0001'));
  assert.equal(sha, await git(['rev-parse', 'HEAD'], w.worktree));
  assert.equal(await git(['rev-parse', 'HEAD']), sha);
  assert.equal(await git(['rev-parse', '--abbrev-ref', 'HEAD']), 'fr/0001');
  assert.equal(await git(['rev-parse', 'origin/main']), await git(['rev-parse', 'origin/main'], w.worktree));
  // A clone, not a worktree: its own objects, the core's repository as its origin.
  assert.equal(await git(['rev-parse', '--path-format=absolute', '--git-common-dir']), join(frc.work, '.git'));
  assert.equal(await git(['remote', 'get-url', 'origin']), w.r.main);
  assert.equal(await git(['worktree', 'list', '--porcelain'], w.r.main).then((l) => l.includes('.egon/work/')), false);
});

test('a plain git fetch in the clone gets what the core fetches: origin/<base> is never set back to the core\'s local main', async (t) => {
  // A session's `git fetch` set origin/main back to where the core's repository was made, and the
  // session put it right with update-ref (a client project, 2026-12-14): git's refspec of a clone
  // maps the source's local branches.
  const w = await makeFrWorktree(t, { state: true });
  const frc = await w.open();
  const git = (args: string[], cwd = frc.work) => w.repo.git.out(args, { cwd });
  // The core's origin/main goes on; its local main stays where it was.
  const ahead = await git(['commit-tree', 'origin/main^{tree}', '-p', 'origin/main', '-m', 'elsewhere'], w.r.main);
  await git(['update-ref', 'refs/remotes/origin/main', ahead], w.r.main);
  assert.notEqual(await git(['rev-parse', 'refs/heads/main'], w.r.main), ahead);
  await prepareWork(w.ctx, frc);
  assert.equal(await git(['config', '--get-all', 'remote.origin.fetch']), '+refs/heads/fr/0001:refs/remotes/origin/fr/0001\n+refs/remotes/origin/main:refs/remotes/origin/main');
  await git(['fetch', '--quiet']);
  assert.equal(await git(['rev-parse', 'refs/remotes/origin/main']), ahead);
  assert.equal(await git(['rev-parse', 'refs/remotes/origin/fr/0001']), await git(['rev-parse', 'fr/0001'], w.r.main));
  // Again on the next prepare: the same two, not more.
  await prepareWork(w.ctx, frc);
  assert.equal((await git(['config', '--get-all', 'remote.origin.fetch'])).split('\n').length, 2);
});

test('the core went on (finalize, catch-up): the clone follows on the next prepare', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const frc = await w.open();
  await prepareWork(w.ctx, frc);
  w.write({ 'README.md': 'the core changed this\n' });
  const core = await w.commit('chore(fr): finalize 0001');
  assert.equal(await prepareWork(w.ctx, frc), core);
  assert.equal((await workState(w.ctx, frc)).head, core);
});

test('a session committed and the run ended before the core took it: the next prepare takes it', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const frc = await w.open();
  await prepareWork(w.ctx, frc);
  writeFileSync(join(frc.work, 'src.txt'), 'built\n');
  await w.repo.git.out(['add', '-A'], { cwd: frc.work });
  await w.repo.git.out(['commit', '--quiet', '-m', 'feat: built'], { cwd: frc.work });
  const built = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: frc.work });
  assert.equal(await prepareWork(w.ctx, frc), built);
  assert.equal(await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.worktree }), built);
  assert.ok(readEvents(w.r).some((e) => e.event === 'work-taken'));
});

test('takeWork: the core takes the clone\'s branch, a rewritten one too; never over a worktree that moved', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const frc = await w.open();
  const synced = await prepareWork(w.ctx, frc);
  const commit = async (file: string, message: string, ...extra: string[]) => {
    writeFileSync(join(frc.work, file), `${message}\n`);
    await w.repo.git.out(['add', '-A'], { cwd: frc.work });
    await w.repo.git.out(['commit', '--quiet', ...extra, '-m', message], { cwd: frc.work });
    return w.repo.git.out(['rev-parse', 'HEAD'], { cwd: frc.work });
  };
  const first = await commit('a.txt', 'feat: a');
  assert.equal(await takeWork(w.ctx, frc, synced), first);
  // The session amends its own commit: as before clones, the checks after it judge that.
  const amended = await commit('a.txt', 'feat: a, amended', '--amend');
  assert.equal(await takeWork(w.ctx, frc, first), amended);
  assert.equal(await w.repo.git.out(['rev-parse', `${takenRef('0001')}`], { cwd: w.r.main }), amended);

  // A person committed in the core's worktree while the session ran: nothing is taken.
  w.write({ 'mine.txt': 'by hand\n' });
  const mine = await w.commit('docs: by hand');
  await commit('b.txt', 'feat: b');
  await assert.rejects(takeWork(w.ctx, frc, amended), /moved from .* to .* while the session ran/);
  assert.equal(await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.worktree }), mine);
  // And the next prepare finds them apart.
  await assert.rejects(prepareWork(w.ctx, frc), /went apart/);
});

test('a clone on another branch is for a person', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const frc = await w.open();
  await prepareWork(w.ctx, frc);
  await w.repo.git.out(['checkout', '--quiet', '-b', 'elsewhere'], { cwd: frc.work });
  await assert.rejects(prepareWork(w.ctx, frc), /is on refs\/heads\/elsewhere, not on fr\/0001/);
});

test('removeWork: a clean clone goes; one with uncommitted changes stays and names them', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const frc = await w.open();
  await prepareWork(w.ctx, frc);
  writeFileSync(join(frc.work, 'left.txt'), 'left\n');
  writeFileSync(join(frc.work, '.DS_Store'), 'finder');
  assert.deepEqual(await removeWork(w.ctx, frc.agent, frc.work), ['?? left.txt']);
  assert.ok(existsSync(frc.work));
  await w.repo.git.out(['clean', '--quiet', '-f', '--', 'left.txt'], { cwd: frc.work });
  assert.deepEqual(await removeWork(w.ctx, frc.agent, frc.work), []);
  assert.ok(!existsSync(frc.work));
});
