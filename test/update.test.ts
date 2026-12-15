// egon update (Boris, 2026-12-02): raises the pin through a pull request, and installs the
// pinned version in this clone once the pin is on the base.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { errorText, Failure } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { loadBaseProfile, locateRepo } from '../core/repo.ts';
import { installedVersion, installPinned, newestTag, raisePin, readPin, runningRelease, update, type UpdateOptions } from '../core/steps/update.ts';
import { yourTurn } from '../core/text.ts';
import type { Runner } from '../core/wrap/proc.ts';
import { result, tempDir, testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo, type TestRepo } from './helpers/repo.ts';

const settings = (ref: string) =>
  `${JSON.stringify({ enabledPlugins: { 'egon@egon': true }, extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'o/egon', ref } } } }, null, 2)}\n`;

const installed = (configDir: string, top: string, version: string, others: readonly string[] = []) => {
  mkdirSync(join(configDir, 'plugins'), { recursive: true });
  const other = (path: string) => ({ scope: 'project', projectPath: path, installPath: '/cache/egon/0.0.1', version: '0.0.1' });
  const plugins = { 'egon@egon': [{ scope: 'project', projectPath: top, installPath: `/cache/egon/${version}`, version }, other('/elsewhere'), ...others.map(other)] };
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

/** One more release tag in the bare repository `releases` made. */
async function addRelease(repo: TestRepo, tag: string): Promise<void> {
  const work = join(repo.root, 'egon-work');
  await repo.git.out(['commit', '--quiet', '--allow-empty', '-m', `chore: version ${tag}`], { cwd: work });
  await repo.git.out(['tag', '-a', tag, '-m', tag], { cwd: work });
  await repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/main', '--tags'], { cwd: work });
}

async function world(t: TestContext) {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText(''), '.claude/settings.json': settings('v0.1.5') });
  await repo.commit('chore: egon');
  await repo.push();
  const tagsUrl = await releases(repo, ['v0.1.5', 'v0.1.7', 'v0.1.10']);
  const configDir = tempDir(t);
  const top = realpathSync(repo.work);
  // Another clone on this machine that exists; /elsewhere does not.
  const others: string[] = [];
  installed(configDir, top, '0.1.5', others);
  const fake = new FakeGitHub(repo.origin, repo.env);
  const calls: string[][] = [];
  // plugin update installs what marketplace add pointed at.
  let added = '0.1.10';
  const claude: Runner = async (_command, args) => {
    calls.push([...args]);
    if (args[1] === 'marketplace') {
      added = (String(args[3]).split('@')[1] ?? '').replace(/^v/, '');
      // Claude Code writes the declaration with the added tag into the checkout's settings and
      // may re-sort the keys (live, egon.works, 2026-12-02: a checkout behind origin got the
      // new ref as a local change).
      const path = join(repo.work, '.claude', 'settings.json');
      const s = JSON.parse(readFileSync(path, 'utf8')) as { enabledPlugins: unknown; extraKnownMarketplaces: { egon: { source: { ref: string } } } };
      s.extraKnownMarketplaces.egon.source.ref = String(args[3]).split('@')[1] ?? '';
      writeFileSync(path, `${JSON.stringify({ extraKnownMarketplaces: s.extraKnownMarketplaces, enabledPlugins: s.enabledPlugins }, null, 2)}\n`);
    }
    if (args[1] === 'update') installed(configDir, top, added, others);
    return result('done\n');
  };
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, CLAUDE_CONFIG_DIR: configDir }, gh: fake.runner, claude });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const profile = parseProfile(profileText(''));
  const run = (options: Pick<UpdateOptions, 'appMissing' | 'hostBehind'> = {}) => update(ctx, r, profile, gh, { tagsUrl: () => tagsUrl, configDir, ...options });
  return { repo, fake, calls, r, run, configDir, top, others, ctx, release: (tag: string) => addRelease(repo, tag) };
}

