import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { run } from '../core/wrap/proc.ts';
import { tempDir } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';

const SHIM = join(loadConfig({}).pluginRoot, 'templates', 'egon-shim');

test('egon host install, absent, do and secret go through sudo by themselves, with Homebrew\'s node first; host list does not', async (t) => {
  const repo = await makeRepo(t);
  const bin = tempDir(t);
  // sudo as a stand-in that says what it was given.
  writeFileSync(join(bin, 'sudo'), '#!/bin/sh\necho "sudo: $*"\n');
  chmodSync(join(bin, 'sudo'), 0o755);
  const env = { ...repo.env, PATH: `${bin}:${repo.env['PATH'] ?? ''}` };
  for (const action of ['install', 'absent', 'do', 'secret']) {
    const r = await run('sh', [SHIM, 'host', action, 'x'], { cwd: repo.work, env });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `sudo: PATH=/opt/homebrew/bin:${env.PATH} ${SHIM} host ${action} x\n`);
  }
  const list = await run('sh', [SHIM, 'host', 'list'], { cwd: repo.work, env });
  assert.doesNotMatch(list.stdout + list.stderr, /^sudo:/m, 'list reads without root');
});

test('the egon shortcut runs the version the repository pins, also from a worktree; elsewhere it says why not', async (t) => {
  const repo = await makeRepo(t);
  const plugin = tempDir(t);
  mkdirSync(join(plugin, 'bin'));
  writeFileSync(join(plugin, 'bin', 'egon'), '#!/bin/sh\necho "pinned egon: $*"\n');
  chmodSync(join(plugin, 'bin', 'egon'), 0o755);
  const config = tempDir(t);
  mkdirSync(join(config, 'plugins'));
  writeFileSync(
    join(config, 'plugins', 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'egon@egon': [{ scope: 'project', installPath: plugin, version: '0.1.3', projectPath: realpathSync(repo.work) }] } }),
  );
  const env = { ...repo.env, CLAUDE_CONFIG_DIR: config };

  const inRepo = await run('sh', [SHIM, 'run', '--once'], { cwd: repo.work, env });
  assert.equal(inRepo.code, 0);
  assert.equal(inRepo.stdout, 'pinned egon: run --once\n');

  const worktree = join(tempDir(t), 'wt');
  await run('git', ['worktree', 'add', '-q', '--detach', worktree], { cwd: repo.work, env });
  assert.equal((await run('sh', [SHIM, 'status'], { cwd: worktree, env })).stdout, 'pinned egon: status\n');

  const other = await makeRepo(t);
  const elsewhere = await run('sh', [SHIM, 'run'], { cwd: other.work, env });
  assert.equal(elsewhere.code, 2);
  assert.match(elsewhere.stderr, /no egon is installed for .*; there, run: claude plugin install egon@egon --scope project/);

  const outside = await run('sh', [SHIM, 'run'], { cwd: tempDir(t), env });
  assert.equal(outside.code, 2);
  assert.match(outside.stderr, /not inside a git repository/);
});
