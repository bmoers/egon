import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UsageError } from '../core/errors.ts';
import { DEFAULT_SESSIONS, formatCompactWindow, parseProfile } from '../core/profile.ts';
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
  assert.equal(p.testEnv, 'none');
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

test('Phase 1 refuses what is not built yet', () => {
  fails('test_env: local', /test_env local is not built yet/);
  fails('paths:\n  builds: docs/builds', /paths\.builds must be off/);
  fails('commands:\n  up: docker compose up', /commands\.up needs test_env local or remote/);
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
