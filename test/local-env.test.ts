// FR 0021: the project's local env files in every clone, and names the profile allows.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyToAgent } from '../core/agent.ts';
import { storeLocalEnv } from '../core/commands/host.ts';
import { localEnvChecks } from '../core/doctor.ts';
import { allowProblem, envFileNames, envFileProblems, reservation, reservedName } from '../core/env.ts';
import { UsageError } from '../core/errors.ts';
import { writeSharedAs, type HostSystem } from '../core/host/system.ts';
import { hostEnvPlan } from '../core/local-env.ts';
import { parseProfile } from '../core/profile.ts';
import { readFrState } from '../core/state.ts';
import { prepareWork } from '../core/work.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';
import { makeWorld, VERIFY } from './helpers/run-world.ts';
import { testCtx } from './helpers/ctx.ts';

const fails = (frontmatter: string, pattern: RegExp) =>
  assert.throws(
    () => parseProfile(profileText(frontmatter)),
    (error: unknown) => error instanceof UsageError && pattern.test(error.message),
  );

// R1.1, R1.2, R1.3
test('env_allow: cloud and registry names by name; never GitHub, Claude or what the core sets; env_pass takes an allowed one', () => {
  const p = parseProfile(profileText('env_allow: [GOOGLE_APPLICATION_CREDENTIALS, NPM_TOKEN]\nenv_pass: [GOOGLE_APPLICATION_CREDENTIALS]'));
  assert.deepEqual(p.envAllow, ['GOOGLE_APPLICATION_CREDENTIALS', 'NPM_TOKEN']);
  assert.deepEqual(p.envPass, ['GOOGLE_APPLICATION_CREDENTIALS']);
  fails('env_allow: [GH_TOKEN]', /env_allow GH_TOKEN can never be allowed: it would bring a GitHub or SSH credential back/);
  fails('env_allow: [DOCKER_HOST]', /env_allow DOCKER_HOST can never be allowed: it is set by the core/);
  fails('env_allow: [ANTHROPIC_API_KEY]', /env_allow ANTHROPIC_API_KEY can never be allowed: it would change how Claude Code logs in/);
  fails('env_allow: [CLOUDSDK_CONFIG]', /env_allow CLOUDSDK_CONFIG can never be allowed: it is set by the core/);
  fails('env_allow: [MY_KEY]', /env_allow MY_KEY is not reserved; it needs no allowance/);
  fails('env_pass: [GOOGLE_APPLICATION_CREDENTIALS]', /env_pass GOOGLE_APPLICATION_CREDENTIALS would bring a cloud credential back; env_allow may allow it by name/);
});

test('the groups of reserved names: which the profile may allow', () => {
  for (const name of ['AWS_ACCESS_KEY_ID', 'CLOUDSDK_CORE_PROJECT', 'GOOGLE_APPLICATION_CREDENTIALS', 'AZURE_CLIENT_ID', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'npm_config_registry', 'DOCKER_BUILDKIT', 'NETRC']) {
    assert.equal(reservation(name)?.allowable, true, name);
  }
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK', 'GIT_ASKPASS', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'EGON_FR', 'KUBECONFIG', 'AWS_CONFIG_FILE', 'DOCKER_CONFIG', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'NPM_CONFIG_USERCONFIG']) {
    assert.equal(reservation(name)?.allowable, false, name);
  }
  assert.equal(reservation('DATABASE_URL'), undefined);
  assert.equal(reservedName('GOOGLE_APPLICATION_CREDENTIALS', ['google_application_credentials']), undefined, 'in one case');
  assert.equal(allowProblem('lower case ok'), "'lower case ok' is not a variable name");
});

