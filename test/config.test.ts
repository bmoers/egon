import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { makeRepo } from './helpers/repo.ts';

test('the machine is the host name without .local, as a notice that leaves it names it', () => {
  assert.equal(loadConfig({}, '/', 'Mac-mini.local').machine, 'Mac-mini');
  assert.equal(loadConfig({}, '/', 'Mac-Studio-25').machine, 'Mac-Studio-25');
});

test('the plugin root holds the manifest', () => {
  const config = loadConfig({}, '/');
  assert.ok(existsSync(join(config.pluginRoot, '.claude-plugin', 'plugin.json')));
});

test('EGON_SESSION marks a session', () => {
  assert.equal(loadConfig({}).session, '');
  assert.equal(loadConfig({ EGON_SESSION: 'review' }).session, 'review');
});

test('the test repository helper gives a clone with a pushed main', async (t) => {
  const repo = await makeRepo(t);
  const local = await repo.git.out(['rev-parse', 'HEAD'], { cwd: repo.work });
  const remote = await repo.git.out(['rev-parse', 'main'], { cwd: repo.origin });
  assert.equal(local, remote);
});
