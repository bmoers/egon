// Design in the repository (FR 0017, ADR-007 §2.1 to §2.3): the profile, the checks of a screens
// folder, egon ready with the screens, egon design, the queue and the skill.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { imageName, parseScreensReadme, renderManifest, screensProblems, systemProblems } from '../core/design.ts';
import { readMovedDrafts, settleMovedDrafts } from '../core/drafts.ts';
import { GitHub } from '../core/github/client.ts';
import { DEFAULT_DESIGN, parseProfile, type DesignSettings } from '../core/profile.ts';
import { queueView } from '../core/queue.ts';
import { locateRepo } from '../core/repo.ts';
import { proposeDesign } from '../core/steps/propose-design.ts';
import { ready } from '../core/steps/ready.ts';
import { buildFrSet, withDesign } from '../core/store.ts';
import { UsageError } from '../core/errors.ts';
import { testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText, REQUIREMENTS_BODY } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

const ONE: DesignSettings = { viewports: [{ width: 390, height: 844 }], themes: ['light', 'dark'] };
const CSS = { 'tokens.css': ':root{--fg:#111}', 'components.css': '@import url("tokens.css");' };

/** A screens folder as egon render leaves it: HTML, README, one image per viewport and theme, the manifest. */
function screens(html: Record<string, string>, table: string, design: DesignSettings = ONE, id = '0042'): Map<string, Buffer> {
  const folder = new Map<string, Buffer>();
  for (const [name, text] of Object.entries(html)) {
    folder.set(name, Buffer.from(text));
    for (const v of design.viewports) for (const t of design.themes) folder.set(imageName(name, v, t), Buffer.from('png'));
  }
  folder.set('README.md', Buffer.from(table));
  const from = new Map<string, Buffer>(Object.entries(html).map(([n, t]) => [`screens/${id}/${n}`, Buffer.from(t)]));
  for (const [n, t] of Object.entries(CSS)) from.set(`system/${n}`, Buffer.from(t));
  folder.set('MANIFEST.json', Buffer.from(renderManifest(from)));
  return folder;
}
const system = () => new Map(Object.entries(CSS).map(([n, t]) => [n, Buffer.from(t)]));

/** A whole system as egon render leaves it, by its path below system/. */
function fullSystem(design: DesignSettings = DEFAULT_DESIGN): Map<string, Buffer> {
  const files = system();
  files.set('README.md', Buffer.from('from a style guide'));
  files.set('preview.html', Buffer.from('<link rel="stylesheet" href="components.css">'));
  for (const v of design.viewports) for (const t of design.themes) files.set(`preview/${imageName('preview.html', v, t)}`, Buffer.from('png'));
  const from = new Map<string, Buffer>([...['preview.html', ...Object.keys(CSS)]].map((n) => [`system/${n}`, files.get(n) ?? Buffer.alloc(0)]));
  files.set('MANIFEST.json', Buffer.from(renderManifest(from)));
  return files;
}
const TABLE = '| File | Scenario |\n| --- | --- |\n| list-empty.html | R1.2 |\n';
/** A project with the stage local, which an FR with design needs (ADR-007 §2.4). */
const LOCAL = 'test_env: [local]\ncommands:\n  up: "true"\n  uat: "true"';

// R1.1
test('the profile: the design in docs/design, two viewports, light; viewports and themes checked', () => {
  const p = parseProfile(profileText(LOCAL));
  assert.equal(p.paths.design, 'docs/design');
  assert.deepEqual(p.design, DEFAULT_DESIGN);
  assert.deepEqual(parseProfile(profileText('design:\n  viewports: ["800x600"]\n  themes: [light, dark]')).design, { viewports: [{ width: 800, height: 600 }], themes: ['light', 'dark'] });
  assert.equal(parseProfile(profileText('paths:\n  design: off')).paths.design, 'off');
  assert.throws(() => parseProfile(profileText('design:\n  viewports: ["wide"]\n  themes: [sepia]')), (e: unknown) => e instanceof UsageError && /'wide' is not a viewport/.test(e.message) && /'sepia' is not a theme/.test(e.message));
  assert.throws(() => parseProfile(profileText('paths:\n  design: docs/features/design')), (e: unknown) => e instanceof UsageError && /paths\.design must be separate from paths\.features/.test(e.message));
});

