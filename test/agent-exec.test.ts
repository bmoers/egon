// The agent's wrapper (ADR-010 §2.13): what it refuses before it reaches root's launchctl. The
// way through launchctl and sudo itself was checked live (LD1 to LD8); here it runs as the test's
// own user with an agent that does not exist, so every call that passes the checks ends at `id`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import type { Ctx } from '../core/context.ts';
import { agentKeepNames } from '../core/env.ts';
import { agentExecText } from '../core/host/install.ts';
import { project, type HostSystem } from '../core/host/system.ts';
import { tempDir } from './helpers/ctx.ts';

const ROOT = loadConfig({}).pluginRoot;

function wrapper(t: Parameters<typeof tempDir>[0]): { path: string; dir: string } {
  const sys = { launchDaemons: '/Library/LaunchDaemons', sudoersDir: '/etc/sudoers.d' } as HostSystem;
  // A project whose agent does not exist: the checks run, launchctl never does.
  const p = project({ config: { hostRoot: '/var/egon' } } as Ctx, sys, 'zz-no-such-project', 'o/r');
  const dir = tempDir(t);
  const path = join(dir, 'agent-exec');
  writeFileSync(path, agentExecText(ROOT, p, agentKeepNames(['XDG_CONFIG_HOME'], ['TEST_PASSWORD'])), { mode: 0o755 });
  return { path, dir };
}

function call(path: string, args: readonly string[], env: Record<string, string> = {}, cwd?: string) {
  const r = spawnSync('/bin/bash', ['-p', path, ...args], { env: { PATH: '/usr/bin:/bin', ...env }, encoding: 'utf8', ...(cwd ? { cwd } : {}) });
  return { code: r.status, err: r.stderr };
}

/** Passed every check: only `id` stopped it, since the agent does not exist. */
function passed(r: { code: number | null; err: string }): boolean {
  return r.code === 64 && /no such user/.test(r.err) && !/agent-exec:/.test(r.err);
}

test('the wrapper refuses a call without --, without a command, or with names that are no list', (t) => {
  const { path } = wrapper(t);
  for (const [args, why] of [
    [['PATH', '/usr/bin/id'], /-- expected after the names/],
    [['PATH', '--'], /no command/],
    [['X -u root', '--', '/usr/bin/id'], /not a list of names/],
    [['PATH,,HOME', '--', '/usr/bin/id'], /not a list of names/],
    [[',PATH', '--', '/usr/bin/id'], /not a list of names/],
    [['', '--', '/usr/bin/id'], /not a list of names/],
    [['--preserve-env=PATH', '--', '/usr/bin/id'], /not a list of names/],
  ] as const) {
    const r = call(path, args);
    assert.equal(r.code, 64, args.join(' '));
    assert.match(r.err, why, args.join(' '));
  }
});

test('the wrapper refuses a name sudo does not keep, loudly, with the way to add it', (t) => {
  const { path } = wrapper(t);
  const r = call(path, ['PATH,NOT_KEPT', '--', '/usr/bin/id']);
  assert.equal(r.code, 65);
  assert.match(r.err, /sudo keeps no NOT_KEPT for _egon_zz-no-such-project_agent; egon host install --yes/);
});

test('the wrapper passes kept names, the wildcards, the profile\'s, and - for none', (t) => {
  const { path } = wrapper(t);
  for (const names of ['PATH,HOME,TMPDIR', 'EGON_FR,EGON_WORK,LC_ALL', 'GIT_CONFIG_COUNT,GIT_CONFIG_KEY_3,GIT_CONFIG_VALUE_3', 'XDG_CONFIG_HOME,TEST_PASSWORD,CLAUDE_CODE_OAUTH_TOKEN', '-']) {
    assert.ok(passed(call(path, [names, '--', '/usr/bin/true'])), names);
  }
});

test('the wrapper checks names in the C locale and does not glob its wildcards against the folder', (t) => {
  const { path, dir } = wrapper(t);
  const r = call(path, ['ÉGON', '--', '/usr/bin/true'], { LC_ALL: 'de_CH.UTF-8', LC_COLLATE: 'de_CH.UTF-8' });
  assert.equal(r.code, 64);
  assert.match(r.err, /not a list of names/);
  // `EGON_*` must stay a pattern: a file of that name in the working folder changes nothing.
  writeFileSync(join(dir, 'EGON_X'), '');
  assert.ok(passed(call(path, ['EGON_FR', '--', '/usr/bin/true'], {}, dir)));
  assert.equal(call(path, ['EGONX', '--', '/usr/bin/true'], {}, dir).code, 65);
});

test('the wrapper\'s bash runs nothing from SHELLOPTS, PS4, BASH_ENV or an exported function (bash -p)', (t) => {
  const { path, dir } = wrapper(t);
  const proof = join(dir, 'proof');
  const evil = join(dir, 'evil.sh');
  writeFileSync(evil, `#!/bin/sh\ntouch ${proof}.env\n`, { mode: 0o755 });
  const r = call(path, ['PATH', '--', '/usr/bin/true'], {
    SHELLOPTS: 'xtrace',
    PS4: `$(touch ${proof}.ps4)`,
    BASH_ENV: evil,
    ENV: evil,
    'BASH_FUNC_exec%%': `() { touch ${proof}.func; }`,
  });
  assert.ok(passed(r), r.err);
  for (const kind of ['ps4', 'env', 'func']) assert.equal(existsSync(`${proof}.${kind}`), false, kind);
});
