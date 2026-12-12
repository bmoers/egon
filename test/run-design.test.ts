// An FR with design in a run (FR 0018 R3, R4): uat saves the screens' images into EGON_SHOTS in
// the git directory of the clone, one folder per round; an image missing, or a link in its place,
// sends the FR back; the review gets every pair and judges each. Real processes and HTTP on
// 127.0.0.1.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { frStateDir, readFrState } from '../core/state.ts';
import { Http } from '../core/wrap/http.ts';
import { tempDir } from './helpers/ctx.ts';
import { DESIGN_BODY, designFiles } from './helpers/design.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeWorld, type World } from './helpers/run-world.ts';

const SERVER = `node -e 'require("http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.EGON_PORT),"127.0.0.1")'`;
const IMAGES = ['empty.1280x800.light.png', 'empty.390x844.light.png'];
const REVIEW = {
  status: 'done',
  clean: true,
  title: 'feat: a small feature',
  evidence: [
    { requirement: 'R1', evidence: 'src/a.test.ts' },
    { requirement: 'R2', evidence: 'README.md' },
  ],
  tests: [
    { id: 'R1.1', where: 'src/a.test.ts' },
    { id: 'R1.2', where: 'uat/empty.uat.js' },
  ],
  findings: [],
  triaged: [],
  weakening: [],
  screens: IMAGES.map((image) => ({ image, verdict: 'matches' })),
};

/** uat that saves the screen's images of these viewports, light, into EGON_SHOTS. */
const save = (sizes: string) => `mkdir -p "$EGON_SHOTS/0001" && for v in ${sizes}; do printf png > "$EGON_SHOTS/0001/empty.$v.light.png"; done`;

async function designWorld(t: TestContext, uat: string): Promise<{ w: World; shots: () => string[]; brief: (name: string) => string; stateFiles: () => string[] }> {
  const log = join(tempDir(t), 'shots.log');
  writeFileSync(log, '');
  const q = JSON.stringify;
  const profile = profileText(
    ['test_env: [local]', 'commands:', '  verify: "test ! -e src/a.test.ts || test -f src/a.ts"', `  up: ${q(`exec ${SERVER}`)}`, `  uat: ${q(`echo "$EGON_SHOTS" >> ${log}; ${uat}`)}`].join('\n'),
  );
  const w = await makeWorld(t, { profile, frs: { 'docs/features/ready/0001-a-small-feature.md': frText({ frontmatter: 'design: true', body: DESIGN_BODY }), ...designFiles('0001') } });
  Object.assign(w.ctx, { http: new Http((url, init) => fetch(url, init)) });
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW;
    await w.build(s.cwd);
    return { status: 'done', summary: 'built a' };
  };
  return {
    w,
    shots: () => readFileSync(log, 'utf8').trim().split('\n').filter((l) => l !== ''),
    brief: (name) => readFileSync(join(frStateDir(w.r, '0001'), 'briefs', name), 'utf8'),
    stateFiles: () => (readdirSync(w.r.stateDir, { recursive: true }) as string[]).map((p) => join(w.r.stateDir, p)),
  };
}