test('egon update renews an older shortcut with the one of the release installed here, never a newer one', async (t) => {
  const w = await world(t);
  const template = readFileSync(join(import.meta.dirname, '..', 'templates', 'egon-shim'), 'utf8');
  // The release installed here, as a folder with its template.
  const cache = tempDir(t);
  mkdirSync(join(cache, 'templates'));
  writeFileSync(join(cache, 'templates', 'egon-shim'), template);
  writeFileSync(join(w.configDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'egon@egon': [{ scope: 'project', projectPath: w.top, installPath: cache, version: '0.1.5' }] } }));
  // The person's shortcut, from before the numbers: no sudo for egon host.
  const bin = tempDir(t);
  const shortcut = join(bin, 'egon');
  const older = template.replace(/^# egon-shim \d+\n/m, '').replace(/\nif \[ "\$1" = host \][\s\S]*?\nfi\n/, '\n');
  writeFileSync(shortcut, older, { mode: 0o755 });
  Object.assign(w.ctx.config.env, { PATH: `${bin}:${w.ctx.config.env['PATH'] ?? ''}` });

  const lines = await w.run();
  assert.ok(lines.includes(`Renewed the shortcut ${shortcut} (egon-shim 1 → 4).`), lines.join('\n'));
  assert.equal(readFileSync(shortcut, 'utf8'), template);
  assert.equal(lstatSync(shortcut).mode & 0o777, 0o755);

  // A newer shortcut, as another project on this machine installed it, stays.
  const newer = template.replace(/^# egon-shim \d+$/m, '# egon-shim 9');
  writeFileSync(shortcut, newer);
  assert.ok(!(await w.run()).some((l) => l.startsWith('Renewed')));
  assert.equal(readFileSync(shortcut, 'utf8'), newer);
});

test('egon update names egon host install --yes where this Mac runs the repository autonomously below the level of the release installed here (ADR-010 §2.11)', async (t) => {
  const w = await world(t);
  const cache = tempDir(t);
  writeFileSync(join(w.configDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'egon@egon': [{ scope: 'project', projectPath: w.top, installPath: cache, version: '0.1.5' }] } }));
  const asked: string[] = [];
  const lines = await w.run({
    hostBehind: async (root) => {
      asked.push(root);
      return { project: 'o-r', level: 1, need: 2 };
    },
  });
  assert.deepEqual(asked, [cache], 'against the release installed here');
  // In the block "Your turn", after merging the pin PR; the block wraps its lines.
  const text = lines.join('\n').replace(/\s+/g, ' ');
  assert.match(text, /2 This Mac runs o-r autonomously, set up at level 1; egon v0\.1\.5 needs level 2\. Bring it up to date; it keeps everything else, and sudo may ask for your password: egon host install --yes/);
  assert.doesNotMatch((await w.run({ hostBehind: async () => undefined })).join('\n'), /egon host install/, 'not behind: nothing to say');
});

test('egon update: where the clone stands, what it did, and the one step left (FR 0013)', async (t) => {
  const w = await world(t);
  const url = 'https://github.test/o/r/pull/1';
  const merge = yourTurn({ steps: [{ say: `On GitHub, merge the pin PR ${url}. Then install v0.1.10 here:`, copy: ['egon update'] }] });

  // T1: the pin is installed, a newer release exists: the PR, and what to do with it.
  const first = await w.run();
  assert.deepEqual(first, [
    'installed:       v0.1.5',
    'pinned on main:  v0.1.5',
    'newest release:  v0.1.10',
    `Opened ${url} (pin v0.1.5 → v0.1.10).`,
    ...merge,
  ]);
  const pr = w.fake.prs[0];
  assert.ok(pr);
  assert.equal(pr.title, 'chore: pin egon v0.1.10');
  assert.equal(pr.head, 'chore/pin-egon-v0.1.10');
  assert.match(pr.body, /from v0\.1\.5 to v0\.1\.10/);
  assert.match(pr.body, /https:\/\/github\.com\/o\/egon\/compare\/v0\.1\.5\.\.\.v0\.1\.10/);
  const pinned = await w.fake.git.out(['show', 'refs/heads/chore/pin-egon-v0.1.10:.claude/settings.json'], { cwd: w.repo.origin });
  assert.equal(`${pinned}\n`, settings('v0.1.10'), 'only the ref changed');
  assert.deepEqual(w.calls, [], 'nothing to install: the pin is installed');
  assert.equal(existsSync(join(w.r.worktreesDir, 'chore-pin-egon-v0.1.10')), false, 'no worktree left behind');

  // T2: again: the open PR, the same next step.
  assert.deepEqual((await w.run()).slice(3), [`The PR for v0.1.10 is open: ${url}`, ...merge]);
  assert.equal(w.fake.prs.length, 1);

  // T3: after the merge: installed here, the checkout follows the base, and the other clone.
  const head = (await w.fake.refSha('refs/heads/chore/pin-egon-v0.1.10')) ?? '';
  await w.fake.runner('gh', ['pr', 'merge', '1', '--repo', 'o/r', '--squash', '--match-head-commit', head, '--subject', 'chore: pin egon v0.1.10 (#1)', '--body-file', '-'], { input: 'merged by hand' });
  const other = realpathSync(tempDir(t));
  w.others.push(other);
  const third = await w.run();
  assert.deepEqual(w.calls, [
    ['plugin', 'marketplace', 'add', 'o/egon@v0.1.10', '--scope', 'project'],
    ['plugin', 'update', 'egon@egon', '--scope', 'project'],
  ]);
  assert.deepEqual(third, [
    'installed:       v0.1.5',
    'pinned on main:  v0.1.10',
    'newest release:  v0.1.10',
    'Installed egon v0.1.10 in this clone.',
    ...yourTurn({ where: 'In your own terminal:', steps: [{ say: `${other} runs v0.0.1. There, egon update installs what that repository pins:`, copy: [`cd ${other}`, 'egon update'] }] }),
  ]);
  // No git pull for the person, and none the core could do in /var/egon (live, 2026-12-04):
  // the checkout follows main where that is safe, as run does after a merge.
  assert.equal(readFileSync(join(w.repo.work, '.claude', 'settings.json'), 'utf8'), settings('v0.1.10'));
  assert.equal(await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.repo.work }), await w.repo.git.out(['rev-parse', 'origin/main'], { cwd: w.repo.work }));
  assert.equal(installedVersion(w.configDir, w.top), '0.1.10');

  // T4: up to date: no next step.
  const fourth = await w.run();
  assert.equal(fourth.at(-1), 'egon v0.1.10 is installed and the newest release.');
  assert.ok(!fourth.some((l) => l.startsWith('── Your turn')), fourth.join('\n'));
});

