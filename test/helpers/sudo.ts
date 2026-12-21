// A stand-in for /usr/bin/sudo: it takes exactly the command lines the core builds
// (`-n -u <user> [--preserve-env=<names>] -- <command> <args>`, and through the agent's wrapper
// `-n <…/agent-exec> <names|-> -- <command> <args>`, ADR-010 §2.13), keeps only the named
// variables as sudo does, sets USER and LOGNAME, runs the command as the test's own user and
// records the call. It never ends processes: `kill -KILL -1` (the core's sweep) is recorded and
// answered with 137, the way kill ends when it worked. Through the wrapper, `launchctl
// managername` answers Background, as in the agent's own domain.
import type { TestContext } from 'node:test';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './ctx.ts';

export interface SudoCall {
  readonly user: string;
  readonly names: readonly string[];
  readonly command: string;
  readonly args: readonly string[];
  /** The agent's wrapper the call went through, if any. */
  readonly exec?: string;
  /** The environment the command got. */
  readonly env: Readonly<Record<string, string>>;
}

export interface FakeSudo {
  readonly path: string;
  calls(): SudoCall[];
  /** The calls that ended every process of the user (sweep). */
  sweeps(): SudoCall[];
}

const SCRIPT = (log: string) => `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const { appendFileSync } = require('node:fs');
const a = process.argv.slice(2);
const fail = (why) => { process.stderr.write('fake sudo: ' + why + '\\n'); process.exit(90); };
if (a[0] !== '-n') fail('no -n');
let user;
let exec;
let i;
let names = [];
if ((a[1] || '').endsWith('/agent-exec')) {
  exec = a[1];
  user = 'agent';
  if (!a[2]) fail('no names for the wrapper');
  names = a[2] === '-' ? [] : a[2].split(',');
  i = 3;
} else {
  if (a[1] !== '-u' || !a[2]) fail('no -u <user>');
  user = a[2];
  i = 3;
  if ((a[i] || '').startsWith('--preserve-env=')) { names = a[i].slice('--preserve-env='.length).split(','); i += 1; }
}
if (a[i] !== '--') fail('no --');
const command = a[i + 1];
const args = a.slice(i + 2);
const env = {};
for (const n of names) if (process.env[n] !== undefined) env[n] = process.env[n];
env.USER = user;
env.LOGNAME = user;
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ user, names, command, args, env, ...(exec ? { exec } : {}) }) + '\\n');
if (command === '/bin/sh' && /kill -KILL -1/.test(args.join(' '))) process.exit(137);
if (command === '/bin/sh' && /launchctl managername/.test(args.join(' '))) { process.stdout.write(exec ? 'Background\\n' : 'System\\n'); process.exit(0); }
const r = spawnSync(command, args, { env, stdio: 'inherit' });
process.exit(r.status === null ? 1 : r.status);
`;

export function fakeSudo(t: TestContext): FakeSudo {
  const dir = tempDir(t, 'egon-sudo-');
  const log = join(dir, 'calls.jsonl');
  const path = join(dir, 'sudo.cjs');
  writeFileSync(path, SCRIPT(log));
  chmodSync(path, 0o755);
  const calls = (): SudoCall[] =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter((l) => l !== '')
          .map((l) => JSON.parse(l) as SudoCall)
      : [];
  return { path, calls, sweeps: () => calls().filter((c) => c.command === '/bin/sh' && /kill -KILL -1/.test(c.args.join(' '))) };
}
