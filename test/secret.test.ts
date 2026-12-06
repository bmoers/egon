// Secrets as files (ADR-010 §2.3): a plain file only the core's user can read, in a folder only
// it can enter. Anything else is refused before a byte is read, and no message carries the value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { UsageError } from '../core/errors.ts';
import { describeSecret, KEYCHAIN, parseSecretSource, readSecretFile } from '../core/secret.ts';
import { shellWord } from '../core/text.ts';
import { tempDir } from './helpers/ctx.ts';
import { secretFile, secretsDir } from './helpers/secret.ts';

const VALUE = 'sk-ant-oat01-secret-value';

/** Refused with a UsageError that says every part and never the value. */
function refused(read: () => unknown, ...parts: string[]): void {
  assert.throws(read, (e: unknown) => {
    assert.ok(e instanceof UsageError, `a UsageError, not ${String(e)}`);
    for (const part of parts) assert.ok(e.message.includes(part), `"${e.message}" names "${part}"`);
    assert.ok(!e.message.includes(VALUE), 'never the value');
    return true;
  });
}

test('a secret source: keychain, or file: with an absolute, plain path', () => {
  assert.deepEqual(parseSecretSource('keychain'), KEYCHAIN);
  assert.deepEqual(parseSecretSource('file:/var/egon/o-r/secrets/claude-token'), { kind: 'file', path: '/var/egon/o-r/secrets/claude-token' });
  for (const bad of ['file:', 'file:secrets/token', 'file:~/token', 'file:/a/../b', 'file:/a//b', 'file:/a/', 'file:/a\nb', 'sk-ant-oat01-x', '', 'Keychain']) {
    assert.equal(parseSecretSource(bad), undefined, JSON.stringify(bad));
  }
  assert.equal(describeSecret(KEYCHAIN), 'in the Keychain');
  assert.equal(describeSecret({ kind: 'file', path: '/s/t' }), 'in /s/t');
});

test('a secret file: read without its line end; 0600 and 0400 both do', (t) => {
  const dir = secretsDir(t);
  assert.equal(readSecretFile(secretFile(dir, 'token', `${VALUE}\n`)), VALUE);
  assert.equal(readSecretFile(secretFile(dir, 'read-only', `${VALUE}\r\n`, 0o400)), VALUE);
  assert.equal(readSecretFile(secretFile(dir, 'blank-end', `${VALUE} \t\n`)), VALUE);
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n';
  assert.equal(readSecretFile(secretFile(dir, 'key.pem', pem)), pem.trimEnd());
});

/** The chmod that fixes it is the person's turn, set apart from the line, then the same command again (2026-12-06). */
function closeIt(read: () => unknown, chmod: string): void {
  assert.throws(read, (e: unknown) => {
    assert.ok(e instanceof UsageError);
    assert.ok(!e.message.includes('chmod'), e.message);
    assert.equal(e.turn?.steps[0]?.say, 'Close it to others:');
    assert.deepEqual(e.turn?.steps[0]?.copy, [chmod]);
    assert.equal(e.turn?.again, true);
    return true;
  });
}

test('a file others can read, or a folder others can enter: refused with the chmod that fixes it', (t) => {
  const dir = secretsDir(t);
  const group = secretFile(dir, 'group', VALUE, 0o640);
  refused(() => readSecretFile(group), `${group} can be read by others (mode 0640)`);
  closeIt(() => readSecretFile(group), `chmod 600 ${shellWord(group)}`);
  const world = secretFile(dir, 'world', VALUE, 0o604);
  refused(() => readSecretFile(world), 'mode 0604');

  const good = secretFile(dir, 'good', VALUE);
  chmodSync(dir, 0o750);
  refused(() => readSecretFile(good), `${dir} can be entered by others (mode 0750)`);
  closeIt(() => readSecretFile(good), `chmod 700 ${shellWord(dir)}`);
});

test('another owner: refused, naming whose it is and who runs egon', (t) => {
  const path = secretFile(secretsDir(t), 'token', VALUE);
  const me = process.getuid?.() ?? 0;
  refused(() => readSecretFile(path, me + 1), `belongs to uid ${me}, not to uid ${me + 1}, who runs egon`);
});

test('a link, a missing file, an empty file, a folder, a linked folder: refused', (t) => {
  const dir = secretsDir(t);
  const target = secretFile(dir, 'target', VALUE);
  const link = join(dir, 'link');
  symlinkSync(target, link);
  refused(() => readSecretFile(link), `${link} is a symbolic link`);
  refused(() => readSecretFile(join(dir, 'missing')), `${join(dir, 'missing')}: no such file`);
  refused(() => readSecretFile(join(dir, 'nowhere', 'token')), `${join(dir, 'nowhere')}: no such folder`);
  refused(() => readSecretFile(secretFile(dir, 'empty', '')), 'is empty');
  refused(() => readSecretFile(secretFile(dir, 'blank', '\n')), 'is empty');
  const folder = join(dir, 'folder');
  mkdirSync(folder, { mode: 0o700 });
  refused(() => readSecretFile(folder), `${folder} is not a plain file`);

  const linkedDir = join(tempDir(t), 'linked');
  symlinkSync(dir, linkedDir);
  refused(() => readSecretFile(join(linkedDir, 'target')), `${linkedDir} is not a folder`);
});