// R6.1, R6.2, R6.3
test('a screens folder: the table, its scenarios, every image, and the manifest against the files', () => {
  const scenarios = new Set(['R1.1', 'R1.2']);
  assert.deepEqual(screensProblems('s', '0042', screens({ 'list-empty.html': '<p/>' }, TABLE), system(), scenarios, ONE), []);
  const noDark = screens({ 'list-empty.html': '<p/>' }, TABLE);
  noDark.delete('list-empty.390x844.dark.png');
  assert.deepEqual(screensProblems('s', '0042', noDark, system(), scenarios, ONE), ['s/list-empty.html has no image for 390x844 dark: egon render']);
  const wrong = screens({ 'list-empty.html': '<p/>' }, TABLE.replace('R1.2', 'R3.2'));
  assert.deepEqual(screensProblems('s', '0042', wrong, system(), scenarios, ONE), ['s/README.md maps list-empty.html to R3.2, which the FR does not have']);
  const stale = screens({ 'list-empty.html': '<p/>' }, TABLE);
  stale.set('list-empty.html', Buffer.from('<p>changed</p>'));
  assert.deepEqual(screensProblems('s', '0042', stale, system(), scenarios, ONE), ['s: changed since its images were rendered: screens/0042/list-empty.html; egon render renders them again']);
  const newTokens = system();
  newTokens.set('tokens.css', Buffer.from(':root{--fg:#000}'));
  assert.match(screensProblems('s', '0042', screens({ 'list-empty.html': '<p/>' }, TABLE), newTokens, scenarios, ONE).join(), /changed since its images were rendered: system\/tokens\.css/);
  assert.deepEqual(screensProblems('s', '0042', undefined, system(), scenarios, ONE), ['s/ is missing: /egon:design <id> makes it']);
  const extra = screens({ 'list-empty.html': '<p/>', 'error.html': '<p/>' }, TABLE);
  assert.deepEqual(screensProblems('s', '0042', extra, system(), scenarios, ONE), ['s/error.html belongs to no scenario: it needs a row in README.md']);
  assert.deepEqual(parseScreensReadme('no table').problems, ['has no table | File | Scenario |']);
  assert.deepEqual(systemProblems('sys', new Map(), ONE), ['sys/ is missing: /egon:design makes it']);
});

// R6 (the queue), FR 0018 R1 and R1.1: checked with its screens, taken with the stage local only
test('an FR with design in ready/ is checked with its screens, and taken once the profile has the stage local', () => {
  const path = 'docs/features/ready/0002-a-small-feature.md';
  const fr = Buffer.from(frText({ id: '0002', frontmatter: 'design: true', body: REQUIREMENTS_BODY }));
  const files = new Map<string, Buffer>();
  for (const [n, b] of screens({ 'list-empty.html': '<p/>' }, TABLE, DEFAULT_DESIGN, '0002')) files.set(`docs/design/screens/0002/${n}`, b);
  for (const [n, b] of system()) files.set(`docs/design/system/${n}`, b);
  const profile = parseProfile(profileText(LOCAL));
  const set = buildFrSet(new Map([[path, fr]]), profile);
  assert.deepEqual(withDesign(set, profile, files, 'origin/main', ['ready']).problems.get(path), undefined);
  assert.deepEqual(queueView(withDesign(set, profile, files, 'origin/main', ['ready']), new Set()).eligible, ['0002']);
  files.delete('docs/design/screens/0002/list-empty.390x844.light.png');
  assert.match((withDesign(set, profile, files, 'origin/main', ['ready']).problems.get(path) ?? []).join(), /list-empty\.html has no image for 390x844 light/);
  files.set('docs/design/screens/0002/list-empty.390x844.light.png', Buffer.from('png'));

  // The stage remote alone: the review runs before the push, and only local gives it images.
  const remote = parseProfile(profileText('test_env: [remote]\ndeploy_url: ["https://test.example.com"]\ncommands:\n  uat: "true"'));
  const view = queueView(withDesign(buildFrSet(new Map([[path, fr]]), remote), remote, files, 'origin/main', ['ready']), new Set());
  assert.deepEqual(view.eligible, []);
  assert.match(view.refused[0]?.problems.join() ?? '', /design: true needs the stage local in test_env/);
});

