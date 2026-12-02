import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Failure } from '../core/errors.ts';
import { describeEnd, run } from '../core/wrap/proc.ts';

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
