import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { locateRepo } from '../core/repo.ts';
import { initialFrState, updateFrState, writeFrState, type Status } from '../core/state.ts';
import { testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';

/** A repository with origin, as the core lays it out; FRs get worktrees, branches and run state. */
async function world(t: TestContext, env: Record<string, string> = {}) {
  const repo = await makeRepo(t);
  appendFileSync(join(repo.work, '.git', 'info', 'exclude'), '.egon/\n');
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, ...env } });
  const r = await locateRepo(ctx);
  const git = (args: string[], cwd = repo.work) => repo.git.out(args, { cwd });
  const path = (name: string) => join(r.worktreesDir, name);
  return {
    repo,
    ctx,
    r,
    git,
    path,
    state(id: string, status: Status) {
      writeFrState(r, initialFrState({ id, base: 'main', baseSha: 'b', worktree: path(id), startedAt: '2026-12-03T09:00:00.000Z' }));
      updateFrState(r, id, (s) => ({ ...s, status }), new Date('2026-12-03T10:00:00.000Z'));
    },
    async worktree(name: string, branch = `fr/${name}`) {
      await git(['worktree', 'add', '--quiet', '-b', branch, path(name), 'HEAD']);
    },
    /** A folder under .egon/worktrees/ that git does not know, with these files. */
    folder(name: string, files: Record<string, string>) {
      mkdirSync(path(name), { recursive: true });
      for (const [file, content] of Object.entries(files)) writeFileSync(join(path(name), file), content);
    },
    async branches(): Promise<string[]> {
      return (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/fr/'])).split('\n').filter((b) => b !== '');
    },
    async cleanup(...args: string[]) {
      ctx.captured.stdout.length = 0;
      ctx.captured.stderr.length = 0;
      const code = await main(['cleanup', ...args], ctx);
      return { code, out: ctx.captured.stdout.join('\n'), err: ctx.captured.stderr.join('\n') };
    },
  };
}

