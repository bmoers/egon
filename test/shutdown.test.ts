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
