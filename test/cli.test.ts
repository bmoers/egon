import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { main, type Command } from '../core/cli.ts';
import { EXIT, Failure } from '../core/errors.ts';
import { testCtx } from './helpers/ctx.ts';

const root = join(import.meta.dirname, '..');
const version = (JSON.parse(readFileSync(join(root, '.claude-plugin/plugin.json'), 'utf8')) as {
  version: string;
}).version;

function command(name: string, writes: boolean, run: Command['run']): Command {
  return { name, summary: `${name} summary`, usage: name, writes, run };
}

test('without a command: usage and exit 2', async () => {
  const ctx = testCtx();
  assert.equal(await main([], ctx, []), EXIT.usage);
  assert.match(ctx.captured.stdout.join(''), /usage: egon/);
});

test('help lists the commands and exits 0', async () => {
  const ctx = testCtx();
  const registry = [command('status', false, async () => EXIT.ok)];
  assert.equal(await main(['help'], ctx, registry), EXIT.ok);
  assert.match(ctx.captured.stdout.join(''), /status\s+status summary/);
});

test('--version prints the version from plugin.json', async () => {
  const ctx = testCtx();
  assert.equal(await main(['--version'], ctx, []), EXIT.ok);
  assert.deepEqual(ctx.captured.stdout, [version]);
});

test('an unknown command exits 2', async () => {
  const ctx = testCtx();
  assert.equal(await main(['nope'], ctx, []), EXIT.usage);
  assert.match(ctx.captured.stderr.join(''), /unknown command 'nope'/);
});

test('a writing command refuses inside a session', async () => {
  const ctx = testCtx({ env: { EGON_SESSION: 'build' } });
  let ran = false;
  const registry = [
    command('merge', true, async () => {
      ran = true;
      return EXIT.ok;
    }),
  ];
  assert.equal(await main(['merge', '0001'], ctx, registry), EXIT.refused);
  assert.equal(ran, false);
  assert.match(ctx.captured.stderr.join(''), /refused inside a session \(build\)/);
});

test('a reading command runs inside a session', async () => {
  const ctx = testCtx({ env: { EGON_SESSION: 'build' } });
  const registry = [command('status', false, async () => EXIT.ok)];
  assert.equal(await main(['status'], ctx, registry), EXIT.ok);
});

test('errors map to their exit codes', async () => {
  const ctx = testCtx();
  const registry = [
    command('boom', false, async () => {
      throw new Failure('network gone');
    }),
    command('bug', false, async () => {
      throw new TypeError('x is undefined');
    }),
  ];
  assert.equal(await main(['boom'], ctx, registry), EXIT.failed);
  assert.match(ctx.captured.stderr.join(''), /egon boom: network gone/);
  assert.equal(await main(['bug'], ctx, registry), EXIT.failed);
  assert.match(ctx.captured.stderr.join(''), /unexpected error/);
});

test('bin/egon runs the core', () => {
  const out = execFileSync(join(root, 'bin', 'egon'), ['--version'], { encoding: 'utf8' });
  assert.equal(out, `${version}\n`);
});