test('local_env: files relative to the root, none twice', () => {
  assert.deepEqual(parseProfile(profileText('local_env: [.env, apps/api/.env.local]')).localEnv, ['.env', 'apps/api/.env.local']);
  for (const bad of ['/etc/env', '../.env', 'a/./b', '.git/x', 'dir/', 'a//b', '.GIT/hooks/pre-commit', 'vendor/lib/.git/config']) fails(`local_env: ['${bad}']`, /local_env '.*' is not a file relative to the repository's root, outside \.git/);
  for (const config of ['.claude/settings.local.json', 'CLAUDE.md', 'apps/api/.mcp.json']) fails(`local_env: ['${config}']`, /local_env '.*' is in the agent configuration, which only a human changes/);
  fails('local_env: [.env, .env]', /local_env '\.env' is named twice/);
});

test('a local env file: its names by line, and the reserved ones the profile does not allow', () => {
  const text = '# dev\nGREETING=hello\n\nexport DATABASE_URL=postgres://x\nGH_TOKEN=abc\nGOOGLE_APPLICATION_CREDENTIALS=/k.json\n';
  assert.deepEqual(envFileNames(text), [
    { name: 'GREETING', line: 2 },
    { name: 'DATABASE_URL', line: 4 },
    { name: 'GH_TOKEN', line: 5 },
    { name: 'GOOGLE_APPLICATION_CREDENTIALS', line: 6 },
  ]);
  assert.deepEqual(envFileProblems('.env', text, ['GOOGLE_APPLICATION_CREDENTIALS']), ['.env:5: GH_TOKEN would bring a GitHub or SSH credential back']);
  assert.equal(envFileProblems('.env', text, []).length, 2);
  // Every line end dotenv takes, not only \n (security review of FR 0021): CRLF, a lone \r, U+2028.
  for (const [what, br] of [['CRLF', '\r\n'], ['CR', '\r'], ['U+2028', '\u2028'], ['U+2029', '\u2029']]) {
    assert.deepEqual(envFileProblems('.env', `A=1${br}GH_TOKEN=x${br}`, []), ['.env:2: GH_TOKEN would bring a GitHub or SSH credential back'], what);
  }
  // NAME: value, which dotenv and Compose read too (code review of FR 0021).
  assert.deepEqual(envFileProblems('.env', 'A=1\nGH_TOKEN: x\n  export NPM_TOKEN :y\n', []), [
    '.env:2: GH_TOKEN would bring a GitHub or SSH credential back',
    '.env:3: NPM_TOKEN would bring a registry credential back; env_allow may allow it by name',
  ]);
});

/** An FR's clone, with `.env` ignored on the base and a `.env` in the person's checkout. */
async function withEnv(t: TestContext, options: { env?: string; ignore?: boolean; allow?: string } = {}) {
  const profile = profileText(`local_env: [.env]${options.allow ? `\nenv_allow: [${options.allow}]` : ''}\ncommands:\n  verify: test -f src/a.ts`);
  const w = await makeFrWorktree(t, { state: true, profile, files: options.ignore === false ? {} : { '.gitignore': '.env\n' } });
  if (options.env !== undefined) writeFileSync(join(w.repo.work, '.env'), options.env);
  const frc = await w.open();
  return { w, frc };
}

// R2.1, R2.2, R2.3
test('prepareWork puts the local env files into the clone; not ignored, missing, or with a reserved name: nothing copied', async (t) => {
  const ok = await withEnv(t, { env: 'GREETING=hello\n' });
  await prepareWork(ok.w.ctx, ok.frc);
  assert.equal(readFileSync(join(ok.frc.work, '.env'), 'utf8'), 'GREETING=hello\n');
  assert.equal(statSync(join(ok.frc.work, '.env')).mode & 0o777, 0o600);
  // Anew each time: a change in the person's checkout arrives, and a link the session left at the
  // target is removed, never followed.
  const elsewhere = join(mkdtempSync(join(tmpdir(), 'egon-elsewhere-')), 'victim');
  writeFileSync(elsewhere, 'untouched\n');
  const target = join(ok.frc.work, '.env');
  spawnSync('/bin/rm', ['-f', target]);
  symlinkSync(elsewhere, target);
  writeFileSync(join(ok.w.repo.work, '.env'), 'GREETING=again\n');
  await prepareWork(ok.w.ctx, ok.frc);
  assert.equal(lstatSync(target).isSymbolicLink(), false);
  assert.equal(readFileSync(target, 'utf8'), 'GREETING=again\n');
  assert.equal(readFileSync(elsewhere, 'utf8'), 'untouched\n');

  const missing = await withEnv(t);
  await assert.rejects(prepareWork(missing.w.ctx, missing.frc), /local_env names \.env, which is not in /);

  const seen = await withEnv(t, { env: 'GREETING=hello\n', ignore: false });
  await assert.rejects(prepareWork(seen.w.ctx, seen.frc), /\.env is not ignored by git in .*: a copy could land in a commit/);
  assert.equal(existsSync(join(seen.frc.work, '.env')), false);

  const token = await withEnv(t, { env: 'A=1\nB=2\nGH_TOKEN=x\n' });
  await assert.rejects(prepareWork(token.w.ctx, token.frc), /\.env:3: GH_TOKEN would bring a GitHub or SSH credential back/);
  // A file that cannot be read is named, not thrown at the run.
  const folder = await withEnv(t);
  mkdirSync(join(folder.w.repo.work, '.env'));
  await assert.rejects(prepareWork(folder.w.ctx, folder.frc), /local_env names \.env, and .* cannot be read \(EISDIR\)/);
  const cloud = await withEnv(t, { env: 'GOOGLE_APPLICATION_CREDENTIALS=/k.json\n' });
  await assert.rejects(prepareWork(cloud.w.ctx, cloud.frc), /\.env:1: GOOGLE_APPLICATION_CREDENTIALS would bring a cloud credential back; env_allow may allow it by name/);
  const allowed = await withEnv(t, { env: 'GOOGLE_APPLICATION_CREDENTIALS=/k.json\n', allow: 'GOOGLE_APPLICATION_CREDENTIALS' });
  await prepareWork(allowed.w.ctx, allowed.frc);
  assert.equal(readFileSync(join(allowed.frc.work, '.env'), 'utf8'), 'GOOGLE_APPLICATION_CREDENTIALS=/k.json\n');
});

test('the copy into a clone makes no folder past a link the session left on the way', async (t) => {
  const { w, frc } = await withEnv(t, { env: 'A=1\n' });
  await prepareWork(w.ctx, frc);
  const outside = mkdtempSync(join(tmpdir(), 'egon-outside-'));
  symlinkSync(outside, join(frc.work, 'apps'));
  await assert.rejects(copyToAgent(w.ctx, frc.agent, join(w.repo.work, '.env'), frc.work, join(frc.work, 'apps/api/.env')), /a link on the way to apps\/api\/\.env/);
  assert.equal(existsSync(join(outside, 'api')), false);
  await copyToAgent(w.ctx, frc.agent, join(w.repo.work, '.env'), frc.work, join(frc.work, 'web/app/.env'));
  assert.equal(readFileSync(join(frc.work, 'web/app/.env'), 'utf8'), 'A=1\n');
});

// R2.1
test('run: a verify that reads .env passes, since the clones of the base and the FR have it', async (t) => {
  const profile = profileText(`local_env: [.env]\n${VERIFY.replace('verify: "', 'verify: "grep -q GREETING=hello .env && ')}`);
  const w = await makeWorld(t, { profile, frs: { 'docs/features/ready/0001-a-small-feature.md': frText(), '.gitignore': '.env\n' } });
  writeFileSync(join(w.repo.work, '.env'), 'GREETING=hello\n');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');

  const none = await makeWorld(t, { profile, frs: { 'docs/features/ready/0001-a-small-feature.md': frText(), '.gitignore': '.env\n' } });
  const out = await none.run();
  assert.equal(out.end, 'refused');
  assert.match(out.message, /local_env names \.env, which is not in /);
  // It says so, with what to do; no FR was taken.
  assert.ok(none.channel.notices.some((n) => n.event === 'waiting' && /egon run again/.test(n.next) && n.waiting?.for === 'local_env'));
  assert.equal(none.sessions.length, 0);
});

// R2.2: refused before the FR is reserved (code review of FR 0021).
test('run: a local env file the base does not ignore keeps every FR from being taken', async (t) => {
  const profile = profileText(`local_env: [.env]\n${VERIFY}`);
  const w = await makeWorld(t, { profile, frs: { 'docs/features/ready/0001-a-small-feature.md': frText() } });
  writeFileSync(join(w.repo.work, '.env'), 'GREETING=hello\n');
  const out = await w.run();
  assert.equal(out.end, 'refused');
  assert.match(out.message, /^\.env is not ignored by git in .*: a copy could land in a commit/);
  assert.ok(w.channel.notices.some((n) => n.event === 'waiting' && /\.gitignore through a pull request/.test(n.next) && n.waiting?.for === 'ignore'));
  assert.equal(w.sessions.length, 0);
  assert.equal(readFrState(w.r, '0001'), undefined);
  assert.equal(await w.repo.git.out(['ls-remote', '--heads', 'origin', 'fr/0001'], { cwd: w.repo.work }), '');
});

// R3.1
test('egon host env: a key file of an allowed name goes to files/, and the value points there; others stay', () => {
  const text = 'GREETING=hello\nexport GOOGLE_APPLICATION_CREDENTIALS="~/keys/k.json"\nNPM_TOKEN=abc\nAWS_PROFILE=dev\n';
  const plan = hostEnvPlan(text, ['GOOGLE_APPLICATION_CREDENTIALS', 'AWS_PROFILE'], '/Users/x', '/var/egon/p/env', (p) => p === '/Users/x/keys/k.json');
  assert.deepEqual(plan.keys, [{ name: 'GOOGLE_APPLICATION_CREDENTIALS', from: '/Users/x/keys/k.json' }]);
  assert.equal(plan.text, 'GREETING=hello\nexport GOOGLE_APPLICATION_CREDENTIALS=/var/egon/p/env/files/GOOGLE_APPLICATION_CREDENTIALS\nNPM_TOKEN=abc\nAWS_PROFILE=dev\n');
  const colon = hostEnvPlan('GOOGLE_APPLICATION_CREDENTIALS: /k.json\n', ['GOOGLE_APPLICATION_CREDENTIALS'], '/Users/x', '/e', () => true);
  assert.equal(colon.text, 'GOOGLE_APPLICATION_CREDENTIALS: /e/files/GOOGLE_APPLICATION_CREDENTIALS\n');
  // A CRLF file keeps its line ends, and its key line is found.
  const crlf = hostEnvPlan('A=1\r\nGOOGLE_APPLICATION_CREDENTIALS=/k.json\r\n', ['GOOGLE_APPLICATION_CREDENTIALS'], '/Users/x', '/e', () => true);
  assert.equal(crlf.text, 'A=1\r\nGOOGLE_APPLICATION_CREDENTIALS=/e/files/GOOGLE_APPLICATION_CREDENTIALS\r\n');
});

test('egon host env writes 0640 files in 0750 folders below env/, and refuses a link on the way', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'egon-hostenv-')));
  // The script as it runs, here as this user instead of the core user.
  const sys = { runner: async (command: string, args: readonly string[], options?: { input?: string | Buffer }) => {
    const r = spawnSync(command, args, { input: options?.input, encoding: 'utf8' });
    return { code: r.status, signal: r.signal, timedOut: false, stdout: r.stdout, stderr: r.stderr, stdoutBytes: Buffer.from(r.stdout) };
  } } as unknown as HostSystem;
  const env = join(root, 'env');
  // env/ is root's to make (egon host env); without it nothing is written.
  await assert.rejects(writeSharedAs(sys, { user: 'x', sudo: 'sudo' }, env, '.env', 'A=1\n'), /not in a folder of egon's/);
  mkdirSync(env, { mode: 0o700 });
  await writeSharedAs(sys, { user: 'x', sudo: 'sudo' }, env, 'apps/api/.env', 'A=1\n');
  assert.equal(readFileSync(join(env, 'apps/api/.env'), 'utf8'), 'A=1\n');
  assert.equal(statSync(join(env, 'apps/api/.env')).mode & 0o777, 0o640);
  assert.equal(statSync(join(env, 'apps')).mode & 0o777, 0o750);
  assert.equal(statSync(env).mode & 0o777, 0o750);
  const out = mkdtempSync(join(tmpdir(), 'egon-out-'));
  symlinkSync(out, join(env, 'out'));
  await assert.rejects(writeSharedAs(sys, { user: 'x', sudo: 'sudo' }, env, 'out/deeper/.env', 'B=2\n'), /is behind a link/);
  assert.equal(existsSync(join(out, 'deeper')), false, 'no folder made past the link');
  // A key file as it is, byte for byte.
  const bytes = Buffer.from([0x30, 0x82, 0xff, 0x00, 0xc3]);
  await writeSharedAs(sys, { user: 'x', sudo: 'sudo' }, env, 'files/KEY', bytes);
  assert.deepEqual(readFileSync(join(env, 'files/KEY')), bytes);
});

