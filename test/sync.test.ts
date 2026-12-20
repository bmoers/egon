// egon sync (Boris, 2026-12-12): after a merge of a pull request egon opened from this checkout,
// one command, run by every skill first, brings the checkout to origin/<base>; nobody has to know
// that egon doctor --fix comes before git pull.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { sync } from '../core/commands/sync.ts';
import { EXIT, Refused, UsageError } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { proposeDesign } from '../core/steps/propose-design.ts';
import { tempDir, testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo, type TestRepo } from './helpers/repo.ts';
import { imageName, renderManifest } from '../core/design.ts';

/** A design system written in the checkout, proposed by egon design, and merged on GitHub. */
async function proposeAndMergeDesign(repo: TestRepo): Promise<void> {
  const put = (files: Record<string, string | Buffer>) => {
    for (const [path, bytes] of Object.entries(files)) {
      mkdirSync(join(repo.work, path, '..'), { recursive: true });
      writeFileSync(join(repo.work, path), bytes);
    }
  };
  const css = { 'tokens.css': ':root{--fg:#111}', 'components.css': '@import url("tokens.css");', 'preview.html': '<link rel="stylesheet" href="components.css">', 'README.md': 'new' };
  for (const [n, text] of Object.entries(css)) put({ [`docs/design/system/${n}`]: text });
  for (const v of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) put({ [`docs/design/system/preview/${imageName('preview.html', v, 'light')}`]: Buffer.from([0x89, 0x50, 0xff]) });
  const from = new Map(['preview.html', 'tokens.css', 'components.css'].map((n) => [`system/${n}`, Buffer.from(css[n as keyof typeof css])]));
  put({ 'docs/design/system/MANIFEST.json': renderManifest(from) });

  const fake = new FakeGitHub(repo.origin, repo.env);
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  await proposeDesign(ctx, r, parseProfile(profileText('')), new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined));
  // A person merges it on GitHub.
  await fake.git.run(['update-ref', 'refs/heads/main', 'refs/heads/docs/design-system'], { cwd: repo.origin });
}

test('egon sync: after the merge, the proposed files go back and the checkout fast-forwards; elsewhere it stays and says why', async (t) => {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText(''), 'docs/features/ready/.gitkeep': '', 'docs/features/draft/.gitkeep': '' });
  await repo.commit('docs: profile');
  await repo.push();
  await proposeAndMergeDesign(repo);

  const ctx2 = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await sync.run(ctx2, []), EXIT.ok);
  const out = ctx2.captured.stdout.join('\n');
  assert.match(out, /put back this checkout's committed version of 7 file\(s\) of the design/);
  assert.match(out, /this checkout is at origin\/main now: 1 commit\(s\) brought in/);
  assert.equal(await repo.git.out(['rev-parse', 'HEAD'], { cwd: repo.work }), await repo.git.out(['rev-parse', 'origin/main'], { cwd: repo.work }));
  assert.ok(existsSync(join(repo.work, 'docs/design/system/tokens.css')), 'the merged system is here, tracked');
  assert.equal(await repo.git.out(['status', '--porcelain'], { cwd: repo.work }), '');

  await repo.git.out(['switch', '--quiet', '-c', 'my-work'], { cwd: repo.work });
  const ctx3 = testCtx({ cwd: repo.work, env: repo.env });
  await sync.run(ctx3, []);
  assert.match(ctx3.captured.stdout.join('\n'), /this checkout stays where it is: the checkout is on my-work, not on main; egon sync never merges, rebases or overwrites your changes/);
});

// FR 0030: an installed release that the base does not pin stops egon sync, and with it the
// skills, before anything in the checkout changes; only egon update brings the pinned release.
const pinSettings = (ref: string) =>
  `${JSON.stringify({ enabledPlugins: { 'egon@egon': true }, extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'o/egon', ref } } } }, null, 2)}\n`;

/**
 * A checkout one commit behind origin/main, where that commit sets the pin to `pin` and the
 * profile to `profile`; and egon `installed` from Claude Code's plugin cache, or a working tree.
 */
