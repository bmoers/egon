import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UsageError } from '../core/errors.ts';
import { DEFAULT_SESSIONS, formatCompactWindow, parseProfile, parseProfileForPin } from '../core/profile.ts';
import { profileText } from './helpers/fr.ts';

function fails(frontmatter: string, pattern: RegExp): void {
  assert.throws(
    () => parseProfile(profileText(frontmatter)),
    (error: unknown) => error instanceof UsageError && pattern.test(error.message),
  );
}

test('an empty profile gets the defaults of ADR-003', () => {
  const p = parseProfile(profileText(''));
  assert.equal(p.base, 'main');
  assert.equal(p.paths.features, 'docs/features');
  assert.deepEqual(p.testEnv, []);
  assert.equal(p.merge, 'auto');
  assert.equal(p.identity, 'user');
  assert.equal(p.language, 'en');
  assert.equal(p.permissionMode, 'auto');
  assert.deepEqual(p.sessions.build, DEFAULT_SESSIONS.build);
  // No build_allowed: no limit on what an FR chooses with build (Boris, 2026-12-05).
  assert.deepEqual(p.sessions.buildAllowed, {});
  assert.deepEqual(p.sessions.buildAllowedByAgent, {});
  assert.deepEqual(parseProfile(profileText('sessions:\n  build_allowed:\n    model: []\n')).sessions.buildAllowed, {}, '[] limits nothing either');
  assert.deepEqual(p.limits, {
    fixRounds: 2,
    sessionMinutes: 120,
    commandMinutes: 30,
    ciMinutes: 60,
    deployMinutes: 30,
    postMergeMinutes: 30,
    answerHours: 24,
  });
  assert.equal(p.commands.verify, '');
  assert.equal(p.instructions, 'Project instructions.');
});

test('the profile of the first client project as planned', () => {
  const p = parseProfile(
    profileText(
      [
        'base: main',
        'paths:',
        '  features: fr',
        'commands:',
        '  setup: ""',
        '  verify: pnpm check && pnpm selftest:gates',
        'lockfiles: [pnpm-lock.yaml]',
        'weakening_patterns: [biome-ignore, "@ts-expect-error"]',
        'merge: manual',
        'identity: app',
        'language: en',
        'sessions:',
        '  review: { model: fable, effort: xhigh }',
        'limits:',
        '  fix_rounds: 3',
      ].join('\n'),
    ),
  );
  assert.equal(p.paths.features, 'fr');
  assert.equal(p.commands.verify, 'pnpm check && pnpm selftest:gates');
  assert.deepEqual(p.lockfiles, ['pnpm-lock.yaml']);
  assert.deepEqual(p.weakeningPatterns, ['biome-ignore', '@ts-expect-error']);
  assert.equal(p.merge, 'manual');
  assert.equal(p.identity, 'app');
  assert.deepEqual(p.sessions.review, { model: 'fable', effort: 'xhigh' });
  assert.deepEqual(p.sessions.pick, DEFAULT_SESSIONS.pick);
  assert.equal(p.limits.fixRounds, 3);
});

test('unknown keys are errors, so a typo never keeps a default silently', () => {
  fails('limits:\n  fix_round: 5', /limits\.fix_round is not a known key/);
  fails('protected_docs: [a]', /protected_docs is not a known key/);
  fails('commands:\n  lint: x', /commands\.lint is not a known key/);
  // T3 (FR 0010): every level checks against the core's key list.
  fails('sessions:\n  build:\n    temperature: 1', /sessions\.build\.temperature is not a known key/);
  fails('paths:\n  docs: x', /paths\.docs is not a known key/);
});

test('every problem is named at once', () => {
  assert.throws(
    () => parseProfile(profileText('merge: sometimes\nidentity: robot')),
    (error: unknown) =>
      error instanceof Error && /merge must be one of/.test(error.message) && /identity must be one of/.test(error.message),
  );
});

test('what is not built yet is refused', () => {
  fails('paths:\n  builds: docs/builds', /paths\.builds must be off/);
});

// FR 0015 R1.1
test('the stage remote alone: uat and deploy_url; the environment test by default', () => {
  const p = parseProfile(profileText('test_env: [remote]\ndeploy_url: ["https://test.example.com"]\ncommands:\n  uat: npx playwright test'));
  assert.deepEqual(p.testEnv, ['remote']);
  assert.equal(p.deployEnvironment, 'test');
  assert.deepEqual(p.deployUrl, ['https://test.example.com']);
  assert.deepEqual(p.uatSecrets, []);
  assert.equal(p.limits.deployMinutes, 30);
  const both = parseProfile(profileText('test_env: [local, remote]\ndeploy_url: ["https://pr-*.example.com"]\ndeploy_environment: staging\nuat_secrets: [TEST_PASSWORD]\nlimits:\n  deploy_minutes: 20\ncommands:\n  up: npm start\n  uat: npm run uat'));
  assert.deepEqual(both.testEnv, ['local', 'remote']);
  assert.equal(both.deployEnvironment, 'staging');
  assert.deepEqual(both.uatSecrets, ['TEST_PASSWORD']);
  assert.equal(both.limits.deployMinutes, 20);
});