test("egon update in a clone without the app's settings: it installs the pin and proposes nothing (second Mac)", async (t) => {
  const w = await world(t);
  // A fresh clone: v0.1.5 pinned, nothing installed yet; v0.1.10 is out.
  installed(w.configDir, w.top, '0.1.4', w.others);
  const out = await w.run({ appMissing: true });
  assert.deepEqual(w.calls.map((c) => c.slice(0, 3).join(' ')), ['plugin marketplace add', 'plugin update egon@egon'], 'the pin is installed');
  assert.deepEqual(w.fake.prs, [], "no pin PR: that is the app's");
  assert.ok(out.includes('v0.1.10 is available. The pin PR is opened as the GitHub App, and this clone has no settings for it yet.'), out.join('\n'));
  assert.ok(
    out.join('\n').endsWith(
      yourTurn({ where: 'In your own terminal:', steps: [{ say: 'Note the app in .claude/egon.local.md (app_id and app_key; /egon:setup does it), then propose v0.1.10:', copy: ['egon update'] }] }).join('\n'),
    ),
    out.join('\n'),
  );
});

test('egon update: a checkout that cannot follow the base says why, and what brings the pin', async (t) => {
  const w = await world(t);
  await w.run();
  const head = (await w.fake.refSha('refs/heads/chore/pin-egon-v0.1.10')) ?? '';
  await w.fake.runner('gh', ['pr', 'merge', '1', '--repo', 'o/r', '--squash', '--match-head-commit', head, '--subject', 'chore: pin egon v0.1.10 (#1)', '--body-file', '-'], { input: 'merged by hand' });
  writeFileSync(join(w.repo.work, 'README.md'), 'changed here\n');
  const lines = await w.run();
  const pull = yourTurn({ where: 'In your own terminal:', steps: [{ say: 'Bring the new pin into this checkout; it stayed where it was (the checkout has uncommitted changes):', copy: ['git pull'] }] });
  assert.ok(lines.join('\n').endsWith(pull.join('\n')), lines.join('\n'));
});

test('egon update: a newer release closes the pin PR it supersedes, with a word, and deletes its branch', async (t) => {
  const w = await world(t);
  await w.run();
  assert.equal(w.fake.prs[0]?.head, 'chore/pin-egon-v0.1.10');
  await w.release('v0.1.12');
  const lines = await w.run();
  const url = 'https://github.test/o/r/pull/2';
  assert.equal(w.fake.prs[1]?.head, 'chore/pin-egon-v0.1.12');
  assert.ok(lines.includes(`Opened ${url} (pin v0.1.5 → v0.1.12).`), lines.join('\n'));
  assert.ok(lines.includes('Closed https://github.test/o/r/pull/1 (pin v0.1.10): superseded.'), lines.join('\n'));
  assert.equal(w.fake.prs[0]?.state, 'CLOSED');
  assert.deepEqual(w.fake.prs[0]?.comments, [`Superseded by ${url}, which pins v0.1.12.`]);
  assert.equal(await w.fake.refSha('refs/heads/chore/pin-egon-v0.1.10'), undefined);
  assert.equal(w.fake.prs[1]?.state, 'OPEN', 'the new one stays open');
});