async function pinWorld(t: TestContext, options: { pin: string; installed?: string; profile?: string }) {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText(''), '.claude/settings.json': pinSettings('v0.45.2') });
  await repo.commit('docs: profile and pin');
  await repo.push();
  repo.write({ '.claude/egon.md': options.profile ?? profileText(''), '.claude/settings.json': pinSettings(options.pin) });
  await repo.commit('chore: the pin and the profile on the base');
  await repo.push();
  await repo.git.out(['reset', '--quiet', '--hard', 'HEAD~1'], { cwd: repo.work });
  const before = await repo.git.out(['rev-parse', 'HEAD'], { cwd: repo.work });

  const configDir = tempDir(t);
  const env = { ...repo.env, CLAUDE_CONFIG_DIR: configDir };
  const ctx = testCtx({ cwd: repo.work, env });
  if (options.installed !== undefined) {
    const root = join(configDir, 'plugins', 'cache', 'egon', 'egon', options.installed);
    mkdirSync(join(root, '.claude-plugin'), { recursive: true });
    writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'egon', version: options.installed }));
    Object.assign(ctx, { config: { ...ctx.config, pluginRoot: root } });
  }
  const head = () => repo.git.out(['rev-parse', 'HEAD'], { cwd: repo.work });
  const status = () => repo.git.out(['status', '--porcelain', '--untracked-files=all'], { cwd: repo.work });
  return { repo, ctx, before, head, status };
}

const refusedForPin = (e: unknown): boolean => {
  assert.ok(e instanceof Refused, `refused, not ${String(e)}`);
  assert.equal(e.exitCode, EXIT.refused);
  assert.equal(e.message, 'main pins egon v0.45.3, and this clone runs egon v0.45.2: egon sync and the skills stop until it runs the pinned release');
  const steps = e.turn?.steps ?? [];
  assert.deepEqual(steps[0]?.copy, ['egon update']);
  assert.match(steps[1]?.say ?? '', /new Claude Code session/);
  return true;
};

test('egon sync, R1.1: another pin on the base refuses, names base, pin, release and the way on, and leaves the checkout', async (t) => {
  const w = await pinWorld(t, { pin: 'v0.45.3', installed: '0.45.2' });
  // A design egon proposed from here is merged too: under the same pin, sync would put back
  // this checkout's copies of it and fast-forward.
  await proposeAndMergeDesign(w.repo);
  const left = await w.status();
  assert.match(left, /docs\/design\//, 'the proposed files wait in the checkout');
  await assert.rejects(sync.run(w.ctx, []), refusedForPin);
  assert.equal(await w.head(), w.before, 'no fast-forward');
  assert.equal(await w.status(), left, 'nothing put back');
  assert.deepEqual(w.ctx.captured.stdout, []);
});

test('egon sync, R1.2: the pin of the running release: it follows the base as before', async (t) => {
  const w = await pinWorld(t, { pin: 'v0.45.3', installed: '0.45.3' });
  assert.equal(await sync.run(w.ctx, []), EXIT.ok);
  assert.match(w.ctx.captured.stdout.join('\n'), /this checkout is at origin\/main now: 1 commit\(s\) brought in/);
  assert.notEqual(await w.head(), w.before);
});

test('egon sync, R1.3: from a working tree it compares nothing', async (t) => {
  const w = await pinWorld(t, { pin: 'v0.45.3' });
  assert.equal(await sync.run(w.ctx, []), EXIT.ok);
  assert.match(w.ctx.captured.stdout.join('\n'), /1 commit\(s\) brought in/);
});

test('egon sync, R1.4: a pin that is no release tag is not compared', async (t) => {
  for (const pin of ['main', '0123456789abcdef0123456789abcdef01234567']) {
    const w = await pinWorld(t, { pin, installed: '0.45.2' });
    assert.equal(await sync.run(w.ctx, []), EXIT.ok, pin);
    assert.match(w.ctx.captured.stdout.join('\n'), /1 commit\(s\) brought in/);
  }
});

test('egon sync, R1.5 and R1.6: a profile this release cannot read: the other pin first, else the profile error', async (t) => {
  const newer = profileText('base: main\nsomething_newer: true');
  const other = await pinWorld(t, { pin: 'v0.45.3', installed: '0.45.2', profile: newer });
  await assert.rejects(sync.run(other.ctx, []), refusedForPin);
  assert.equal(await other.head(), other.before);

  const same = await pinWorld(t, { pin: 'v0.45.2', installed: '0.45.2', profile: newer });
  await assert.rejects(sync.run(same.ctx, []), (e: unknown) => e instanceof UsageError && /something_newer is not a known key/.test(e.message));
  assert.equal(await same.head(), same.before);
});
