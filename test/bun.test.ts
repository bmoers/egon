// FR 0022: projects that run on Bun.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bunfigCredentialLines, isBunProject, packageManagerAt, playwrightInstall, sessionBunfig } from '../core/bun.ts';
import { bunChecks, designChecks } from '../core/doctor.ts';
import { envFileProblems } from '../core/env.ts';
import { UsageError } from '../core/errors.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { tempDir, testCtx } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

// R1.1
test('BUN_CONFIG_* is a registry name: env_pass and a local env file take it only when env_allow allows it', () => {
  assert.throws(
    () => parseProfile(profileText('env_pass: [BUN_CONFIG_TOKEN]')),
    (e: unknown) => e instanceof UsageError && /env_pass BUN_CONFIG_TOKEN would bring a registry credential back; env_allow may allow it by name/.test(e.message),
  );
  assert.deepEqual(parseProfile(profileText('env_allow: [BUN_CONFIG_TOKEN]\nenv_pass: [BUN_CONFIG_TOKEN]')).envPass, ['BUN_CONFIG_TOKEN']);
  assert.deepEqual(envFileProblems('.env', 'A=1\nBUN_CONFIG_TOKEN=x\n', []), ['.env:2: BUN_CONFIG_TOKEN would bring a registry credential back; env_allow may allow it by name']);
  assert.deepEqual(envFileProblems('.env', 'BUN_CONFIG_REGISTRY=https://r.example\n', ['BUN_CONFIG_REGISTRY']), []);
  // setup-bun's name for a registry token.
  assert.deepEqual(envFileProblems('.env', 'BUN_AUTH_TOKEN=x\n', []), ['.env:1: BUN_AUTH_TOKEN would bring a registry credential back; env_allow may allow it by name']);
});

// R2.1, R2.2: by the line, never by the value; a reference is none.
test('a global .bunfig.toml: the lines that hold a registry credential as a value', () => {
  const text = [
    '[install]',
    'registry = { url = "https://r.example", token = "abc" }',
    '"@org" = { token = "$NPM_TOKEN", url = "https://r.example" }',
    '# token = "commented"',
    'registry = "https://registry.npmjs.org"',
    '"@two" = { username = "me", password = \'secret\', url = "https://r.example" }',
    '"@three" = "https://me:hunter2@registry.example/"',
    '"@four" = "https://me:$PASS@registry.example/"',
    'token = ""',
    '"//r.example/:_authToken" = "xyz"',
    // Found by the code review of FR 0022: a dotted key, and a URL with an empty user.
    'registry.token = "npm_abc"',
    '"@five" = "https://:secret@registry.example/"',
  ].join('\r\n');
  assert.deepEqual(bunfigCredentialLines(text), [2, 6, 7, 10, 11, 12]);
});

test('the global .bunfig.toml a session reads: $HOME, or XDG_CONFIG_HOME only where env_pass passes it', () => {
  const env = { HOME: '/Users/x', XDG_CONFIG_HOME: '/Users/x/.cfg' };
  assert.equal(sessionBunfig(env, []), '/Users/x/.bunfig.toml');
  assert.equal(sessionBunfig(env, ['XDG_CONFIG_HOME']), '/Users/x/.cfg/.bunfig.toml');
  assert.equal(sessionBunfig({ HOME: '/Users/x', XDG_CONFIG_HOME: 'relative' }, ['XDG_CONFIG_HOME']), '/Users/x/.bunfig.toml');
});

/** A checkout whose base has `files`. */
async function base(t: TestContext, files: Record<string, string>) {
  const repo = await makeRepo(t);
  repo.write({ 'a.txt': 'a\n', ...files });
  await repo.commit('chore: files');
  await repo.push();
  return repo;
}

test('a Bun project: bun.lock or bun.lockb at the root of the base, never below it', async (t) => {
  for (const [files, want] of [
    [{ 'bun.lock': '{}\n' }, true],
    [{ 'bun.lockb': 'bin' }, true],
    [{ 'package-lock.json': '{}\n' }, false],
    [{ 'apps/web/bun.lock': '{}\n' }, false],
  ] as const) {
    const repo = await base(t, files);
    const ctx = testCtx({ cwd: repo.work, env: repo.env });
    assert.equal(await isBunProject(ctx, await locateRepo(ctx), 'origin/main'), want, JSON.stringify(files));
  }
});

// R2.1, R2.3
test('doctor: bun on the PATH of a Bun project, and the global .bunfig.toml warned of, attended only', async (t) => {
  const repo = await base(t, { 'bun.lock': '{}\n' });
  const home = tempDir(t);
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(home, '.bunfig.toml'), '[install]\nregistry = { url = "https://r.example", token = "abc" }\n');
  const p = { base: 'main', envPass: [] };
  const at = (path: string) => testCtx({ cwd: repo.work, env: { ...repo.env, HOME: home, PATH: path } });

  const without = at('/usr/bin:/bin');
  const missing = await bunChecks(without, await locateRepo(without), p, false);
  assert.deepEqual(missing.map((c) => [c.level, c.detail, c.fix]).slice(0, 1), [
    ['error', "origin/main has Bun's lockfile, and bun is not on the PATH: the project's commands and its sessions need it", 'brew install bun'],
  ]);

  writeFileSync(join(bin, 'bun'), '#!/bin/sh\n', { mode: 0o755 });
  const ctx = at(`${bin}:/usr/bin:/bin`);
  const checks = await bunChecks(ctx, await locateRepo(ctx), p, false);
  assert.deepEqual(checks.map((c) => [c.level, c.detail]), [
    ['ok', `Bun's lockfile on origin/main; bun is ${join(bin, 'bun')}`],
    ['warn', "~/.bunfig.toml:2 holds a registry credential: a session's bun install and bun publish log in with it"],
  ]);
  assert.ok(checks.every((c) => !`${c.detail} ${c.fix ?? ''}`.includes('abc')), 'never the value');
  // Autonomous, the agent's HOME is its own.
  assert.deepEqual((await bunChecks(ctx, await locateRepo(ctx), p, true)).map((c) => c.level), ['ok']);
  // A global file Bun cannot read is one it skips: no warning, and never an error (code review).
  spawnSync('/bin/rm', ['-f', join(home, '.bunfig.toml')]);
  mkdirSync(join(home, '.bunfig.toml'));
  assert.deepEqual((await bunChecks(ctx, await locateRepo(ctx), p, false)).map((c) => c.level), ['ok']);
  // A project without Bun's lockfile: nothing.
  const npm = await base(t, { 'package-lock.json': '{}\n' });
  const nctx = testCtx({ cwd: npm.work, env: { ...npm.env, HOME: home, PATH: '/usr/bin:/bin' } });
  assert.deepEqual(await bunChecks(nctx, await locateRepo(nctx), p, false), []);
});

// R4
test('the hint to install Playwright names the project\'s own package manager', (t) => {
  const top = tempDir(t);
  assert.equal(packageManagerAt(top), 'npm');
  assert.equal(designChecks(top, {})[0]?.fix, 'npm install --save-dev playwright && npx playwright install chromium');
  writeFileSync(join(top, 'bun.lock'), '{}\n');
  assert.equal(packageManagerAt(top), 'bun');
  assert.deepEqual(playwrightInstall('bun'), { add: 'bun add -d playwright', browser: 'bunx playwright install chromium' });
  assert.equal(designChecks(top, {})[0]?.fix, 'bun add -d playwright && bunx playwright install chromium');
});