test('egon update: a pin PR left open after the pin was raised another way is closed as stale', async (t) => {
  const w = await world(t);
  await w.run();
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
  // The pin raised by another commit, the PR of egon left open.
  w.repo.write({ '.claude/settings.json': settings('v0.1.10') });
  await w.repo.commit('chore: pin egon v0.1.10 by hand');
  await w.repo.push();
  const lines = await w.run();
  assert.ok(lines.includes('Closed https://github.test/o/r/pull/1 (pin v0.1.10): superseded.'), lines.join('\n'));
  assert.deepEqual(w.fake.prs[0]?.comments, ['Superseded: main pins v0.1.10 already.']);
  assert.equal(w.fake.prs[0]?.state, 'CLOSED');
});

test('T8 (FR 0013): an installed release runs from the plugin cache, with the version of its plugin.json', (t) => {
  const configDir = tempDir(t);
  const root = join(configDir, 'plugins', 'cache', 'egon', 'egon', '0.6.0');
  mkdirSync(join(root, '.claude-plugin'), { recursive: true });
  writeFileSync(join(root, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'egon', version: '0.6.0' }));
  assert.equal(runningRelease(root, configDir), '0.6.0');
  assert.equal(runningRelease(tempDir(t), configDir), undefined, 'a working tree is no installed release');
});

test('installPinned, the daemon following the pin: exactly the release the base pins, never a newer one, never a PR', async (t) => {
  const w = await world(t);
  const profile = parseProfile(profileText(''));
  // Without a person, only from the source this daemon came from.
  await assert.rejects(
    installPinned(w.ctx, w.r, profile, { configDir: w.configDir }),
    (e: unknown) =>
      e instanceof Failure &&
      e.message === 'the pin names o/egon, and this daemon came from no source it can read: a new source must be installed by a person' &&
      errorText(e).endsWith('; Install it: egon host do update'),
  );
  const registry = (repo: string) => writeFileSync(join(w.configDir, 'plugins', 'known_marketplaces.json'), JSON.stringify({ egon: { source: { source: 'github', repo, ref: 'v0.1.5' } } }));
  registry('someone/else');
  await assert.rejects(installPinned(w.ctx, w.r, profile, { configDir: w.configDir }), /the pin names o\/egon, and this daemon came from someone\/else/);
  registry('o/egon');
  assert.deepEqual(await installPinned(w.ctx, w.r, profile, { configDir: w.configDir }), [], 'the pin runs');
  assert.equal(w.calls.length, 0);

  // A person merged a pin PR to v0.1.7; v0.1.10 is out too. The run has fetched.
  w.repo.write({ '.claude/settings.json': settings('v0.1.7') });
  await w.repo.commit('chore: pin egon v0.1.7');
  await w.repo.push();
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  const lines = await installPinned(w.ctx, w.r, profile, { configDir: w.configDir });
  assert.equal(lines[0], 'Installed egon v0.1.7 in this clone.');
  assert.deepEqual(w.calls.map((c) => c.slice(0, 4).join(' ')), ['plugin marketplace add o/egon@v0.1.7', 'plugin update egon@egon --scope']);
  assert.equal(installedVersion(w.configDir, w.top), '0.1.7');
  assert.deepEqual(w.fake.prs, [], 'a pin PR stays a person\'s');

  // A pin that names something no repository is, never reaches claude.
  w.repo.write({ '.claude/settings.json': settings('v0.1.10').replace('"o/egon"', '"--evil"') });
  await w.repo.commit('chore: odd pin');
  await w.repo.push();
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  const before = w.calls.length;
  await assert.rejects(installPinned(w.ctx, w.r, profile, { configDir: w.configDir }), /the pin names '--evil', which is not a GitHub repository as owner\/name/);
  assert.equal(w.calls.length, before);
});

// 2026-12-11: egon update of an older release refused a profile with keys of a newer one.
test('loadBaseProfile for the pin: an older release reads base and identity of a newer profile, and says what it could not', async (t) => {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText('identity: app\ndeploy_somewhere: [x]') });
  await repo.commit('chore: a key of a newer release');
  await repo.push();
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  await assert.rejects(loadBaseProfile(ctx, r), /deploy_somewhere is not a known key/);
  const forPin = await loadBaseProfile(ctx, r, { forPin: true });
  assert.equal(forPin.profile.identity, 'app');
  assert.equal(forPin.ref, 'origin/main');
  assert.match(forPin.unread ?? '', /deploy_somewhere is not a known key/);
});