// R1, R2.1, R3.3, R4.1
test('run: an FR with design is taken; uat saves its images in the clone, the review compares every pair', async (t) => {
  const { w, shots, brief, stateFiles } = await designWorld(t, save('1280x800 390x844'));
  let seen: string[] = [];
  let clone = '';
  w.script = async (s) => {
    if (s.kind === 'review') {
      clone = s.cwd;
      // The review session finds the build's images where the brief says, in its clone.
      seen = IMAGES.filter((i) => existsSync(join(s.cwd, '.git', 'egon', 'shots', '0', '0001', i)));
      return REVIEW;
    }
    await w.build(s.cwd);
    return { status: 'done', summary: 'built a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.deepEqual(seen, IMAGES);

  // One empty folder of round 0, in the git directory of the clone, for the core's cycle.
  assert.equal(shots().length, 1);
  assert.match(shots()[0] ?? '', /\/\.egon\/work\/0001\/\.git\/egon\/shots\/0$/);
  assert.equal(readFrState(w.r, '0001')?.uatLocal?.round, 0);
  // The screens uat was checked against, which the review then compares.
  assert.deepEqual(readFrState(w.r, '0001')?.uatLocal?.screens, [{ file: 'empty.html', scenario: 'R1.2', images: IMAGES }]);

  // Every path absolute, in the clone: the Read tool takes no other.
  assert.ok(brief('build-0.md').includes(`## Design\n\n- Design system: \`${clone}/docs/design/system/\`\n- Screens: \`${clone}/docs/design/screens/0001/\``));
  assert.match(brief('build-0.md'), /  - `empty\.html` \(R1\.2\): `empty\.1280x800\.light\.png`, `empty\.390x844\.light\.png`/);
  const review = brief('review-0.md');
  for (const image of IMAGES) {
    assert.ok(review.includes(`- \`${image}\` (R1.2): design \`${clone}/docs/design/screens/0001/${image}\`, build \`${clone}/.git/egon/shots/0/0001/${image}\``), image);
  }
  // Nothing of the images in the run state (R3.3); the review's verdicts reach the PR comment.
  assert.deepEqual(stateFiles().filter((p) => p.endsWith('.png')), []);
  assert.match(w.fake.prs[0]?.comments.join('\n') ?? '', /### Screens\n\n- empty\.1280x800\.light\.png: matches\n- empty\.390x844\.light\.png: matches/);
});

// R3.1, R4.2
test('run: an image missing after a green uat is a fix round that names it; the review takes the images of that round', async (t) => {
  const { w, shots, brief } = await designWorld(t, `case "$EGON_SHOTS" in */0) ${save('1280x800')};; *) ${save('1280x800 390x844')};; esac`);
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'build', 'review']);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.fixRound, 1);
  assert.equal(state?.uatLocal?.round, 1);
  assert.equal(state?.status, 'complete');
  assert.match(shots()[0] ?? '', /\/shots\/0$/);
  assert.match(shots()[1] ?? '', /\/shots\/1$/);
  assert.match(brief('build-1.md'), /### uat \(stage local\): passed, but 1 image\(s\) of the screens are missing in EGON_SHOTS, as plain files\n\n> 0001\/empty\.390x844\.light\.png\n/);
  assert.match(brief('review-1.md'), /build `[^`]*\/\.egon\/work\/0001\/\.git\/egon\/shots\/1\/0001\/empty\.390x844\.light\.png`/);
});

// R3.2
test('run: a link in place of an image counts as missing, and nothing is read through it', async (t) => {
  const secret = join(tempDir(t), 'secret');
  writeFileSync(secret, 'TOPSECRET-4711');
  const link = `mkdir -p "$EGON_SHOTS/0001" && printf png > "$EGON_SHOTS/0001/empty.1280x800.light.png" && ln -s ${JSON.stringify(secret)} "$EGON_SHOTS/0001/empty.390x844.light.png"`;
  const { w, brief, stateFiles } = await designWorld(t, `case "$EGON_SHOTS" in */0) ${link};; *) ${save('1280x800 390x844')};; esac`);
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'build', 'review']);
  assert.match(brief('build-1.md'), /> 0001\/empty\.390x844\.light\.png\n/);
  const files = stateFiles().filter((f) => lstatSync(f).isFile());
  assert.ok(files.length > 0);
  for (const file of files) assert.ok(!readFileSync(file, 'utf8').includes('TOPSECRET'), file);
});

// R4.3, in a run
test('run: a review that leaves a pair without a verdict is a failed session', async (t) => {
  const { w } = await designWorld(t, save('1280x800 390x844'));
  w.script = async (s) => {
    if (s.kind === 'review') return { ...REVIEW, screens: REVIEW.screens.slice(0, 1) };
    await w.build(s.cwd);
    return { status: 'done', summary: 'built a' };
  };
  await w.run();
  const reviews = (readFrState(w.r, '0001')?.sessions ?? []).filter((s) => s.kind === 'review');
  assert.equal(reviews.length, 2);
  assert.ok(reviews.every((s) => s.outcome === 'failed'));
  assert.equal(w.fake.prs.length, 0, 'no pull request');
});

// Code review, 2026-12-12: an FR with design whose screens left the base is no build without them
test('run: when the base no longer names the screens, the FR fails instead of going on without the comparison', async (t) => {
  const { w } = await designWorld(t, save('1280x800 390x844'));
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW;
    await w.build(s.cwd);
    await w.pushToBase({ 'docs/design/screens/0001/README.md': 'no table any more\n' }, 'docs: the screens without their table');
    return { status: 'done', summary: 'built a' };
  };
  await w.run();
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build']);
  const failure = readFrState(w.r, '0001');
  assert.equal(failure?.status, 'failed');
  assert.match(JSON.stringify(failure), /FR 0001 has design: true, but docs\/design\/screens\/0001\/README\.md on origin\/main names no screen/);
});