test('T1: a folder git does not list, with only .DS_Store: listed first, removed with --yes', async (t) => {
  const w = await world(t);
  w.folder('0005', { '.DS_Store': 'finder' });
  const dry = await w.cleanup();
  assert.equal(dry.code, EXIT.ok);
  assert.match(dry.out, /^would remove: \.egon\/worktrees\/0005 \(git does not list it; only macOS's own files\)$/m);
  assert.match(dry.out, /egon cleanup --yes removes 1 item\(s\)\./);
  assert.ok(existsSync(w.path('0005')), 'without --yes nothing changes');
  const yes = await w.cleanup('--yes');
  assert.equal(yes.code, EXIT.ok);
  assert.match(yes.out, /^removed: \.egon\/worktrees\/0005/m);
  assert.equal(existsSync(w.path('0005')), false);
});

test('T2: such a folder with a file of its own is kept and the file named', async (t) => {
  const w = await world(t);
  w.folder('0005', { '.DS_Store': 'finder', 'notes.txt': 'mine' });
  const dry = await w.cleanup();
  assert.match(dry.out, /^keep: \.egon\/worktrees\/0005 \(git does not list it, but it holds files: notes\.txt\)$/m);
  assert.match(dry.out, /Nothing to clean up\./);
  await w.cleanup('--yes');
  assert.ok(existsSync(join(w.path('0005'), 'notes.txt')));
});

test('T3: worktrees of finished FRs go; running, waiting and Failed ones stay', async (t) => {
  const w = await world(t);
  const statuses: [string, Status][] = [['0001', 'complete'], ['0002', 'blocked'], ['0003', 'failed'], ['0004', 'running'], ['0006', 'waiting_input'], ['0007', 'waiting_approval']];
  for (const [id, status] of statuses) {
    await w.worktree(id);
    w.state(id, status);
  }
  const dry = await w.cleanup();
  assert.match(dry.out, /^would remove: \.egon\/worktrees\/0001 \(FR 0001 is complete\)$/m);
  assert.match(dry.out, /^would remove: \.egon\/worktrees\/0002 \(FR 0002 is blocked\)$/m);
  for (const [id, status] of statuses.slice(2)) assert.match(dry.out, new RegExp(`^keep: \\.egon/worktrees/${id} \\(FR ${id} is ${status}\\)$`, 'm'));
  await w.cleanup('--yes');
  assert.equal(existsSync(w.path('0001')), false);
  assert.equal(existsSync(w.path('0002')), false);
  for (const [id] of statuses.slice(2)) assert.ok(existsSync(w.path(id)), id);
  // The complete FR's branch went with its worktree; a blocked FR's branch stays.
  assert.deepEqual(await w.branches(), ['fr/0002', 'fr/0003', 'fr/0004', 'fr/0006', 'fr/0007']);
});

test('T4: the worktree of a finished FR with an uncommitted change is kept, the change named', async (t) => {
  const w = await world(t);
  await w.worktree('0001');
  w.state('0001', 'complete');
  writeFileSync(join(w.path('0001'), 'draft.ts'), 'work\n');
  const dry = await w.cleanup();
  assert.match(dry.out, /^keep: \.egon\/worktrees\/0001 \(uncommitted changes: draft\.ts\)$/m);
  assert.match(dry.out, /^keep: branch fr\/0001 \(checked out in \.egon\/worktrees\/0001\)$/m);
  await w.cleanup('--yes');
  assert.ok(existsSync(join(w.path('0001'), 'draft.ts')));
  assert.deepEqual(await w.branches(), ['fr/0001']);
});

test('T5: a local fr/<id> goes only when its FR is complete and origin no longer has it; blocked work never', async (t) => {
  const w = await world(t);
  for (const b of ['fr/0005', 'fr/0006', 'fr/0007', 'fr/0008', 'fr/0002-blocked-1']) await w.git(['branch', b]);
  await w.git(['push', '--quiet', 'origin', 'fr/0006']);
  w.state('0005', 'complete');
  w.state('0006', 'complete');
  w.state('0008', 'blocked');
  w.state('0002', 'blocked');
  const dry = await w.cleanup();
  assert.match(dry.out, /^would remove: branch fr\/0005 \(FR 0005 is complete; origin no longer has it\)$/m);
  assert.match(dry.out, /^keep: branch fr\/0006 \(origin still has it\)$/m);
  assert.match(dry.out, /^keep: branch fr\/0007 \(no run state\)$/m);
  assert.match(dry.out, /^keep: branch fr\/0008 \(FR 0008 is blocked\)$/m);
  assert.match(dry.out, /^keep: branch fr\/0002-blocked-1 \(the work of a blocked FR, kept for a person\)$/m);
  await w.cleanup('--yes');
  assert.deepEqual(await w.branches(), ['fr/0002-blocked-1', 'fr/0006', 'fr/0007', 'fr/0008']);
});

test('T6: the old worktree base goes when clean; the agent verifies the base in its clone now', async (t) => {
  const w = await world(t);
  await w.git(['worktree', 'add', '--quiet', '--detach', w.path('base'), 'HEAD']);
  const dry = await w.cleanup();
  assert.match(dry.out, /^would remove: \.egon\/worktrees\/base \(the old worktree for verify on the base; the agent verifies the base in a clone now\)$/m);
  await w.cleanup('--yes');
  assert.ok(!existsSync(w.path('base')));
});

test('T6b: the agent\'s clones: the base stays; one of a finished FR goes when clean; running and dirty ones stay', async (t) => {
  const w = await world(t);
  const work = join(w.r.main, '.egon', 'work');
  const clone = async (name: string) => w.git(['clone', '--quiet', '--no-local', w.repo.work, join(work, name)], w.repo.root);
  mkdirSync(work, { recursive: true });
  await clone('base');
  await clone('0001');
  await clone('0002');
  await clone('0003');
  w.state('0001', 'complete');
  w.state('0002', 'running');
  w.state('0003', 'blocked');
  writeFileSync(join(work, '0003', 'notes.txt'), 'left by the session');
  const dry = await w.cleanup();
  assert.match(dry.out, /^keep: \.egon\/work\/base \(the agent's clone for verify on the base\)$/m);
  assert.match(dry.out, /^would remove: \.egon\/work\/0001 \(FR 0001 is complete\)$/m);
  assert.match(dry.out, /^keep: \.egon\/work\/0002 \(FR 0002 is running\)$/m);
  assert.match(dry.out, /^keep: \.egon\/work\/0003 \(uncommitted changes: notes\.txt\)$/m);
  await w.cleanup('--yes');
  assert.deepEqual(['base', '0001', '0002', '0003'].map((n) => existsSync(join(work, n))), [true, false, true, true]);
});

test('T7: refused inside a session, like every writing command', async (t) => {
  const w = await world(t, { EGON_SESSION: 'build' });
  w.folder('0005', { '.DS_Store': 'finder' });
  const r = await w.cleanup('--yes');
  assert.equal(r.code, EXIT.refused);
  assert.match(r.err, /refused inside a session \(build\)/);
  assert.ok(existsSync(w.path('0005')));
});

test('T8: refused while a living process holds the lock; nothing removed', async (t) => {
  const w = await world(t);
  w.folder('0005', { '.DS_Store': 'finder' });
  mkdirSync(w.r.stateDir, { recursive: true });
  writeFileSync(join(w.r.stateDir, 'lock'), JSON.stringify({ pid: process.ppid, host: hostname(), command: 'run', since: '2026-12-03T09:00:00.000Z' }));
  const r = await w.cleanup('--yes');
  assert.equal(r.code, EXIT.refused);
  assert.match(r.err, /another egon process holds this repository: 'run'/);
  assert.ok(existsSync(w.path('0005')));
});

test('git worktree prune runs after removing: a worktree whose folder is gone is no longer listed', async (t) => {
  const w = await world(t);
  await w.worktree('0001');
  w.state('0001', 'running');
  w.folder('0005', { '.DS_Store': 'finder' });
  // A person deleted the folder of a registered worktree by hand.
  await w.git(['worktree', 'add', '--quiet', '--detach', join(w.repo.root, 'gone'), 'HEAD']);
  rmSync(join(w.repo.root, 'gone'), { recursive: true, force: true });
  await w.cleanup('--yes');
  assert.doesNotMatch(await w.git(['worktree', 'list', '--porcelain']), /gone/);
});

test('egon help lists cleanup', async () => {
  const ctx = testCtx();
  assert.equal(await main(['help'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.join('\n'), /^ {2}cleanup \[--yes\]\n {6}remove what finished FRs left behind/m);
});
