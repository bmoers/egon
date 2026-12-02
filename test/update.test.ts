// egon update (Boris, 2026-12-02): raises the pin through a pull request, and installs the
// pinned version in this clone once the pin is on the base.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { installedVersion, newestTag, raisePin, readPin, update } from '../core/steps/update.ts';
import type { Runner } from '../core/wrap/proc.ts';
import { result, tempDir, testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo, type TestRepo } from './helpers/repo.ts';

const settings = (ref: string) =>
  `${JSON.stringify({ enabledPlugins: { 'egon@egon': true }, extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'o/egon', ref } } } }, null, 2)}\n`;

const installed = (configDir: string, top: string, version: string) => {
  mkdirSync(join(configDir, 'plugins'), { recursive: true });
  const plugins = { 'egon@egon': [{ scope: 'project', projectPath: top, installPath: `/cache/egon/${version}`, version }, { scope: 'project', projectPath: '/elsewhere', installPath: '/cache/egon/0.0.1', version: '0.0.1' }] };
  writeFileSync(join(configDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }));
};

test('the pin: read from the marketplace entry of egon, raised in exactly that place', () => {
  assert.deepEqual(readPin(settings('v0.1.5')), { repo: 'o/egon', ref: 'v0.1.5' });
  assert.equal(readPin('{"enabledPlugins": {}}'), undefined);
  assert.equal(raisePin(settings('v0.1.5'), 'v0.1.10'), settings('v0.1.10'));
  const twice = settings('v0.1.5').replace('"enabledPlugins": {', '"other": { "ref": "v0.1.5" },\n  "enabledPlugins": {');
  assert.throws(() => raisePin(twice, 'v0.1.10'), /"ref": "v0.1.5" is in \.claude\/settings\.json 2 times/);
});

test('the newest release: tags vX.Y.Z only, compared as numbers', () => {
  const ls = ['a\trefs/tags/v0.1.9', 'b\trefs/tags/v0.1.10', 'c\trefs/tags/v0.1.10^{}', 'd\trefs/tags/v2.0.0-rc.1', 'e\trefs/tags/latest'].join('\n');
  assert.equal(newestTag(ls), 'v0.1.10');
  assert.equal(newestTag(''), undefined);
});

test('the installed version: the project entry of this clone in installed_plugins.json', (t) => {
  const configDir = tempDir(t);
  const top = tempDir(t);
  assert.equal(installedVersion(configDir, top), undefined);
  installed(configDir, top, '0.1.5');
  assert.equal(installedVersion(configDir, top), '0.1.5');
  assert.equal(installedVersion(configDir, tempDir(t)), undefined);
});

/** A bare repository with the release tags, in place of github.com/o/egon. */
async function releases(repo: TestRepo, tags: readonly string[]): Promise<string> {
  const bare = join(repo.root, 'egon.git');
  const work = join(repo.root, 'egon-work');
  await repo.git.out(['init', '--bare', '--quiet', bare], { cwd: repo.root });
  await repo.git.out(['clone', '--quiet', bare, work], { cwd: repo.root });
  for (const tag of tags) {
    await repo.git.out(['commit', '--quiet', '--allow-empty', '-m', `chore: version ${tag}`], { cwd: work });
    await repo.git.out(['tag', '-a', tag, '-m', tag], { cwd: work });
  }
  await repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/main', '--tags'], { cwd: work });
  return bare;
}