// R3.1
test('the skill /egon:design: invoked by a person only, the core through the plugin root, both ways named', () => {
  const text = readFileSync(new URL('../skills/design/SKILL.md', import.meta.url), 'utf8');
  assert.match(text, /^disable-model-invocation: true$/m);
  assert.match(text, /^allowed-tools: .*\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/egon render \*/m);
  assert.match(text, /\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/egon design/);
  assert.match(readFileSync(new URL('../skills/new/SKILL.md', import.meta.url), 'utf8'), /\/egon:design <id>/);
});

async function world(t: TestContext) {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText(LOCAL), 'docs/features/ready/.gitkeep': '', 'docs/features/draft/.gitkeep': '' });
  await repo.commit('docs: profile');
  await repo.push();
  const put = (files: Record<string, string | Buffer>) => {
    for (const [path, bytes] of Object.entries(files)) {
      mkdirSync(join(repo.work, path, '..'), { recursive: true });
      writeFileSync(join(repo.work, path), bytes);
    }
  };
  const fake = new FakeGitHub(repo.origin, repo.env);
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  return { repo, fake, ctx, r, gh, profile: parseProfile(profileText(LOCAL)), put };
}

// R5.1
test('egon ready takes the screens and the changes to the system into the FR\'s pull request; they go back once merged', async (t) => {
  const w = await world(t);
  w.put({ 'docs/features/draft/0003-a-small-feature.md': frText({ id: '0003', frontmatter: 'design: true', body: REQUIREMENTS_BODY }) });
  for (const [n, b] of fullSystem()) w.put({ [`docs/design/system/${n}`]: b });
  for (const [n, b] of screens({ 'list-empty.html': '<p/>' }, TABLE, DEFAULT_DESIGN, '0003')) w.put({ [`docs/design/screens/0003/${n}`]: b });
  // Where a person looked at the images, macOS leaves its own file (review, 2026-12-12).
  w.put({ 'docs/design/screens/0003/.DS_Store': 'finder' });
  const lines = (await ready(w.ctx, w.r, w.profile, w.gh, '0003')).join('\n');
  assert.match(lines, /opened .*: FR 0003 to ready/);
  const pr = w.fake.prs[0];
  assert.match(pr?.body ?? '', /With its screens and the changes to the design system \(ADR-007 §2\.2\): 12 file\(s\) below `docs\/design\/`/);
  assert.match(pr?.body ?? '', /Once it is on the base, `egon run` takes the FR/);
  const files = (await w.fake.git.out(['ls-tree', '-r', '--name-only', 'refs/heads/docs/fr-0003-ready', '--', 'docs/design'], { cwd: w.repo.origin })).split('\n').filter(Boolean);
  assert.equal(files.length, 12);
  assert.ok(files.includes('docs/design/screens/0003/list-empty.1280x800.light.png') && files.includes('docs/design/system/tokens.css'));
  assert.equal(readMovedDrafts(w.r).filter((d) => d.kind === 'design').length, 12);
  await w.fake.git.run(['update-ref', 'refs/heads/main', 'refs/heads/docs/fr-0003-ready'], { cwd: w.repo.origin });
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  assert.match((await settleMovedDrafts(w.ctx, w.r, w.profile)).join('\n'), /put back this checkout's committed version of 12 file\(s\) of the design \(12 new ones removed\)/);
  assert.equal(existsSync(join(w.repo.work, 'docs/design/screens/0003/list-empty.html')), false, 'git pull brings them now');
  assert.equal(existsSync(join(w.repo.work, 'docs/design/system/tokens.css')), false);
});

test('egon ready again on the open pull request of a draft put aside says whether the screens as they are now are in it (FR 0056)', async (t) => {
  for (const onBase of [true, false]) {
    const w = await world(t);
    for (const [n, b] of fullSystem()) w.put({ [`docs/design/system/${n}`]: b });
    for (const [n, b] of screens({ 'list-empty.html': '<p/>' }, TABLE, DEFAULT_DESIGN, '0003')) w.put({ [`docs/design/screens/0003/${n}`]: b });
    if (onBase) {
      // The pull request then carries no file of the design.
      await w.repo.commit('docs(design): the screens of 0003');
      await w.repo.push();
    }
    w.put({ 'docs/features/draft/0003-a-small-feature.md': frText({ id: '0003', frontmatter: 'design: true', body: REQUIREMENTS_BODY }) });
    await ready(w.ctx, w.r, w.profile, w.gh, '0003');
    assert.equal(existsSync(join(w.repo.work, 'docs/features/draft/0003-a-small-feature.md')), false);
    const again = async () => (await ready(w.ctx, w.r, w.profile, w.gh, '0003')).join('\n');
    assert.match(await again(), /the PR for FR 0003 is open: .*; merge it, and egon run takes the FR/, `unchanged, on the base: ${onBase}`);
    w.put({ 'docs/design/screens/0003/list-empty.html': '<p>changed</p>' });
    assert.match(await again(), /is open: .*; this checkout's screens and design as they are now are not in it: close it, and egon ready 0003 opens a new one with them/, `changed, on the base: ${onBase}`);
    w.put({ 'docs/design/screens/0003/list-empty.html': '<p/>' });
    rmSync(join(w.repo.work, 'docs/design/system/README.md'));
    w.put({ 'docs/design/system/README.md': 'another system' });
    assert.match(await again(), /as they are now are not in it/, `the system, on the base: ${onBase}`);
    assert.equal(w.fake.prs.length, 1);
  }
});

test('egon ready refuses an FR with design whose screens would not pass, and names why', async (t) => {
  const w = await world(t);
  w.put({ 'docs/features/draft/0003-a-small-feature.md': frText({ id: '0003', frontmatter: 'design: true', body: REQUIREMENTS_BODY }) });
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0003'), /docs\/design\/screens\/0003 \(this checkout\)\/ is missing: \/egon:design <id> makes it/);
  assert.equal(w.fake.prs.length, 0);
});

// R4.1
test('egon design: a pull request with exactly the changed files of the system; the checkout stays as it is', async (t) => {
  const w = await world(t);
  const preview = (name: string) => `docs/design/system/preview/${name}`;
  w.put({ 'docs/design/system/README.md': 'from a style guide', 'docs/design/system/preview.html': '<link rel="stylesheet" href="components.css">' });
  for (const [n, b] of system()) w.put({ [`docs/design/system/${n}`]: b });
  for (const v of DEFAULT_DESIGN.viewports) w.put({ [preview(imageName('preview.html', v, 'light'))]: 'png' });
  const from = new Map<string, Buffer>([['system/preview.html', readFileSync(join(w.repo.work, 'docs/design/system/preview.html'))], ...[...system()].map(([n, b]) => [`system/${n}`, b] as [string, Buffer])]);
  w.put({ 'docs/design/system/MANIFEST.json': renderManifest(from) });
  const lines = (await proposeDesign(w.ctx, w.r, w.profile, w.gh)).join('\n');
  assert.match(lines, /opened .*: the design system, 7 file\(s\)/);
  assert.equal(w.fake.prs[0]?.title, 'docs(design): the design system');
  const files = (await w.fake.git.out(['ls-tree', '-r', '--name-only', 'refs/heads/docs/design-system', '--', 'docs/design'], { cwd: w.repo.origin })).split('\n').filter(Boolean);
  assert.equal(files.length, 7);
  assert.ok(existsSync(join(w.repo.work, 'docs/design/system/tokens.css')), 'the checkout keeps its files until the merge');
  assert.match((await proposeDesign(w.ctx, w.r, w.profile, w.gh)).join('\n'), /the pull request of the design system is open/);
});

// R6.4
test("doctor looks for Playwright only attended, and only where the checkout keeps a design", async (t) => {
  const { looksForPlaywright, designChecks } = await import('../core/doctor.ts');
  const { tempDir } = await import('./helpers/ctx.ts');
  const main = tempDir(t);
  const profile = parseProfile(profileText(LOCAL));
  assert.equal(looksForPlaywright(profile, 'attended', main), false, 'no design folder: a project without a UI hears nothing');
  mkdirSync(join(main, 'docs', 'design'), { recursive: true });
  assert.equal(looksForPlaywright(profile, 'attended', main), false, 'design notes in docs/design are no design of egon\'s');
  mkdirSync(join(main, 'docs', 'design', 'system'));
  assert.equal(looksForPlaywright(profile, 'attended', main), true);
  assert.equal(looksForPlaywright(profile, 'autonomous', main), false, 'the core user renders nothing and has no node_modules');
  assert.equal(looksForPlaywright(parseProfile(profileText('paths:\n  design: off')), 'attended', main), false);
  assert.deepEqual(designChecks(main, {}).map((c) => c.level), ['warn']);
});

test("egon ready refuses system changes from a checkout behind the base: they would undo what was merged since", async (t) => {
  const w = await world(t);
  for (const [n, b] of fullSystem()) w.put({ [`docs/design/system/${n}`]: b });
  await w.repo.commit('docs: the design system');
  await w.repo.push();
  w.put({ 'docs/design/system/README.md': 'merged since' });
  await w.repo.commit('docs: a newer system');
  await w.repo.push();
  await w.repo.git.out(['reset', '--quiet', '--hard', 'HEAD~1'], { cwd: w.repo.work });
  w.put({ 'docs/design/system/README.md': 'my change', 'docs/features/draft/0003-a-small-feature.md': frText({ id: '0003', frontmatter: 'design: true', body: REQUIREMENTS_BODY }) });
  for (const [n, b] of screens({ 'list-empty.html': '<p/>' }, TABLE, DEFAULT_DESIGN, '0003')) w.put({ [`docs/design/screens/0003/${n}`]: b });
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0003'), /origin\/main changed docs\/design\/system\/README\.md since this checkout's commit, and this pull request would undo it: egon sync first, then egon ready 0003/);
  assert.equal(w.fake.prs.length, 0);
});

test("egon design takes the next branch name while a merged one is still on origin", async (t) => {
  const w = await world(t);
  for (const [n, b] of fullSystem()) w.put({ [`docs/design/system/${n}`]: b });
  await proposeDesign(w.ctx, w.r, w.profile, w.gh);
  const first = w.fake.prs[0];
  assert.ok(first);
  first.state = 'MERGED';
  w.put({ 'docs/design/system/README.md': 'a newer source' });
  assert.match((await proposeDesign(w.ctx, w.r, w.profile, w.gh)).join('\n'), /opened /);
  assert.equal(w.fake.prs[1]?.head, 'docs/design-system-2');
});

// sandbox #93, 2026-12-12: the images came out of the pull request as UTF-8 text, broken
test('an image goes into the pull request byte for byte', async (t) => {
  const w = await world(t);
  const { execFileSync } = await import('node:child_process');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe, 0x00, 0x80, 0xc3]);
  const system = fullSystem();
  for (const key of [...system.keys()]) if (key.endsWith('.png')) system.set(key, png);
  for (const [n, b] of system) w.put({ [`docs/design/system/${n}`]: b });
  await proposeDesign(w.ctx, w.r, w.profile, w.gh);
  const shown = execFileSync('git', ['-C', w.repo.origin, 'show', `refs/heads/docs/design-system:docs/design/system/preview/${imageName('preview.html', { width: 1280, height: 800 }, 'light')}`]);
  assert.deepEqual(shown, png);
});