// R3, R3.1: as root it makes env/ itself; everything is checked before anything is stored.
test('egon host env stores the files, moves the key files, and leaves nothing behind it should not', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'egon-store-')));
  const main = join(root, 'checkout');
  const home = join(root, 'home');
  mkdirSync(join(main, 'apps/api'), { recursive: true });
  mkdirSync(join(home, 'keys'), { recursive: true });
  const key = Buffer.from([0x30, 0x82, 0xff, 0x00]);
  writeFileSync(join(home, 'keys/k.json'), key);
  writeFileSync(join(main, '.env'), 'GREETING=hello\nGOOGLE_APPLICATION_CREDENTIALS=~/keys/k.json\n');
  writeFileSync(join(main, 'apps/api/.env'), 'PORT=1\n');
  const p = { root: join(root, 'project'), coreUser: '_egon_p', group: '_egon_p' };
  mkdirSync(p.root);
  const chowns: string[][] = [];
  const sys = { path: '/usr/bin:/bin', runner: async (command: string, args: readonly string[], options?: { input?: string | Buffer }) => {
    if (command === 'chown') {
      chowns.push([...args]);
      return { code: 0, signal: null, timedOut: false, stdout: '', stderr: '', stdoutBytes: Buffer.alloc(0) };
    }
    // The scripts as they run, here as this user instead of the core user.
    const r = spawnSync(command, args, { input: options?.input });
    return { code: r.status, signal: r.signal, timedOut: false, stdout: r.stdout.toString(), stderr: r.stderr.toString(), stdoutBytes: r.stdout };
  } } as unknown as HostSystem;
  const ctx = testCtx({ env: { PATH: process.env['PATH'] ?? '', HOME: home, SUDO_UID: String(process.getuid?.()) } });
  const profile = { localEnv: ['.env', 'apps/api/.env'], envAllow: ['GOOGLE_APPLICATION_CREDENTIALS'] };
  const env = join(p.root, 'env');

  // A key file left from before goes; the one a line points to stays.
  mkdirSync(join(env, 'files'), { recursive: true });
  writeFileSync(join(env, 'files/AWS_SHARED_KEY'), 'old\n');
  await storeLocalEnv(ctx, sys, p, main, profile);
  assert.equal(statSync(env).mode & 0o777, 0o750);
  assert.deepEqual(chowns, [['_egon_p:_egon_p', env]]);
  assert.equal(readFileSync(join(env, '.env'), 'utf8'), `GREETING=hello\nGOOGLE_APPLICATION_CREDENTIALS=${join(env, 'files/GOOGLE_APPLICATION_CREDENTIALS')}\n`);
  assert.deepEqual(readFileSync(join(env, 'files/GOOGLE_APPLICATION_CREDENTIALS')), key);
  assert.equal(readFileSync(join(env, 'apps/api/.env'), 'utf8'), 'PORT=1\n');
  assert.equal(existsSync(join(env, 'files/AWS_SHARED_KEY')), false);
  assert.ok(ctx.captured.stdout.every((line) => !line.includes('hello')), 'no value printed');
  // FR 0042 R2.4
  assert.equal(
    // The path of the test's folder decides whether the files' line wraps.
    ctx.captured.stdout.join('\n').replaceAll(env, '/env').replace(/ in\n +/, ' in '),
    ['✓ stored /env/.env', '  2 name(s), not shown, for _egon_p and its agent', '  the file of GOOGLE_APPLICATION_CREDENTIALS in /env/files', '✓ stored /env/apps/api/.env', '  1 name(s), not shown, for _egon_p and its agent'].join('\n'),
  );

  // A problem in the second file: the first is not stored either.
  writeFileSync(join(main, '.env'), 'GREETING=changed\n');
  writeFileSync(join(main, 'apps/api/.env'), 'GH_TOKEN=x\n');
  await assert.rejects(storeLocalEnv(ctx, sys, p, main, profile), /apps\/api\/\.env:1: GH_TOKEN .*; nothing stored/);
  assert.match(readFileSync(join(env, '.env'), 'utf8'), /^GREETING=hello\n/);

  // A file that leads out of the checkout is not read as root.
  writeFileSync(join(main, 'apps/api/.env'), 'PORT=1\n');
  const secret = join(root, 'elsewhere');
  writeFileSync(secret, 'X=1\n');
  spawnSync('/bin/rm', ['-f', join(main, '.env')]);
  symlinkSync(secret, join(main, '.env'));
  await assert.rejects(storeLocalEnv(ctx, sys, p, main, profile), /\.env points outside .*; nothing stored/);

  // Root reads only the person's own files: a key file of someone else's is refused, the file
  // judged as opened (here: the person behind sudo is someone else).
  spawnSync('/bin/rm', ['-f', join(main, '.env')]);
  writeFileSync(join(main, '.env'), 'GOOGLE_APPLICATION_CREDENTIALS=/etc/hosts\n');
  const other = testCtx({ env: { PATH: process.env['PATH'] ?? '', HOME: home, SUDO_UID: String(process.getuid?.()) } });
  await assert.rejects(storeLocalEnv(other, sys, p, main, profile), /\/etc\/hosts is not yours: egon host env reads only files of the person behind sudo; nothing stored/);
  const someoneElse = testCtx({ env: { PATH: process.env['PATH'] ?? '', HOME: home, SUDO_UID: '4242' } });
  writeFileSync(join(main, '.env'), 'GREETING=hello\n');
  await assert.rejects(storeLocalEnv(someoneElse, sys, p, main, profile), /\.env is not yours/);
  await assert.rejects(storeLocalEnv(testCtx({ env: { HOME: home } }), sys, p, main, profile), /runs through sudo, by the person whose checkout it is/);
});

// R4.1
test('doctor: the local env files as the run copies them, and a warning for each allowed name', async (t) => {
  const ok = await withEnv(t, { env: 'GREETING=hello\nGOOGLE_APPLICATION_CREDENTIALS=/k.json\n', allow: 'GOOGLE_APPLICATION_CREDENTIALS' });
  const checks = await localEnvChecks(ok.w.ctx, ok.w.r, ok.frc.agent, ok.frc.profile);
  assert.deepEqual(checks.map((c) => [c.level, c.detail]), [
    ['ok', '.env goes into every clone (2 name(s))'],
    ['warn', 'sessions and the code they write may use GOOGLE_APPLICATION_CREDENTIALS, a cloud credential the profile allows (env_allow)'],
  ]);
  const bad = await withEnv(t, { env: 'GH_TOKEN=x\n' });
  assert.deepEqual((await localEnvChecks(bad.w.ctx, bad.w.r, bad.frc.agent, bad.frc.profile)).map((c) => c.level), ['error']);
  const seen = await withEnv(t, { env: 'A=1\n', ignore: false });
  assert.match((await localEnvChecks(seen.w.ctx, seen.w.r, seen.frc.agent, seen.frc.profile))[0]?.detail ?? '', /\.env is not ignored by git/);
});
