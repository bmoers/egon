import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Failure } from '../core/errors.ts';
import { locateRepo } from '../core/repo.ts';
import { isWorktree, removeWorktree } from '../core/worktree.ts';
import { testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';

async function withWorktree(t: Parameters<typeof makeRepo>[0]) {
  const repo = await makeRepo(t);
  repo.write({ 'a.txt': 'a\n' });
  await repo.commit('chore: a');
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const tree = join(r.worktreesDir, '0001');
  await repo.git.out(['worktree', 'add', '--quiet', '-b', 'fr/0001', tree], { cwd: repo.work });
  return { repo, ctx, r, tree };
}

test('removeWorktree removes a clean worktree', async (t) => {
  const { ctx, r, tree } = await withWorktree(t);
  assert.deepEqual(await removeWorktree(ctx, r, tree), []);
  assert.equal(existsSync(tree), false);
  assert.equal(await isWorktree(ctx, r, tree), false);
});

test('an untracked .DS_Store Finder wrote into the worktree is no change: the worktree goes', async (t) => {
  // The test repositories ignore nothing: like a person without a global ignore for it.
  const { ctx, r, tree } = await withWorktree(t);
  mkdirSync(join(tree, 'src'), { recursive: true });
  writeFileSync(join(tree, '.DS_Store'), 'x');
  writeFileSync(join(tree, 'src', '.DS_Store'), 'x');
  assert.deepEqual(await removeWorktree(ctx, r, tree), []);
  assert.equal(existsSync(tree), false);
});

test('removeWorktree keeps a worktree with uncommitted changes and names them', async (t) => {
  const { ctx, r, tree } = await withWorktree(t);
  writeFileSync(join(tree, 'a.txt'), 'changed\n');
  assert.deepEqual(await removeWorktree(ctx, r, tree), [' M a.txt']);
  assert.equal(existsSync(join(tree, 'a.txt')), true);
});

test('a folder left with only .DS_Store after git unregistered the worktree is removed (Finder)', async (t) => {
  const { repo, ctx, r, tree } = await withWorktree(t);
  // What a failed `git worktree remove` leaves when Finder writes into the folder meanwhile.
  await repo.git.out(['worktree', 'remove', tree], { cwd: repo.work });
  mkdirSync(join(tree, 'src'), { recursive: true });
  writeFileSync(join(tree, '.DS_Store'), 'x');
  writeFileSync(join(tree, 'src', '.DS_Store'), 'x');
  assert.deepEqual(await removeWorktree(ctx, r, tree), []);
  assert.equal(existsSync(tree), false);
});

test('a folder that is no worktree but holds other files is not removed', async (t) => {
  const { repo, ctx, r, tree } = await withWorktree(t);
  await repo.git.out(['worktree', 'remove', tree], { cwd: repo.work });
  mkdirSync(tree, { recursive: true });
  writeFileSync(join(tree, 'notes.md'), 'mine\n');
  await assert.rejects(removeWorktree(ctx, r, tree), (e: unknown) => e instanceof Failure && /notes\.md/.test(e.message));
  assert.equal(existsSync(join(tree, 'notes.md')), true);
});

test('a worktree whose folder a person deleted is pruned', async (t) => {
  const { ctx, r, tree } = await withWorktree(t);
  rmSync(tree, { recursive: true, force: true });
  assert.equal(await isWorktree(ctx, r, tree), true);
  assert.deepEqual(await removeWorktree(ctx, r, tree), []);
  assert.equal(await isWorktree(ctx, r, tree), false);
});
