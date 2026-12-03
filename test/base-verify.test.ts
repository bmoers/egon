// The core's worktree for `verify` on the base (.egon/worktrees/base): what a person or Finder
// may have done to it must never let git answer for the main checkout instead.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseWorktree, verifyBase } from '../core/base-verify.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { testCtx } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

async function world(t: TestContext) {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const profile = parseProfile(profileText('commands:\n  verify: "test -f README.md"'));
  const git = (args: string[], cwd = repo.work) => repo.git.out(args, { cwd });
  const first = await git(['rev-parse', 'HEAD']);
  repo.write({ 'README.md': '# test, two\n' });
  const second = await repo.commit('docs: two');
  const path = baseWorktree(r);
  return { repo, ctx, r, profile, git, first, second, path };
}

test('the base worktree: made on the first verify, moved to the next base commit', async (t) => {
  const w = await world(t);
  assert.equal((await verifyBase(w.ctx, w.r, w.profile, w.first)).ok, true);
  assert.equal(await w.git(['rev-parse', 'HEAD'], w.path), w.first);
  assert.equal((await verifyBase(w.ctx, w.r, w.profile, w.second)).ok, true);
  assert.equal(await w.git(['rev-parse', 'HEAD'], w.path), w.second);
});

test('deleted by hand while git still lists it: made again, not refused as registered', async (t) => {
  const w = await world(t);
  await verifyBase(w.ctx, w.r, w.profile, w.first);
  rmSync(w.path, { recursive: true, force: true });
  assert.equal((await verifyBase(w.ctx, w.r, w.profile, w.second)).ok, true);
  assert.equal(await w.git(['rev-parse', 'HEAD'], w.path), w.second);
});

test('only .DS_Store left where it was: made again; the main checkout stays on its branch', async (t) => {
  const w = await world(t);
  await verifyBase(w.ctx, w.r, w.profile, w.first);
  rmSync(w.path, { recursive: true, force: true });
  await w.git(['worktree', 'prune']);
  mkdirSync(w.path, { recursive: true });
  writeFileSync(join(w.path, '.DS_Store'), 'finder');
  assert.equal((await verifyBase(w.ctx, w.r, w.profile, w.second)).ok, true);
  assert.equal(await w.git(['rev-parse', '--abbrev-ref', 'HEAD']), 'main', 'the person\'s checkout is untouched');
  assert.equal(await w.git(['rev-parse', 'HEAD'], w.path), w.second);
  assert.equal(await w.git(['rev-parse', '--show-toplevel'], w.path), w.path.replace(/\/$/, ''));
});

test('a folder with files of its own where the worktree was: refused, nothing touched', async (t) => {
  const w = await world(t);
  mkdirSync(w.path, { recursive: true });
  writeFileSync(join(w.path, 'notes.txt'), 'mine');
  await assert.rejects(verifyBase(w.ctx, w.r, w.profile, w.second), /is no worktree of git, but holds files: notes\.txt/);
  assert.equal(await w.git(['rev-parse', '--abbrev-ref', 'HEAD']), 'main');
  assert.ok(existsSync(join(w.path, 'notes.txt')));
});
