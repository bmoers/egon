import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitHub } from '../core/github/client.ts';
import { uncommitted } from '../core/checks/range.ts';
import { locateRepo } from '../core/repo.ts';
import { pushBranch } from '../core/steps/publish.ts';
import { Git } from '../core/wrap/git.ts';
import { run } from '../core/wrap/proc.ts';
import { fakeRunner, result, tempDir, testCtx } from './helpers/ctx.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';

test('the git wrapper: no global or system config, gh for github.com, env config kept; the person\'s own for reading', async () => {
  const { runner, calls } = fakeRunner(async () => result('Bo\n'));
  const git = new Git('git', { PATH: '/bin', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'T' }, runner);
  await git.run(['status'], { cwd: '/' });
  const env = calls[0]?.options.env ?? {};
  assert.equal(env['GIT_CONFIG_GLOBAL'], '/dev/null');
  assert.equal(env['GIT_CONFIG_NOSYSTEM'], '1');
  assert.equal(env['GIT_CONFIG_COUNT'], '3');
  assert.equal(env['GIT_CONFIG_KEY_0'], 'user.name');
  assert.deepEqual([env['GIT_CONFIG_KEY_1'], env['GIT_CONFIG_VALUE_1'], env['GIT_CONFIG_KEY_2'], env['GIT_CONFIG_VALUE_2']], [
    'credential.https://github.com.helper',
    '',
    'credential.https://github.com.helper',
    '!gh auth git-credential',
  ]);
  assert.equal(await git.userConfig('user.name', '/'), 'Bo');
  assert.equal(calls[1]?.options.env?.['GIT_CONFIG_GLOBAL'], undefined, 'reading uses the person\'s own config');
  git.setIdentity({ name: 'Bo', email: 'bo@example.test' });
  await git.run(['commit'], { cwd: '/' });
  assert.equal(calls[2]?.options.env?.['GIT_COMMITTER_EMAIL'], 'bo@example.test');
});

test('a token source: GH_TOKEN for what reaches a remote, only when the call brings none; never for local git or the agent', async () => {
  const { runner, calls } = fakeRunner(async () => result(''));
  const git = new Git('git', { PATH: '/bin' }, runner);
  await git.run(['ls-remote', 'origin'], { cwd: '/' });
  assert.equal(calls[0]?.options.env?.['GH_TOKEN'], undefined, 'without a source, gh\'s own login');
  let asked = 0;
  git.useToken(async () => (asked += 1, 'ghs_app'));
  for (const args of [['fetch', '--quiet', 'origin'], ['ls-remote', '--symref', 'origin', 'HEAD'], ['push', 'origin', 'HEAD'], ['pull'], ['-c', 'a.b=c', 'fetch', 'origin'], ['--git-dir', '/x/.git', '--work-tree', '/x', 'fetch', 'origin']]) {
    await git.run(args, { cwd: '/' });
    assert.equal(calls.at(-1)?.options.env?.['GH_TOKEN'], 'ghs_app', args.join(' '));
  }
  for (const args of [['status'], ['rev-parse', 'HEAD'], ['-c', 'fetch.x=1', 'merge', 'origin/main'], ['remote', 'get-url', 'origin'], ['--git-dir', '/x/.git', 'status'], ['--namespace=fetch', 'status']]) {
    await git.run(args, { cwd: '/' });
    assert.equal(calls.at(-1)?.options.env?.['GH_TOKEN'], undefined, args.join(' '));
  }
  assert.equal(asked, 6, 'asked only for what reaches a remote');
  await git.run(['fetch', 'origin'], { cwd: '/', env: { GH_TOKEN: 'ghs_caller' } });
  assert.equal(calls.at(-1)?.options.env?.['GH_TOKEN'], 'ghs_caller', 'the caller\'s own token wins');
  await git.runAs(['fetch', 'origin'], { cwd: '/' });
  assert.equal(calls.at(-1)?.options.env?.['GH_TOKEN'], undefined, 'the agent never gets it');
  git.useToken(async () => undefined);
  await git.run(['fetch', 'origin'], { cwd: '/' });
  assert.equal(calls.at(-1)?.options.env?.['GH_TOKEN'], undefined, 'a source without a token adds none');
});

test('push.followTags in the person\'s global config: the core pushes the branch, never a tag with it', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  w.write({ 'src/a.ts': 'export const a = 1;\n' });
  const sha = await w.commit('feat: a');
  await w.repo.git.out(['tag', '-a', 'v9.9.9', '-m', 'release', sha], { cwd: w.worktree });
  const global = join(tempDir(t), 'gitconfig');
  writeFileSync(global, '[push]\n\tfollowTags = true\n[fetch]\n\tpruneTags = true\n\tall = true\n');
  const env = { ...w.repo.env, GIT_CONFIG_GLOBAL: global };

  // Reserved as a release before ADR-013 did: fr/<id> on origin at the base commit.
  await run('git', ['push', '--quiet', 'origin', 'origin/main:refs/heads/fr/0001'], { cwd: w.worktree, env: w.repo.env });
  const ctx = testCtx({ cwd: w.worktree, env });
  await pushBranch(ctx, await w.open(), new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined));
  const refs = (await run('git', ['ls-remote', w.repo.origin], { env: w.repo.env })).stdout;
  assert.match(refs, /refs\/heads\/fr\/0001/);
  assert.doesNotMatch(refs, /refs\/tags\/v9\.9\.9/);

  // The control: a plain push with that config takes the tag along.
  await run('git', ['push', '--quiet', 'origin', `HEAD:refs/heads/control`], { cwd: w.worktree, env });
  assert.match((await run('git', ['ls-remote', w.repo.origin], { env: w.repo.env })).stdout, /refs\/tags\/v9\.9\.9/);
});

test("the person's ignore patterns still count: a .DS_Store from macOS is no change in the worktree", async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const ignore = join(tempDir(t), 'gitignore');
  writeFileSync(ignore, '.DS_Store\n');
  const global = join(tempDir(t), 'gitconfig');
  writeFileSync(global, `[core]\n\texcludesFile = ${ignore}\n`);
  writeFileSync(join(w.worktree, '.DS_Store'), 'x');
  const ctx = testCtx({ cwd: w.worktree, env: { ...w.repo.env, GIT_CONFIG_GLOBAL: global } });
  await locateRepo(ctx);
  assert.deepEqual(await uncommitted(ctx, w.worktree), []);
  // The control: without the person's settings, the file shows.
  const bare = testCtx({ cwd: w.worktree, env: w.repo.env });
  await locateRepo(bare);
  assert.deepEqual(await uncommitted(bare, w.worktree), ['?? .DS_Store']);
});
