// A git call the core ended at its time limit says so, with the seconds (FR 0045 R3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { originDefaultBranch, fetchOrigin, type Repo } from '../core/repo.ts';
import { GitHub } from '../core/github/client.ts';
import { pushBranch } from '../core/steps/publish.ts';
import { Git } from '../core/wrap/git.ts';
import { run, type RunResult } from '../core/wrap/proc.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';

const REPO = { main: '/core' } as Repo;
const WORDS = (seconds: number) => `egon ended the call after ${seconds} seconds, its time limit`;

/** What the process wrapper gives back for a call it ended at its limit. */
const cut = (stderr = ''): RunResult => ({ ...result('', 0, stderr), code: null, signal: 'SIGTERM', timedOut: true });

/** A core whose git answers `answer` to every call. */
function answering(answer: RunResult) {
  const { runner } = fakeRunner(async () => answer);
  const ctx = testCtx();
  Object.assign(ctx, { git: new Git('git', { PATH: '/bin' }, runner) });
  return ctx;
}

const message = async (failing: Promise<unknown>): Promise<string> => {
  try {
    await failing;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('nothing failed');
};

test('FR 0045 R3.1: the fetch of origin ended at its limit says so, with the seconds', async () => {
  assert.equal(await message(fetchOrigin(answering(cut()), REPO)), `git fetch origin failed: ${WORDS(120)}`);
});

test('FR 0045 R3.2: a push ended at its limit names the push, the limit and the seconds', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  w.write({ 'src/a.ts': 'export const a = 1;\n' });
  await w.commit('feat: a');
  await run('git', ['push', '--quiet', 'origin', 'origin/main:refs/heads/fr/0001'], { cwd: w.worktree, env: w.repo.env });
  const ctx = testCtx({ cwd: w.worktree, env: w.repo.env });
  Object.assign(ctx, { git: new Git('git', w.repo.env, async (command, args, options) => (args.includes('push') ? cut() : run(command, args, options))) });
  const said = await message(pushBranch(ctx, await w.open(), new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined)));
  assert.equal(said, `push of fr/0001 failed: ${WORDS(300)}`);
});

test('FR 0045 R3.3: what git wrote before the limit stays in the text', async () => {
  const said = await message(fetchOrigin(answering(cut('remote: Enumerating objects\n')), REPO));
  assert.ok(said.startsWith('git fetch origin failed: '), said);
  assert.ok(said.includes(WORDS(120)), said);
  assert.ok(said.includes('remote: Enumerating objects'), said);
});

test('FR 0045 R3.4: a failure of git\'s own reads as before and names no time limit', async () => {
  const said = await message(fetchOrigin(answering(result('', 128, 'fatal: unable to access\n')), REPO));
  assert.equal(said, 'git fetch origin failed: fatal: unable to access');
});

test('FR 0045 R3: a call whose error git\'s wrapper words says the limit too, and never ends at a colon', async () => {
  const said = await message(originDefaultBranch(answering(cut()), REPO));
  assert.equal(said, `git ls-remote --symref origin HEAD: ${WORDS(60)}`);
  const git = answering(cut()).git;
  assert.equal(await message(git.ok(['fetch', 'origin'], { cwd: '/', timeoutMs: 120_000 })), `git fetch origin: ${WORDS(120)}`);
  assert.equal(await message(git.bytes(['fetch', 'origin'], { cwd: '/', timeoutMs: 120_000 })), `git fetch origin: ${WORDS(120)}`);
  assert.equal((await git.runAs(['fetch', 'origin'], { cwd: '/', timeoutMs: 60_000 })).stderr, WORDS(60));
});
