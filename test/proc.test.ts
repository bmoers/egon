import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Failure } from '../core/errors.ts';
import { describeEnd, run, sudoCommand } from '../core/wrap/proc.ts';
import { fakeSudo } from './helpers/sudo.ts';

const env = { PATH: process.env['PATH'] ?? '/usr/bin:/bin' };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('returns exit code, stdout and stderr', async () => {
  const r = await run('sh', ['-c', 'echo out; echo err >&2; exit 3'], { env });
  assert.equal(r.code, 3);
  assert.equal(r.stdout, 'out\n');
  assert.equal(r.stderr, 'err\n');
  assert.equal(r.timedOut, false);
  assert.equal(describeEnd(r), 'exit code 3');
});

test('passes input on stdin', async () => {
  const r = await run('cat', [], { env, input: 'hello' });
  assert.equal(r.stdout, 'hello');
});

test('does not pass arguments through a shell', async () => {
  const r = await run('printf', ['%s', '$(echo injected); ls'], { env });
  assert.equal(r.stdout, '$(echo injected); ls');
});

test('a time limit ends the whole process group, children included', async () => {
  const r = await run('sh', ['-c', 'sleep 30 & echo $!; wait'], {
    env,
    timeoutMs: 300,
    killGraceMs: 200,
  });
  assert.equal(r.timedOut, true);
  assert.equal(describeEnd(r), 'time limit reached');
  const grandchild = Number(r.stdout.trim());
  assert.ok(grandchild > 0);
  // The SIGKILL to the group is sent synchronously on close; give the kernel a moment.
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(alive(grandchild), false);
});

test('a missing executable is a Failure', async () => {
  await assert.rejects(run('egon-no-such-binary', [], { env }), Failure);
});

test('onStdout gets the output piece by piece while the process runs; the result keeps it whole', async () => {
  const pieces: string[] = [];
  const r = await run('sh', ['-c', 'printf first; sleep 0.2; printf second'], { onStdout: (chunk) => pieces.push(chunk.toString('utf8')) });
  assert.equal(r.stdout, 'firstsecond');
  assert.equal(pieces.join(''), 'firstsecond');
  assert.ok(pieces.length >= 2, 'two writes with a pause between arrive as two pieces');
});

test('as another user: sudo -n -u, the names of the environment on the command line, never a value (ADR-010 §2.5)', () => {
  const how = sudoCommand({ user: '_egon_o-r_agent', sudo: '/usr/bin/sudo' }, 'claude', ['-p', '/egon:build 0001'], {
    PATH: '/usr/bin',
    CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-secret',
    'BASH_FUNC_x%%': '() { :; }',
    'A,B': 'x',
  });
  assert.equal(how.command, '/usr/bin/sudo');
  assert.deepEqual(how.args, ['-n', '-u', '_egon_o-r_agent', '--preserve-env=CLAUDE_CODE_OAUTH_TOKEN,PATH', '--', 'claude', '-p', '/egon:build 0001']);
  assert.ok(!how.args.join(' ').includes('secret'), 'the value stays in the environment');
  assert.deepEqual(Object.keys(how.env).sort(), ['CLAUDE_CODE_OAUTH_TOKEN', 'PATH'], 'a name sudo could misread is not passed at all');
  assert.deepEqual(sudoCommand({ user: 'u', sudo: 's' }, 'true', [], {}).args, ['-n', '-u', 'u', '--', 'true']);
  for (const user of ['-u', 'root;id', '', 'a b']) assert.throws(() => sudoCommand({ user, sudo: 's' }, 'true', [], {}), Failure, user);
});

test('run as another user goes through sudo with exactly that environment', async (t) => {
  const sudo = fakeSudo(t);
  const r = await run('sh', ['-c', 'echo "$USER $SECRET ${OTHER:-none}"'], { env: { ...env, SECRET: 'value' }, asUser: { user: 'agent', sudo: sudo.path } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, 'agent value none\n');
  const [call] = sudo.calls();
  assert.deepEqual(call?.names, ['PATH', 'SECRET']);
  assert.deepEqual([call?.command, ...(call?.args ?? [])], ['sh', '-c', 'echo "$USER $SECRET ${OTHER:-none}"']);
});
