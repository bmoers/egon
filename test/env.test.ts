import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { agentKeepNames, agentKeepProblem, claudeEnv, commandEnv, DOCKER_HELPER, GIT_SSH_COMMAND, gitIdentity, prepareIsolatedPlaces, reservedName } from '../core/env.ts';
import { run } from '../core/wrap/proc.ts';
import { UsageError } from '../core/errors.ts';
import { parseProfile, type Profile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { testCtx } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { localSessionEnv } from '../core/cycle.ts';

const iso = {
  places: {
    ghConfigDir: '/state/isolated/gh',
    cloudsdkConfigDir: '/state/isolated/gcloud',
    dockerConfigDir: '/state/isolated/docker',
    azureConfigDir: '/state/isolated/azure',
    binDir: '/state/isolated/bin',
  },
  author: { name: 'Bo', email: 'bo@example.test' },
};

const FIXED = {
  // The core's bin first: docker's credential helper of the core.
  PATH: '/state/isolated/bin:/bin',
  GH_CONFIG_DIR: '/state/isolated/gh',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_SSH_COMMAND,
  KUBECONFIG: '/dev/null',
  CLOUDSDK_CONFIG: '/state/isolated/gcloud',
  AWS_CONFIG_FILE: '/dev/null',
  AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
  DOCKER_CONFIG: '/state/isolated/docker',
  AZURE_CONFIG_DIR: '/state/isolated/azure',
  NPM_CONFIG_USERCONFIG: '/dev/null',
  GIT_AUTHOR_NAME: 'Bo',
  GIT_AUTHOR_EMAIL: 'bo@example.test',
  GIT_COMMITTER_NAME: 'Bo',
  GIT_COMMITTER_EMAIL: 'bo@example.test',
};

const machine = loadConfig({
  PATH: '/bin',
  HOME: '/Users/bo',
  USER: 'bo',
  LOGNAME: 'bo',
  SHELL: '/bin/zsh',
  LANG: 'de_CH.UTF-8',
  LC_ALL: 'de_CH.UTF-8',
  TERM: 'xterm',
  TMPDIR: '/tmp/bo',
  NODE_OPTIONS: '--max-old-space-size=4096',
  GH_TOKEN: 'g',
  GITHUB_TOKEN: 'g',
  SSH_AUTH_SOCK: '/tmp/agent.sock',
  GIT_ASKPASS: '/bin/askpass',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'credential.helper',
  GIT_CONFIG_VALUE_0: 'osxkeychain',
  ANTHROPIC_API_KEY: 'k',
  CLAUDE_CODE_OAUTH_TOKEN: 'from-shell',
  CLAUDE_CONFIG_DIR: '/Users/bo/.claude-work',
  AWS_PROFILE: 'prod',
  KUBECONFIG: '/Users/bo/.kube/prod',
  EGON_SESSION: 'build',
});

const BASE = {
  PATH: '/bin',
  HOME: '/Users/bo',
  USER: 'bo',
  LOGNAME: 'bo',
  SHELL: '/bin/zsh',
  LANG: 'de_CH.UTF-8',
  LC_ALL: 'de_CH.UTF-8',
  TERM: 'xterm',
  TMPDIR: '/tmp/bo',
};

test('profile commands: built anew from the base, env_pass and the core values; nothing else', () => {
  assert.deepEqual(commandEnv(machine, [], iso, { EGON_FR: '0001' }), { ...BASE, EGON_FR: '0001', ...FIXED });
  assert.equal(commandEnv(machine, ['NODE_OPTIONS'], iso, {})['NODE_OPTIONS'], '--max-old-space-size=4096');
  // Neither the machine nor extra overrides a value of the core.
  assert.equal(commandEnv(machine, [], iso, { KUBECONFIG: '/x' })['KUBECONFIG'], '/dev/null');
});

test("the person's ignore file is the one git setting carried over, into commands and sessions", () => {
  const env = commandEnv(machine, [], { ...iso, excludesFile: '/Users/bo/.gitignore' }, {});
  assert.deepEqual([env['GIT_CONFIG_COUNT'], env['GIT_CONFIG_KEY_0'], env['GIT_CONFIG_VALUE_0']], ['1', 'core.excludesFile', '/Users/bo/.gitignore']);
  assert.equal(env['GIT_CONFIG_GLOBAL'], '/dev/null');
  assert.equal(commandEnv(machine, [], iso, {})['GIT_CONFIG_COUNT'], undefined);
});

test('sessions: the same, plus token, own config dir, the compact window, no auto memory and no background tasks', () => {
  assert.deepEqual(claudeEnv(machine, [], iso, { token: 'tok', configDir: '/repo/.egon/claude', compactWindow: 1_000_000 }, { EGON_SESSION: 'build' }), {
    ...BASE,
    EGON_SESSION: 'build',
    ...FIXED,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: '1000000',
    CLAUDE_CODE_OAUTH_TOKEN: 'tok',
    CLAUDE_CONFIG_DIR: '/repo/.egon/claude',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  });
  // auto leaves it to Claude Code; the machine's own value never comes along.
  const env = claudeEnv({ ...machine, env: { ...machine.env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200k' } }, [], iso, { token: 'tok', configDir: '/c', compactWindow: 'auto' }, {});
  assert.equal(env['CLAUDE_CODE_AUTO_COMPACT_WINDOW'], undefined);
  assert.equal(claudeEnv(machine, [], iso, { token: 'tok', configDir: '/c', compactWindow: 400_000 }, {})['CLAUDE_CODE_AUTO_COMPACT_WINDOW'], '400000');
});

test('env_pass: names only, never a credential or a value of the core', () => {
  for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'SSH_AUTH_SOCK', 'GIT_ASKPASS', 'GIT_CONFIG_COUNT', 'GIT_SSH_COMMAND', 'ANTHROPIC_API_KEY', 'CLAUDE_CONFIG_DIR', 'AWS_PROFILE', 'KUBECONFIG', 'CLOUDSDK_CONFIG', 'EGON_FR', 'NPM_TOKEN', 'NPM_CONFIG_USERCONFIG', 'NODE_AUTH_TOKEN', 'DOCKER_CONFIG', 'AZURE_CONFIG_DIR', 'NETRC']) {
    assert.ok(reservedName(name), name);
  }
  assert.equal(reservedName('NODE_OPTIONS'), undefined);
  // In either case: npm reads npm_config_userconfig as well.
  assert.ok(reservedName('npm_config_userconfig'));
  assert.ok(reservedName('gh_token'));
  assert.deepEqual(parseProfile(profileText('env_pass: [NODE_OPTIONS, JAVA_HOME]')).envPass, ['NODE_OPTIONS', 'JAVA_HOME']);
  assert.throws(
    () => parseProfile(profileText('env_pass: [GH_TOKEN, PATH, "A-B", AWS_PROFILE]')),
    (e: unknown) =>
      e instanceof UsageError &&
      /GH_TOKEN would bring a GitHub or SSH credential back/.test(e.message) &&
      /PATH is always passed/.test(e.message) &&
      /'A-B' is not a variable name/.test(e.message) &&
      /AWS_PROFILE would bring a cloud credential back/.test(e.message),
  );
});

test('places: empty at every start; author from the env of a session, else the main checkout', async (t) => {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const places = prepareIsolatedPlaces(r);
  assert.equal(places.ghConfigDir, join(r.stateDir, 'isolated', 'gh'));
  writeFileSync(join(places.ghConfigDir, 'hosts.yml'), 'github.com: {}\n');
  writeFileSync(join(places.cloudsdkConfigDir, 'credentials.db'), 'x');
  prepareIsolatedPlaces(r);
  assert.deepEqual(readdirSync(places.ghConfigDir), []);
  assert.deepEqual(readdirSync(places.cloudsdkConfigDir), []);
  assert.ok(existsSync(places.cloudsdkConfigDir));
  // Docker: a config that names the core's helper, which knows no registry.
  assert.deepEqual(JSON.parse(readFileSync(join(places.dockerConfigDir, 'config.json'), 'utf8')), {
    auths: {},
    credsStore: DOCKER_HELPER,
    cliPluginsExtraDirs: ['/opt/homebrew/lib/docker/cli-plugins', '/usr/local/lib/docker/cli-plugins'],
  });
  // With a home, the person's plugin folder too (FR 0014 R6): docker compose is found.
  const withHome = prepareIsolatedPlaces(r, '', '/Users/someone');
  assert.deepEqual(JSON.parse(readFileSync(join(withHome.dockerConfigDir, 'config.json'), 'utf8')).cliPluginsExtraDirs, [
    '/Users/someone/.docker/cli-plugins',
    '/opt/homebrew/lib/docker/cli-plugins',
    '/usr/local/lib/docker/cli-plugins',
  ]);
  const get = await run(join(places.binDir, `docker-credential-${DOCKER_HELPER}`), ['get'], { input: 'https://index.docker.io/v1/\n' });
  assert.equal(get.code, 1);
  assert.equal(get.stdout, 'credentials not found in native keychain\n');

  // The test env sets user.name and user.email through GIT_CONFIG_*.
  assert.deepEqual(await gitIdentity(ctx, r), { name: 'Test Owner', email: 'owner@example.invalid' });
  const inSession = testCtx({ cwd: repo.work, env: { ...repo.env, GIT_AUTHOR_NAME: 'Bo', GIT_AUTHOR_EMAIL: 'bo@example.test' } });
  assert.deepEqual(await gitIdentity(inSession, r), { name: 'Bo', email: 'bo@example.test' });
  const env = Object.fromEntries(Object.entries(repo.env).filter(([k]) => !/^GIT_CONFIG_(COUNT|KEY_|VALUE_)/.test(k)));
  const plain = testCtx({ cwd: repo.work, env });
  await assert.rejects(
    gitIdentity(plain, r),
    (e: unknown) =>
      e instanceof UsageError &&
      /user\.name or user\.email is not set/.test(e.message) &&
      e.turn?.steps[0]?.copy?.join('\n') === 'git config user.name "<your name>"\ngit config user.email "<your email>"' &&
      e.turn.again === true,
  );
});

// ADR-010 §2.13
test('names for the agent\'s wrapper: capital letters, digits and single _, none a shell or the loader reads', () => {
  for (const name of ['XDG_CONFIG_HOME', 'TEST_PASSWORD', 'AWS_PROFILE', 'A1']) assert.equal(agentKeepProblem(name), undefined, name);
  for (const name of ['MallocLogFile', 'npm_config_x', 'NSZombieEnabled', 'A__B', '_A', 'A_', '1A']) assert.match(agentKeepProblem(name) ?? '', /capital letters/, name);
  for (const name of ['SHELLOPTS', 'BASHOPTS', 'PS4', 'BASH_ENV', 'ENV', 'IFS', 'CDPATH', 'GLOBIGNORE', 'POSIXLY_CORRECT', 'TZ', 'DYLD_INSERT_LIBRARIES', 'LD_PRELOAD', 'PATH_LOCALE', 'NLSPATH', 'CFFIXED_USER_HOME', 'OBJC_DISABLE_INITIALIZE_FORK_SAFETY', 'SUDO_ASKPASS']) {
    assert.match(agentKeepProblem(name) ?? '', /a shell, the loader or a library of the system/, name);
  }
});

test('the names sudo keeps for the agent: every name the core gives a session or a command, and the profile\'s that may be kept', async (t) => {
  const keep = agentKeepNames(['XDG_CONFIG_HOME', 'MallocLogFile', 'PS4'], ['TEST_PASSWORD']);
  assert.deepEqual(keep, [...keep].sort());
  for (const name of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'TERM', 'GH_CONFIG_DIR', 'GIT_SSH_COMMAND', 'GIT_AUTHOR_NAME', 'DOCKER_CONFIG', 'NPM_CONFIG_USERCONFIG', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'DOCKER_HOST', 'BUILDX_CONFIG', 'EGON_*', 'LC_*', 'GIT_CONFIG_KEY_*', 'XDG_CONFIG_HOME', 'TEST_PASSWORD']) {
    assert.ok(keep.includes(name), name);
  }
  for (const name of ['USER', 'LOGNAME', 'SHELL', 'MallocLogFile', 'PS4']) assert.ok(!keep.includes(name), name);
  // Whatever a session and a profile command get is covered: by name or by a wildcard.
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, LC_ALL: 'C', XDG_CONFIG_HOME: '/x' } });
  const r = await locateRepo(ctx);
  const iso = { places: prepareIsolatedPlaces(r), author: { name: 'a', email: 'a@b' }, excludesFile: '/x' };
  // A session of the stage local as well (cycle.ts): BASH_MAX_TIMEOUT_MS (code review of the build).
  const local = await localSessionEnv(ctx, undefined, { limits: { commandMinutes: 5 } } as Profile);
  const env = claudeEnv(ctx.config, ['XDG_CONFIG_HOME'], iso, { token: 't', configDir: '/c', compactWindow: 1_000_000 }, { ...local, EGON_FR: '0001', DOCKER_HOST: 'unix:///s', TEST_PASSWORD: 'p' });
  assert.ok('BASH_MAX_TIMEOUT_MS' in env);
  const kept = (n: string) => keep.some((k) => (k.endsWith('*') ? n.startsWith(k.slice(0, -1)) : n === k));
  for (const name of Object.keys(env)) if (!['USER', 'LOGNAME', 'SHELL'].includes(name)) assert.ok(kept(name), name);
});