// code review, 2026-12-12
test("egon design refuses to undo a system merged since; a change only this checkout made goes", async (t) => {
  const w = await world(t);
  for (const [n, b] of fullSystem()) w.put({ [`docs/design/system/${n}`]: b });
  await w.repo.commit('docs: the design system');
  await w.repo.push();
  w.put({ 'docs/design/system/README.md': 'merged since' });
  await w.repo.commit('docs: a newer system');
  await w.repo.push();
  await w.repo.git.out(['reset', '--quiet', '--hard', 'HEAD~1'], { cwd: w.repo.work });
  await assert.rejects(proposeDesign(w.ctx, w.r, w.profile, w.gh), /origin\/main changed docs\/design\/system\/README\.md since this checkout's commit, and this pull request would undo it: egon sync first, then egon design/);
  // Back on the base, a change of the person's own, committed but not pushed, is theirs to propose.
  await w.repo.git.out(['merge', '--quiet', '--ff-only', 'origin/main'], { cwd: w.repo.work });
  w.put({ 'docs/design/system/README.md': 'my own words' });
  await w.repo.git.out(['commit', '--quiet', '-am', 'docs: my README'], { cwd: w.repo.work });
  assert.match((await proposeDesign(w.ctx, w.r, w.profile, w.gh)).join('\n'), /opened .*: the design system, 1 file\(s\)/);
});
