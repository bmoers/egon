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

// A command that leaves a zombie in its own process group. The leader forks a keeper; the keeper
// forks a child that exits at once, leaves the group, closes its output and never reaps the
// child. Once the child is on its way out the keeper says so, and the leader prints the
// keeper's process ID.
const ZOMBIE_IN_GROUP = `
$| = 1;
pipe(my $ready, my $set) or die;
my $keeper = fork();
if ($keeper == 0) {
  close($ready);
  pipe(my $gone, my $held) or die;
  my $child = fork();
  if ($child == 0) { close($gone); exit 0 }
  close($held);
  setpgrp(0, 0);
  close(STDIN); close(STDOUT); close(STDERR);
  sysread($gone, my $eof, 1);
  select(undef, undef, undef, 0.3);
  syswrite($set, "$$\\n");
  close($set);
  sleep 20;
  exit 0;
}
close($set);
my $pid = <$ready>;
print $pid;
sleep 30;
`;

test('ending a command whose group holds only a zombie is no error', async () => {
  // macOS answers a signal to such a group with EPERM, not ESRCH (checked on 15.7.4, 2026-12-19):
  // the zombie is still a member and cannot be signalled. Until then the wrapper threw that from
  // its close handler, where nothing catches it (seen once in the whole suite under load). Linux
  // answers with success, so there this test passes either way. The end comes when the command
  // says it is set up, not after a time, so the test does not depend on the machine's speed.
  const stop = new AbortController();
  const r = await run('perl', ['-e', ZOMBIE_IN_GROUP], { env, signal: stop.signal, killGraceMs: 200, onStdout: () => stop.abort() });
  const keeper = Number(r.stdout.trim());
  try {
    assert.ok(keeper > 0, `the keeper's process ID: ${JSON.stringify(r.stdout)} ${r.stderr}`);
    assert.equal(r.signal, 'SIGTERM');
    assert.equal(alive(keeper), true, 'the keeper still holds the zombie');
  } finally {
    if (keeper > 0 && alive(keeper)) process.kill(keeper, 'SIGKILL');
  }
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

// ADR-010 §2.13
test('sudo through the agent\'s wrapper: the names as its first argument, - for none, the values in the env', () => {
  const how = sudoCommand({ user: '_egon_o-r_agent', sudo: '/usr/bin/sudo', exec: '/var/egon/o-r/bin/agent-exec' }, 'claude', ['-p', '/egon:build 0001'], {
    PATH: '/usr/bin',
    CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-secret',
    'A,B': 'x',
  });
  assert.equal(how.command, '/usr/bin/sudo');
  assert.deepEqual(how.args, ['-n', '/var/egon/o-r/bin/agent-exec', 'CLAUDE_CODE_OAUTH_TOKEN,PATH', '--', 'claude', '-p', '/egon:build 0001']);
  assert.ok(!how.args.join(' ').includes('secret'), 'the value stays in the environment');
  assert.ok(!how.args.some((a) => a.startsWith('--preserve-env')), 'sudo keeps the names of its env_keep; the core asks for no more');
  assert.deepEqual(sudoCommand({ user: 'u', sudo: 's', exec: '/x/agent-exec' }, 'true', [], {}).args, ['-n', '/x/agent-exec', '-', '--', 'true']);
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
