import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { main, type Command } from '../core/cli.ts';
import { EXIT, Failure, step } from '../core/errors.ts';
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
  assert.match(ctx.captured.stdout.join(''), /^  status\n      status summary$/m);
});

test('help: every command in one group, its usage on a line of its own, nothing wider than 80 columns', async () => {
  const ctx = testCtx();
  assert.equal(await main(['help'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  const lines = out.split('\n');
  // Live, 2026-12-04: one column for every summary, after the widest usage (host, 158
  // characters), made lines of up to 271 characters that wrapped into each other.
  for (const line of lines) assert.ok(line.length <= 80, `${line.length}: ${line}`);
  assert.deepEqual(
    lines.filter((l) => /^\S/.test(l) && !l.startsWith('usage:') && !l.startsWith('egon --version')),
    ['Every day', 'Setup and maintenance', 'Autonomous on this Mac (the shortcut calls sudo)', 'For the core and its sessions, not for people'],
  );
  // host: one line for each of its commands.
  for (const sub of ['host install [--name <project>] [--yes]', 'host list', 'host absent [<project>] [--yes]', 'host do [--project <project>] <command> [args]', 'host secret <name> [--project <project>]']) {
    assert.ok(lines.includes(`  ${sub}`), sub);
  }
  // Every command once, under a group: the first word of a usage line is its name.
  const names = lines.filter((l) => /^  \S/.test(l)).map((l) => l.trim().split(' ')[0]);
  for (const c of (await import('../core/cli.ts')).commands) assert.ok(names.includes(c.name), c.name);
  // A summary wraps at a word, indented below its usage.
  assert.match(out, /^  run \[--once\]\n      work the queue FR by FR, then wait for more \(watch: false or --once: end\n      instead\)$/m);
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

test('an error with a turn: its line, then the block "Your turn"; with again, the same command once more (2026-12-06)', async () => {
  const ctx = testCtx();
  const registry = [
    command('update', false, async () => {
      throw new Failure('the login keychain is locked', {
        where: 'In this terminal:',
        steps: [step('Unlock the login keychain:', 'security unlock-keychain')],
        again: true,
      });
    }),
  ];
  assert.equal(await main(['update', '--name', 'a b'], ctx, registry), EXIT.failed);
  const out = ctx.captured.stderr.join('');
  const line = out.indexOf('egon update: the login keychain is locked');
  const block = out.indexOf('── Your turn');
  assert.ok(line >= 0 && block > line, out);
  assert.match(out, /In this terminal:/);
  assert.match(out, /\n {7}security unlock-keychain\n/);
  assert.match(out, /Then run the command again:\n\n {7}egon update --name 'a b'\n/);
});

test('an error without a turn stays one line', async () => {
  const ctx = testCtx();
  const registry = [command('boom', false, async () => Promise.reject(new Failure('network gone')))];
  await main(['boom'], ctx, registry);
  assert.doesNotMatch(ctx.captured.stderr.join(''), /Your turn/);
});
