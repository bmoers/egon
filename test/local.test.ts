import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Failure, UsageError } from '../core/errors.ts';
import { effectivePermissionMode, loadLocal, parseLocal, readClaudeToken, tokenExpiry } from '../core/local.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

const local = (yaml: string) => parseLocal(`---\n${yaml}\n---\n`);

test('defaults: attended, no token, notices every 60 minutes, watching', () => {
  assert.deepEqual(local(''), { operation: 'attended', notifyRepeat: 60, watch: true, channels: {} });
});

test('watch: true or false, nothing else', () => {
  assert.equal(local('watch: false').watch, false);
  assert.equal(local('watch: true').watch, true);
  assert.throws(() => local('watch: sometimes'), /watch must be true or false/);
});

test('claude_token needs keychain and the date it was made', () => {
  assert.deepEqual(local('claude_token: keychain\nclaude_token_created: 2026-12-01').claudeToken, { source: 'keychain', created: '2026-12-01' });
  assert.throws(() => local('claude_token: keychain'), /claude_token_created must be the date/);
  assert.throws(() => local('claude_token: sk-ant-oat01-x\nclaude_token_created: 2026-12-01'), /claude_token must be keychain/);
  assert.throws(() => local('claude_token_created: 2026-12-01'), /claude_token is not/);
  assert.throws(() => local('model: opus'), /model is not a known key/);
});

test('token expiry: one year after it was made; warning from 14 days before', () => {
  const s = local('claude_token: keychain\nclaude_token_created: 2026-12-01');
  assert.equal(tokenExpiry(s, new Date('2027-06-01T00:00:00Z'))?.warning, undefined);
  assert.equal(tokenExpiry(s, new Date('2027-06-01T00:00:00Z'))?.expires.toISOString(), '2027-12-01T00:00:00.000Z');
  assert.match(tokenExpiry(s, new Date('2027-11-20T00:00:00Z'))?.warning ?? '', /expires in 11 day\(s\), on 2027-12-01/);
  assert.match(tokenExpiry(s, new Date('2027-12-02T00:00:00Z'))?.warning ?? '', /expired on 2027-12-01/);
  assert.equal(tokenExpiry(local(''), new Date()), undefined);
});

test('permission mode: the machine may only tighten; bypass never attended', () => {
  const auto = parseProfile(profileText('permission_mode: auto'));
  assert.equal(effectivePermissionMode(auto, local('')), 'auto');
  assert.equal(effectivePermissionMode(auto, local('permission_mode: dontAsk')), 'dontAsk');
  assert.throws(() => effectivePermissionMode(auto, local('permission_mode: bypassPermissions')), /looser than the profile's auto/);
  const bypass = parseProfile(profileText('permission_mode: bypassPermissions'));
  assert.throws(() => effectivePermissionMode(bypass, local('')), (e: unknown) => e instanceof UsageError && /refused in attended/.test(e.message));
  assert.equal(effectivePermissionMode(bypass, local('operation: autonomous')), 'bypassPermissions');
});

test('keychain: item, missing item, empty item, error', async () => {
  const answers: Record<string, ReturnType<typeof result>> = {
    good: result('sk-ant-oat01-abc\n'),
    missing: result('', 44, 'The specified item could not be found in the keychain.'),
    empty: result('\n'),
    locked: result('', 51, 'User interaction is not allowed.'),
  };
  const { runner, calls } = fakeRunner((call) => answers[call.args[4] ?? ''] ?? result('', 1));
  const kc = new Keychain({}, runner);
  assert.equal(await kc.read('good', 'me'), 'sk-ant-oat01-abc');
  assert.deepEqual(calls[0]?.args, ['find-generic-password', '-a', 'me', '-s', 'good', '-w']);
  assert.equal(await kc.read('missing', 'me'), undefined);
  await assert.rejects(kc.read('empty', 'me'), /is empty/);
  await assert.rejects(kc.read('locked', 'me'), (e: unknown) => e instanceof Failure && /exit 51/.test(e.message));

  const configured = local('claude_token: keychain\nclaude_token_created: 2026-12-01');
  const none = new Keychain({}, fakeRunner(() => answers['missing'] ?? result('')).runner);
  await assert.rejects(readClaudeToken(none, configured, 'me'), /has no item egon-claude-token for me/);
  await assert.rejects(readClaudeToken(none, local(''), 'me'), /sessions need the long-lived Claude token/);
});

test('loadLocal: defaults without a file; hash of the file when there is one', async (t) => {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  assert.equal(loadLocal(r).hash, undefined);
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\noperation: attended\n---\n');
  const loaded = loadLocal(r);
  assert.match(loaded.hash ?? '', /^[0-9a-f]{64}$/);
  assert.equal(loaded.settings.operation, 'attended');
});
