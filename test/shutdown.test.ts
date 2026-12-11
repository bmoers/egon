import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig } from '../core/config.ts';
import { tempDir } from './helpers/ctx.ts';

const CORE = join(loadConfig({}).pluginRoot, 'core');

// Live, 2026-12-02: Ctrl-C on a watching run left its lock, its watch file and a running child
// behind. Now SIGINT ends the child's process group, runs the cleanups, and exits with 130.
test('SIGINT ends the process groups egon started, runs the cleanups, and exits with 130', async (t) => {
  const dir = tempDir(t);
  const script = join(dir, 'stopped.ts');
  writeFileSync(
    script,
    [
      `import { installShutdown, onShutdown } from '${join(CORE, 'shutdown.ts')}';`,
      `import { run } from '${join(CORE, 'wrap', 'proc.ts')}';`,
      `import { writeFileSync } from 'node:fs';`,
      `installShutdown(() => undefined);`,
      `onShutdown(() => writeFileSync('${join(dir, 'cleaned')}', 'yes'));`,
      `const child = run('sh', ['-c', 'echo $$ > ${join(dir, 'child.pid')}; exec sleep 30']);`,
      `void child;`,
      `setInterval(() => undefined, 1000);`,
    ].join('\n'),
  );
  const proc = spawn(process.execPath, [script], { stdio: 'ignore' });
  for (let i = 0; i < 100 && !existsSync(join(dir, 'child.pid')); i += 1) await new Promise((r) => setTimeout(r, 50));
  const childPid = Number(readFileSync(join(dir, 'child.pid'), 'utf8'));
  proc.kill('SIGINT');
  const code = await new Promise<number | null>((resolve) => proc.on('exit', (c) => resolve(c)));
  assert.equal(code, 130);
  assert.equal(readFileSync(join(dir, 'cleaned'), 'utf8'), 'yes');
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(childPid, 0), /ESRCH/, 'the child got SIGTERM through its group and is gone');
});

async function untilFile(path: string): Promise<void> {
  for (let i = 0; i < 100 && !existsSync(path); i += 1) await new Promise((r) => setTimeout(r, 50));
}

// FR 0014 R3.3: SIGTERM while an instance is up: its group ends, `down` runs before egon ends,
// nothing else starts meanwhile, and the other cleanups come after it.
test('SIGTERM: the lasting cleanups (down) run first, nothing new starts meanwhile, then exit 143', async (t) => {
  const dir = tempDir(t);
  const script = join(dir, 'stopped.ts');
  const p = (name: string) => join(dir, name);
  writeFileSync(
    script,
    [
      `import { installShutdown, onShutdown, onShutdownLasting } from '${join(CORE, 'shutdown.ts')}';`,
      `import { run, Stopping } from '${join(CORE, 'wrap', 'proc.ts')}';`,
      `import { existsSync, writeFileSync } from 'node:fs';`,
      `installShutdown(() => undefined);`,
      `onShutdown(() => writeFileSync('${p('cleaned')}', existsSync('${p('down')}') ? 'after down' : 'before down'));`,
      `onShutdownLasting('down egon-x-0001', async () => {`,
      `  await run('true', []).catch((e) => writeFileSync('${p('refused')}', e instanceof Stopping ? e.message : 'other'));`,
      `  await run('sh', ['-c', 'sleep 0.3; echo down > ${p('down')}'], { whileStopping: true });`,
      `});`,
      `void run('sh', ['-c', 'echo $$ > ${p('up.pid')}; exec sleep 30']);`,
      `setInterval(() => undefined, 1000);`,
    ].join('\n'),
  );
  const proc = spawn(process.execPath, [script], { stdio: 'ignore' });
  await untilFile(p('up.pid'));
  const up = Number(readFileSync(p('up.pid'), 'utf8'));
  proc.kill('SIGTERM');
  const code = await new Promise<number | null>((resolve) => proc.on('exit', (c) => resolve(c)));
  assert.equal(code, 143);
  assert.equal(readFileSync(p('down'), 'utf8').trim(), 'down');
  assert.equal(readFileSync(p('cleaned'), 'utf8'), 'after down');
  assert.match(readFileSync(p('refused'), 'utf8'), /egon is stopping \(SIGTERM\): true does not start/);
  assert.throws(() => process.kill(up, 0), /ESRCH/, 'the instance\'s group got SIGTERM and is gone');
});

test('a lasting cleanup gets its limit, then KILL, and egon ends', async (t) => {
  const dir = tempDir(t);
  const script = join(dir, 'limit.ts');
  const p = (name: string) => join(dir, name);
  writeFileSync(
    script,
    [
      `import { onShutdownLasting, stopOn } from '${join(CORE, 'shutdown.ts')}';`,
      `import { run } from '${join(CORE, 'wrap', 'proc.ts')}';`,
      `import { writeFileSync } from 'node:fs';`,
      `onShutdownLasting('down slow', () => run('sh', ['-c', 'echo $$ > ${p('down.pid')}; exec sleep 30'], { whileStopping: true }));`,
      `const started = Date.now();`,
      `await stopOn('SIGTERM', () => undefined, 500);`,
      `writeFileSync('${p('took')}', String(Date.now() - started));`,
    ].join('\n'),
  );
  const proc = spawn(process.execPath, [script], { stdio: 'ignore' });
  const code = await new Promise<number | null>((resolve) => proc.on('exit', (c) => resolve(c)));
  assert.equal(code, 0);
  assert.ok(Number(readFileSync(p('took'), 'utf8')) < 5_000, 'ended at the limit, not after the sleep');
  await new Promise((r) => setTimeout(r, 200));
  assert.throws(() => process.kill(Number(readFileSync(p('down.pid'), 'utf8')), 0), /ESRCH/, 'the slow down got KILL');
});