async function world(t: TestContext) {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText(''), '.claude/settings.json': settings('v0.1.5') });
  await repo.commit('chore: egon');
  await repo.push();
  const tagsUrl = await releases(repo, ['v0.1.5', 'v0.1.7', 'v0.1.10']);
  const configDir = tempDir(t);
  const top = realpathSync(repo.work);
  installed(configDir, top, '0.1.5');
  const fake = new FakeGitHub(repo.origin, repo.env);
  const calls: string[][] = [];
  const claude: Runner = async (_command, args) => {
    calls.push([...args]);
    if (args[1] === 'marketplace') {
      // Claude Code writes the declaration with the added tag into the checkout's settings and
      // may re-sort the keys (live, egon.works, 2026-12-02: a checkout behind origin got the
      // new ref as a local change).
      const path = join(repo.work, '.claude', 'settings.json');
      const s = JSON.parse(readFileSync(path, 'utf8')) as { enabledPlugins: unknown; extraKnownMarketplaces: { egon: { source: { ref: string } } } };
      s.extraKnownMarketplaces.egon.source.ref = String(args[3]).split('@')[1] ?? '';
      writeFileSync(path, `${JSON.stringify({ extraKnownMarketplaces: s.extraKnownMarketplaces, enabledPlugins: s.enabledPlugins }, null, 2)}\n`);
    }
    if (args[1] === 'update') installed(configDir, top, '0.1.10');
    return result('done\n');
  };
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, CLAUDE_CONFIG_DIR: configDir }, gh: fake.runner, claude });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const profile = parseProfile(profileText(''));
  const run = () => update(ctx, r, profile, gh, { tagsUrl: () => tagsUrl, configDir });
  return { repo, fake, calls, r, run, configDir, top };
}

test('egon update: a PR that raises the pin; again it names that PR; after the merge it installs the pin here', async (t) => {
  const w = await world(t);

  const first = (await w.run()).join('\n');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  assert.equal(w.fake.prs.length, 1);
  assert.equal(pr.title, 'chore: pin egon v0.1.10');
  assert.equal(pr.head, 'chore/pin-egon-v0.1.10');
  assert.match(pr.body, /from v0\.1\.5 to v0\.1\.10/);
  assert.match(pr.body, /https:\/\/github\.com\/o\/egon\/compare\/v0\.1\.5\.\.\.v0\.1\.10/);
  const pinned = await w.fake.git.out(['show', 'refs/heads/chore/pin-egon-v0.1.10:.claude/settings.json'], { cwd: w.repo.origin });
  assert.equal(`${pinned}\n`, settings('v0.1.10'), 'only the ref changed');
  assert.match(first, /opened https:\/\/github\.test\/o\/r\/pull\/1: egon v0\.1\.5 -> v0\.1\.10/);
  assert.match(first, /after its merge, run egon update in each clone/);
  assert.deepEqual(w.calls, [], 'nothing to install: the pin is installed');
  assert.equal(existsSync(join(w.r.worktreesDir, 'chore-pin-egon-v0.1.10')), false, 'no worktree left behind');

  assert.match((await w.run()).join('\n'), /the PR for egon v0\.1\.10 is open: https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.equal(w.fake.prs.length, 1);

  const head = (await w.fake.refSha('refs/heads/chore/pin-egon-v0.1.10')) ?? '';
  await w.fake.runner('gh', ['pr', 'merge', '1', '--repo', 'o/r', '--squash', '--match-head-commit', head, '--subject', 'chore: pin egon v0.1.10 (#1)', '--body-file', '-'], { input: 'merged by hand' });
  const before = readFileSync(join(w.repo.work, '.claude', 'settings.json'), 'utf8');
  const third = (await w.run()).join('\n');
  assert.deepEqual(w.calls, [
    ['plugin', 'marketplace', 'add', 'o/egon@v0.1.10', '--scope', 'project'],
    ['plugin', 'update', 'egon@egon', '--scope', 'project'],
  ]);
  assert.match(third, /installed egon v0\.1\.10 for this clone \(was 0\.1\.5\)/);
  assert.equal(readFileSync(join(w.repo.work, '.claude', 'settings.json'), 'utf8'), before, 'the checkout keeps its committed file; git pull brings the pin');
  assert.match(third, /this checkout is behind origin\/main; git pull brings the new pin into it/);
  assert.doesNotMatch(third, /note: claude changed/);
  assert.equal(installedVersion(w.configDir, w.top), '0.1.10');
  assert.match((await w.run()).join('\n'), /egon v0\.1\.10 is installed and the newest release/);
});
