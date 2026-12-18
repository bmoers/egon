import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Failure, UsageError } from '../core/errors.ts';
import { effectivePermissionMode, loadLocal, parseLocal, readClaudeToken, tokenExpiry, withTopLevel } from '../core/local.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { secretFile, secretsDir } from './helpers/secret.ts';

const local = (yaml: string) => parseLocal(`---\n${yaml}\n---\n`);

test('defaults: attended, no token, notices every 60 minutes, watching', () => {
  assert.deepEqual(local(''), { operation: 'attended', take: 'mine', notifyRepeat: 60, watch: true, channels: {} });
});

test('watch: true or false, nothing else', () => {
  assert.equal(local('watch: false').watch, false);
  assert.equal(local('watch: true').watch, true);
  assert.throws(() => local('watch: sometimes'), /watch must be true or false/);
});

test('claude_token: keychain or file:<absolute path>, and the date it was made', () => {
  assert.deepEqual(local('claude_token: keychain\nclaude_token_created: 2026-12-01').claudeToken, { source: { kind: 'keychain' }, created: '2026-12-01' });
  assert.deepEqual(local('claude_token: file:/var/egon/o-r/secrets/claude-token\nclaude_token_created: 2026-12-01').claudeToken, {
    source: { kind: 'file', path: '/var/egon/o-r/secrets/claude-token' },
    created: '2026-12-01',
  });
  assert.throws(() => local('claude_token: keychain'), /claude_token_created must be the date/);
  assert.throws(() => local('claude_token: sk-ant-oat01-x\nclaude_token_created: 2026-12-01'), /claude_token must be keychain or file:<absolute path>/);
  assert.throws(() => local('claude_token: file:secrets/claude-token\nclaude_token_created: 2026-12-01'), /claude_token must be keychain or file:<absolute path>/);
  assert.throws(() => local('claude_token_created: 2026-12-01'), /claude_token is not/);
  assert.throws(() => local('model: opus'), /model is not a known key/);
});

test('app_key and the Telegram token: keychain or file:<absolute path>; the Telegram token defaults to the Keychain', () => {
  assert.deepEqual(local('app_id: "42"\napp_key: keychain').app, { id: '42', key: { kind: 'keychain' } });
  assert.deepEqual(local('app_id: "42"\napp_key: file:/s/app.pem').app, { id: '42', key: { kind: 'file', path: '/s/app.pem' } });
  assert.throws(() => local('app_id: "42"\napp_key: app.pem'), /app_key must be keychain or file:<absolute path>/);
  const telegram = (lines: string) => local(`channels:\n  telegram:\n${lines}`).telegram;
  assert.deepEqual(telegram('    user_id: "4242"'), { userId: '4242', token: { kind: 'keychain' } });
  assert.deepEqual(telegram('    user_id: "4242"\n    token: file:/s/telegram'), { userId: '4242', token: { kind: 'file', path: '/s/telegram' } });
  assert.throws(() => telegram('    user_id: "4242"\n    token: keychain:x'), /channels\.telegram\.token must be keychain or file:<absolute path>/);
  // Before egon telegram link has named the person, the token alone: run and doctor refuse it.
  assert.deepEqual(telegram('    token: file:/s/telegram'), { token: { kind: 'file', path: '/s/telegram' } });
});

test('the Claude token from a file: read there, the Keychain not asked', async (t) => {
  const path = secretFile(secretsDir(t), 'claude-token', 'sk-ant-oat01-from-file\n');
  const { runner, calls } = fakeRunner(() => result('', 44));
  const s = local(`claude_token: file:${path}\nclaude_token_created: 2026-12-01`);
  assert.equal(await readClaudeToken(new Keychain({}, runner), s, 'me'), 'sk-ant-oat01-from-file');
  assert.deepEqual(calls, []);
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
    locked: result('', 36, 'security: SecKeychainSearchCopyNext: User interaction is not allowed.'),
    broken: result('', 51, 'something else'),
  };
  const { runner, calls } = fakeRunner((call) => answers[call.args[4] ?? ''] ?? result('', 1));
  const kc = new Keychain({}, runner);
  assert.equal(await kc.read('good', 'me'), 'sk-ant-oat01-abc');
  assert.deepEqual(calls[0]?.args, ['find-generic-password', '-a', 'me', '-s', 'good', '-w']);
  assert.equal(await kc.read('missing', 'me'), undefined);
  await assert.rejects(kc.read('empty', 'me'), /is empty/);
  // Over SSH the login keychain stays locked: the message names the way out (2026-12-05).
  // The way out is the person's turn, set apart after the line (2026-12-06), and the same command again.
  await assert.rejects(
    kc.read('locked', 'me'),
    (e: unknown) =>
      e instanceof Failure &&
      /^keychain item locked cannot be read: the login keychain is locked, and this terminal can't ask to unlock it \(as over SSH\)$/.test(e.message) &&
      e.turn?.steps[0]?.copy?.[0] === 'security unlock-keychain' &&
      e.turn.again === true,
  );
  await assert.rejects(kc.read('broken', 'me'), (e: unknown) => e instanceof Failure && /exit 51/.test(e.message));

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

test('withTopLevel: a key that is there gets the value in its line, comment kept; a new one goes before the closing ---', () => {
  const text = '---\n# head\noperation: attended   # here\nclaude_token:\nchannels:\n  local: {}\n---\nbody: not: yaml\n';
  assert.equal(
    withTopLevel(text, { operation: 'autonomous', claude_token: 'keychain', claude_token_created: '2026-12-05' }),
    '---\n# head\noperation: autonomous   # here\nclaude_token: keychain\nchannels:\n  local: {}\nclaude_token_created: 2026-12-05\n---\nbody: not: yaml\n',
  );
  // Only top-level lines: a nested key of the same name stays.
  assert.equal(withTopLevel('---\nchannels:\n  telegram:\n    token: keychain\n---\n', { token: 'x' }), '---\nchannels:\n  telegram:\n    token: keychain\ntoken: x\n---\n');
  assert.equal(withTopLevel('---\nclaude_token_created: 2025-12-01\n---\n', { claude_token: 'keychain' }), '---\nclaude_token_created: 2025-12-01\nclaude_token: keychain\n---\n', 'claude_token is not claude_token_created');
  // A line the template has commented out is put back in its place, its comment kept.
  assert.equal(withTopLevel('---\n# claude_token: keychain   # the token\nwatch: true\n---\n', { claude_token: 'keychain' }), '---\nclaude_token: keychain   # the token\nwatch: true\n---\n');
  assert.throws(() => withTopLevel('operation: attended\n', { claude_token: 'keychain' }), /must start with a --- line/);
});