// FR 0015 R1.2
test('the stage remote needs deploy_url and uat', () => {
  fails('test_env: [remote]\ncommands:\n  uat: npm run uat', /deploy_url is needed with the test stage remote/);
  fails('test_env: [remote]\ndeploy_url: ["https://test.example.com"]', /commands\.uat is needed with the test stage remote/);
});

// FR 0015 R1.3
test('deploy_url takes origins only, with a wildcard that cannot reach a shared suffix', () => {
  const remote = (url: string) => `test_env: [remote]\ncommands:\n  uat: npm run uat\ndeploy_url: ["${url}"]`;
  fails(remote('http://test.example.com'), /'http:\/\/test\.example\.com' must start with https:\/\//);
  fails(remote('https://test.example.com/app'), /must be an origin: https:\/\/host, without a path/);
  fails(remote('https://*.example.com'), /needs 3 fixed labels after a label of \* alone/);
  fails(remote('https://pr-*.com'), /needs 2 fixed labels after a label with \*/);
  fails('deploy_url: ["https://test.example.com"]', /deploy_url needs remote in test_env/);
});

// FR 0015 R1.5
test('uat_secrets: names of variables, none the core keeps, only with remote', () => {
  const remote = (names: string) => `test_env: [remote]\ncommands:\n  uat: npm run uat\ndeploy_url: ["https://test.example.com"]\nuat_secrets: [${names}]`;
  fails(remote('GH_TOKEN'), /uat_secrets GH_TOKEN would bring a GitHub or SSH credential back/);
  fails(remote('PATH'), /uat_secrets PATH is set by the core/);
  fails(remote('EGON_ENV_URL'), /uat_secrets EGON_ENV_URL is set by the core/);
  fails(remote('DOCKER_HOST'), /uat_secrets DOCKER_HOST would bring a registry credential back/);
  fails(remote('test-password'), /'test-password' is not a name of capital letters, digits and _/);
  fails('uat_secrets: [TEST_PASSWORD]', /uat_secrets needs remote in test_env/);
});

// FR 0016 R6.4
test('instance: what an instance needs in Docker, only with local, none without a value', () => {
  const local = (instance: string) => `test_env: [local]\ncommands:\n  up: docker compose up\n  uat: npm run uat\n${instance}`;
  assert.equal(parseProfile(profileText(local(''))).instance, undefined, 'no instance: up needs no Docker');
  assert.equal(parseProfile(profileText(local('instance:\n  cpus:\n  memory:\n  disk:\n'))).instance, undefined, 'as the template names it');
  assert.deepEqual(parseProfile(profileText(local('instance: { cpus: 1 }'))).instance, { cpus: 1, memoryMiB: 1024, diskMiB: 10240 });
  assert.deepEqual(parseProfile(profileText(local('instance: { cpus: 2, memory: 1536MiB, disk: 25GiB }'))).instance, { cpus: 2, memoryMiB: 1536, diskMiB: 25600 });
  fails(local('instance: { memory: 100MiB }'), /instance.memory must be a size of at least 256MiB/);
  fails(local('instance: { disk: 10GB }'), /instance.disk must be a size of at least 1GiB, in MiB or GiB/);
  fails(local('instance: { cpus: 0 }'), /instance.cpus must be a positive whole number/);
  fails(local('instance: { cpus: 65 }'), /instance.cpus must be at most 64/);
  fails(local('instance: { swap: 1GiB }'), /instance.swap is not a known key/);
  fails('instance: { cpus: 1 }', /instance needs local in test_env/);
});

// FR 0014 R1.1
test('a profile with the stage local and its commands', () => {
  const p = parseProfile(profileText('test_env: [local]\ncommands:\n  up: docker compose -p "$EGON_INSTANCE" up --build\n  uat: npx playwright test'));
  assert.deepEqual(p.testEnv, ['local']);
  assert.equal(p.commands.up, 'docker compose -p "$EGON_INSTANCE" up --build');
  assert.equal(p.commands.down, '', 'down is optional');
  assert.deepEqual(parseProfile(profileText('test_env: none')).testEnv, []);
});

// FR 0014 R1.2
test('the stage local needs up and uat', () => {
  fails('test_env: [local]\ncommands:\n  uat: npx playwright test', /commands\.up is needed with the test stage local/);
  fails('test_env: [local]\ncommands:\n  up: npm start', /commands\.uat is needed with the test stage local/);
});

// FR 0014 R1.3
test('env_url is gone: the URL comes from the stage', () => {
  fails('commands:\n  env_url: echo http://x', /commands\.env_url is gone: the URL of a test system now comes from its stage/);
  // The template before FR 0014 wrote it empty: such a profile, and its snapshot, still read.
  assert.equal(parseProfile(profileText('commands:\n  env_url: ""\n  up: ""\n  uat: ""\n  down: ""')).commands.up, '');
});

// FR 0014 R1.4
test('the stages come in the order local, remote', () => {
  fails('test_env: [remote, local]\ncommands:\n  up: npm start\n  uat: npm run uat', /test_env must name the stages in the order local, remote/);
  fails('test_env: [local, local]\ncommands:\n  up: npm start\n  uat: npm run uat', /'local' is named twice/);
  fails('test_env: [staging]', /'staging' is not a stage/);
  fails('test_env: local', /test_env must be none or a list of local and remote/);
});

test('up, down and uat need a stage that runs them', () => {
  fails('commands:\n  up: docker compose up', /commands\.up needs local in test_env/);
  fails('commands:\n  down: docker compose down', /commands\.down needs local in test_env/);
  fails('commands:\n  uat: npx playwright test', /commands\.uat needs local or remote in test_env/);
});

test('model names cannot be read as flags; efforts are a fixed list', () => {
  fails('sessions:\n  build: { model: --dangerously-skip-permissions }', /sessions\.build\.model is not a model name/);
  fails('sessions:\n  build: { effort: extreme }', /sessions\.build\.effort must be one of/);
  fails('sessions:\n  build_allowed: { effort: [huge] }', /'huge' is not one of/);
  const full = parseProfile(profileText('sessions:\n  build:\n    model: claude-opus-5-5[1m]'));
  assert.equal(full.sessions.build.model, 'claude-opus-5-5[1m]');
});

test('sessions.compact_window: 1M unless set, a token count of at least 100k, or auto', () => {
  assert.equal(parseProfile(profileText('')).sessions.compactWindow, 1_000_000);
  const window = (value: string) => parseProfile(profileText(`sessions:\n  compact_window: ${value}`)).sessions.compactWindow;
  assert.equal(window('400k'), 400_000);
  assert.equal(window('1M'), 1_000_000);
  assert.equal(window('1m'), 1_000_000);
  assert.equal(window('250000'), 250_000);
  assert.equal(window('auto'), 'auto');
  assert.equal(formatCompactWindow(400_000), '400k');
  assert.equal(formatCompactWindow(1_000_000), '1M');
  assert.equal(formatCompactWindow(150_500), '150500');
  for (const bad of ['50k', '99999', '0', '1.5M', '400 k', '"-1M"', '[1M]']) {
    fails(`sessions:\n  compact_window: ${bad}`, /sessions\.compact_window must be auto or a number of tokens of at least 100k/);
  }
});

test('limits are positive whole numbers', () => {
  fails('limits:\n  fix_rounds: 0', /limits\.fix_rounds must be a positive whole number/);
  fails('limits:\n  ci_minutes: 1.5', /limits\.ci_minutes must be a positive whole number/);
});

test('areas: kebab-case names, each once; none by default', () => {
  assert.deepEqual(parseProfile(profileText('')).areas, []);
  assert.deepEqual(parseProfile(profileText('areas: [web, api-gateway, shared]')).areas, ['web', 'api-gateway', 'shared']);
  fails('areas: [Web]', /areas 'Web' is not kebab-case/);
  fails('areas: [web, web]', /areas 'web' is named twice/);
  fails('areas: web', /areas must be a list of strings/);
});

test('base and features path must be usable', () => {
  fails('base: -x', /base is not a valid branch name/);
  fails('base: a..b', /base is not a valid branch name/);
  fails('paths:\n  features: /abs', /paths\.features starts with \//);
  fails('paths:\n  features: fr/', /paths\.features must not end with \//);
});

test('permission modes are the four of ADR-003', () => {
  assert.equal(parseProfile(profileText('permission_mode: dontAsk')).permissionMode, 'dontAsk');
  fails('permission_mode: plan', /permission_mode must be one of/);
});

// A newer release wrote keys this one does not know: it must still reach that release (2026-12-11).
test('parseProfileForPin: in full when it reads, else base and identity, with the problems apart', () => {
  const full = parseProfileForPin(profileText('base: trunk\nidentity: app'));
  assert.equal(full.unread, undefined);
  assert.equal(full.profile.base, 'trunk');
  const newer = parseProfileForPin(profileText('base: trunk\nidentity: app\nfuture_key: 1\ntest_env: [later]'));
  assert.equal(newer.profile.base, 'trunk');
  assert.equal(newer.profile.identity, 'app');
  assert.match(newer.unread ?? '', /future_key is not a known key/);
  assert.match(newer.unread ?? '', /'later' is not a stage/);
  const broken = parseProfileForPin('---\nbase: [\n---\n');
  assert.equal(broken.profile.base, 'main', 'not even YAML: the defaults');
  assert.ok(broken.unread);
});
