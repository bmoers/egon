// A conflict when the core merges the base in: a fix round with strict checks of the merge
// commit (ADR-006 §2.1; Boris, 01.12.2026).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readFrState } from '../core/state.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeWorld, REVIEW_CLEAN, VERIFY, type SessionCall, type World } from './helpers/run-world.ts';

/** A run that ends waiting for a code owner, with the PR open; then the base changes src/a.ts. */
async function conflicted(t: TestContext, profile = profileText(VERIFY), baseFiles: Record<string, string> = { 'src/a.ts': 'export const a = 2;\n' }, built?: Record<string, string>) {
  const w = await makeWorld(t, { profile });
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  if (built) {
    w.script = async (s) => {
      if (s.kind === 'review') return REVIEW_CLEAN;
      await w.build(s.cwd, built);
      return { status: 'done', summary: 'a' };
    };
  }
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.pushToBase(baseFiles, 'fix(a): a is two on the base');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'APPROVED';
  return { w, pr };
}

const events = (w: World) => readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8');
const brief = (w: World, name: string) => readFileSync(join(w.r.stateDir, 'fr', '0001', 'briefs', name), 'utf8');
const git = (w: World, cwd: string, args: string[]) => w.repo.git.out(args, { cwd });
const merging = async (w: World, cwd: string) => (await w.repo.git.run(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd })).code === 0;

/** Writes the files and commits the open merge, as a session would. */
async function commitMerge(w: World, cwd: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(cwd, path), content);
  await git(w, cwd, ['add', '-A']);
  await git(w, cwd, ['commit', '--quiet', '--no-edit', '--cleanup=strip']);
}

/** Reviews clean; in a build round with an open merge, `resolve` does the session's work. */
function script(w: World, resolve: (s: SessionCall) => Promise<void>) {
  return async (s: SessionCall) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    if (await merging(w, s.cwd)) await resolve(s);
    else await w.build(s.cwd);
    return { status: 'done', summary: 'a' };
  };
}

test('a conflict is a fix round: the brief names the files, the session resolves, the review sees the base commits, then the merge', async (t) => {
  const { w, pr } = await conflicted(t);
  w.script = script(w, (s) => commitMerge(w, s.cwd, { 'src/a.ts': 'export const a = 3;\n' }));
  const r = await w.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(pr.state, 'MERGED');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review', 'build', 'review']);
  assert.equal(readFrState(w.r, '0001')?.fixRound, 1);
  const b = brief(w, 'build-1.md');
  assert.match(b, /## Merge conflict with origin\/main/);
  assert.match(b, /Files to resolve by hand[^\n]*\n {2}- `src\/a\.ts`/);
  assert.match(b, /git commit --no-edit --cleanup=strip/);
  const review = brief(w, 'review-1.md');
  assert.match(review, /## Conflict with origin\/main resolved in merge [0-9a-f]{40}/);
  assert.match(review, /> [0-9a-f]{12} fix\(a\): a is two on the base/);
  assert.match(events(w), /"event":"conflict-resolved"/);
});

test('the merge left open: the round is lost, the next gate merges again, the brief says why', async (t) => {
  const { w, pr } = await conflicted(t);
  let rounds = 0;
  w.script = script(w, async (s) => {
    rounds += 1;
    if (rounds === 1) return; // leaves the merge open
    await commitMerge(w, s.cwd, { 'src/a.ts': 'export const a = 3;\n' });
  });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
  assert.equal(readFrState(w.r, '0001')?.fixRound, 2);
  assert.match(events(w), /"event":"conflict-round-lost","fr":"0001","detail":"the merge is still open \(no merge commit\)"/);
  assert.match(brief(w, 'build-2.md'), /The last conflict round was lost[\s\S]*> the merge is still open/);
});

test('a merge commit that changes a file without a conflict loses the round', async (t) => {
  const { w } = await conflicted(t, profileText(`${VERIFY}\nlimits:\n  fix_rounds: 1`));
  w.script = script(w, (s) => commitMerge(w, s.cwd, { 'src/a.ts': 'export const a = 3;\n', 'README.md': 'changed on the side\n' }));
  const r = await w.run();
  assert.match(events(w), /"event":"conflict-round-lost","fr":"0001","detail":"the merge commit [0-9a-f]{7} changes files without a conflict: README\.md"/);
  // The dropped head stays visible: in the run state, in a local ref, in the notice.
  const dropped = readFrState(w.r, '0001')?.dropped?.[0]?.sha ?? '';
  assert.match(dropped, /^[0-9a-f]{40}$/);
  assert.equal((await w.repo.git.out(['rev-parse', `refs/egon/dropped/0001/${dropped}`], { cwd: w.repo.work })).trim(), dropped);
  assert.ok(w.channel.notices.some((n) => n.line.includes(`git show ${dropped}`)));
  // Rounds used up: the next merge of the base is stop 7; its blocking PR waits for the owner.
  assert.equal(r.end, 'waiting_approval');
  assert.match(events(w), /"event":"blocked","fr":"0001"/);
});

test('a lockfile conflict: never by hand; the brief says take the base version and regenerate with setup', async (t) => {
  const profile = profileText(`${VERIFY}\n  setup: "true"\nlockfiles: [src/a.ts]`);
  const { w, pr } = await conflicted(t, profile);
  w.script = script(w, async (s) => {
    await git(w, s.cwd, ['checkout', '--theirs', '--', 'src/a.ts']);
    await git(w, s.cwd, ['add', 'src/a.ts']);
    await git(w, s.cwd, ['commit', '--quiet', '--no-edit', '--cleanup=strip']);
  });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
  const b = brief(w, 'build-1.md');
  assert.match(b, /Lockfiles, never resolved by hand: take the base's version\n {2}\(`git checkout --theirs -- <file>`\), then let `egon exec setup` regenerate them:\n {2}- `src\/a\.ts`/);
  assert.doesNotMatch(b, /Files to resolve by hand/);
});

test('Markdown with ======= and spaces at the end of a line is no leftover marker', async (t) => {
  const { w, pr } = await conflicted(t, profileText(VERIFY), { 'README.md': 'Base\n====\n' }, { 'src/a.ts': 'export const a = 1;\n', 'README.md': 'FR\n==\n' });
  w.script = script(w, (s) => commitMerge(w, s.cwd, { 'README.md': 'Title\n=======\n\nA line break  \nnext line\n' }));
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
  assert.match(events(w), /"event":"conflict","fr":"0001","detail":"origin\/main at [0-9a-f]{7}: README\.md"/);
  assert.match(events(w), /"event":"conflict-resolved"/);
  assert.doesNotMatch(events(w), /conflict-round-lost/);
});

test('leftover markers lose the round', async (t) => {
  const { w } = await conflicted(t, profileText(`${VERIFY}\nlimits:\n  fix_rounds: 1`));
  w.script = script(w, (s) => commitMerge(w, s.cwd, { 'src/a.ts': '<<<<<<< HEAD\nexport const a = 1;\n=======\nexport const a = 2;\n>>>>>>> base\n' }));
  await w.run();
  assert.match(events(w), /"event":"conflict-round-lost","fr":"0001","detail":"src\/a\.ts still has conflict markers"/);
});

test('the base moves during the session: checked against the fixed base commit; the next gate merges again', async (t) => {
  const { w, pr } = await conflicted(t);
  w.script = script(w, async (s) => {
    await commitMerge(w, s.cwd, { 'src/a.ts': 'export const a = 3;\n' });
    await w.pushToBase({ 'docs/late.md': 'late\n' }, 'docs: late on the base');
  });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
  const log = events(w);
  assert.ok(log.indexOf('"event":"conflict-resolved"') < log.lastIndexOf('"event":"caught-up"'), 'resolved, then merged in again');
});

test('a conflict in the FR folder is Failed: those files are not a session\'s', async (t) => {
  const { w } = await conflicted(t, profileText(VERIFY), { 'docs/features/done/0001-a-small-feature.md': 'someone else\n' });
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /conflicts in the FR folder \(docs\/features\/done\/0001-a-small-feature\.md\); a person needs to resolve it/);
  const worktree = readFrState(w.r, '0001')?.worktree ?? '';
  assert.equal(await merging(w, worktree), false, 'the merge is aborted');
});

test('the FR branch moved the last FR out of ready/, the base adds one there: no conflict, the new one stays in ready/', async (t) => {
  // git sees ready/ emptied on one side as ready/ renamed to done/ and, by default, reports a
  // conflict for the file the other side added there (merge.directoryRenames; live, 2026-12-02).
  const next = frText({ id: '0002', frontmatter: 'design: docs/design/x.md' }); // in ready/, never taken
  const { w, pr } = await conflicted(t, profileText(VERIFY), { 'docs/features/ready/0002-a-small-feature.md': next });
  const r = await w.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(pr.state, 'MERGED');
  assert.doesNotMatch(events(w), /"event":"conflict"/);
  assert.match(events(w), /"event":"caught-up"[^\n]*\(without detection of renamed folders: the FR folder\)/);
  const files = (await w.fake.git.out(['ls-tree', '-r', '--name-only', 'main', 'docs/features'], { cwd: w.repo.origin })).split('\n');
  assert.deepEqual(files.filter((f) => f !== ''), ['docs/features/done/0001-a-small-feature.md', 'docs/features/ready/0002-a-small-feature.md']);
});

test('the same in an area: ready/web/ emptied by the FR branch, a new FR there on the base, no conflict', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nareas: [web]`), frs: { 'docs/features/ready/web/0001-a-small-feature.md': frText() } });
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  assert.equal((await w.run()).end, 'waiting_approval');
  const next = frText({ id: '0002', frontmatter: 'design: docs/design/x.md' }); // in ready/web/, never taken
  await w.pushToBase({ 'docs/features/ready/web/0002-a-small-feature.md': next }, 'docs(fr): 0002 to ready');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'APPROVED';
  const r = await w.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(pr.state, 'MERGED');
  const files = (await w.fake.git.out(['ls-tree', '-r', '--name-only', 'main', 'docs/features'], { cwd: w.repo.origin })).split('\n');
  assert.deepEqual(files.filter((f) => f !== ''), ['docs/features/done/web/0001-a-small-feature.md', 'docs/features/ready/web/0002-a-small-feature.md']);
});

test('that false conflict in the FR folder and a real one in the code: a conflict round, its merge commit checked under the same rules', async (t) => {
  const next = frText({ id: '0002', frontmatter: 'design: docs/design/x.md' });
  const { w, pr } = await conflicted(t, profileText(VERIFY), { 'src/a.ts': 'export const a = 2;\n', 'docs/features/ready/0002-a-small-feature.md': next });
  w.script = script(w, (s) => commitMerge(w, s.cwd, { 'src/a.ts': 'export const a = 3;\n' }));
  const r = await w.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(pr.state, 'MERGED');
  assert.equal(readFrState(w.r, '0001')?.fixRound, 1, 'one round: the merge commit held');
  assert.match(events(w), /"event":"conflict","fr":"0001","detail":"origin\/main at [0-9a-f]{7}: src\/a\.ts"/);
  const files = await w.fake.git.out(['ls-tree', '-r', '--name-only', 'main', 'docs/features'], { cwd: w.repo.origin });
  assert.match(files, /^docs\/features\/ready\/0002-a-small-feature\.md$/m);
});

/** The FR renames src/x/ to src/y/ and waits for a code owner; then the base changes. */
async function renamed(t: TestContext, baseFiles: Record<string, string>) {
  const w = await makeWorld(t, {
    frs: { 'docs/features/ready/0001-a-small-feature.md': frText(), 'src/x/one.ts': 'export const one = 1;\n', 'src/x/two.ts': 'export const two = 2;\n' },
  });
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    await w.build(s.cwd);
    await git(w, s.cwd, ['mv', 'src/x', 'src/y']);
    await git(w, s.cwd, ['commit', '--quiet', '-m', 'refactor: x is y']);
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.pushToBase(baseFiles, 'feat(x): c');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'APPROVED';
  return { w, pr };
}

test('a folder the FR renamed in the code keeps git\'s detection: the base\'s new file there is a conflict round', async (t) => {
  const { w, pr } = await renamed(t, { 'src/x/c.ts': 'export const c = 1;\n' });
  w.script = script(w, (s) => commitMerge(w, s.cwd, {}));
  const r = await w.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(pr.state, 'MERGED');
  assert.match(events(w), /"event":"conflict","fr":"0001","detail":"origin\/main at [0-9a-f]{7}: src\/y\/c\.ts"/);
  const files = await w.fake.git.out(['ls-tree', '-r', '--name-only', 'main', 'src'], { cwd: w.repo.origin });
  assert.match(files, /^src\/y\/c\.ts$/m);
  assert.doesNotMatch(files, /^src\/x\//m);
});

test('a folder taken as renamed in the FR folder and in the code at once: Failed, nothing merged without the code\'s conflict', async (t) => {
  const next = frText({ id: '0002', frontmatter: 'design: docs/design/x.md' });
  const { w } = await renamed(t, { 'src/x/c.ts': 'export const c = 1;\n', 'docs/features/ready/0002-a-small-feature.md': next });
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /git treats a folder as renamed in the FR folder \(docs\/features\/done\/0002-a-small-feature\.md\) and in the code \(src\/y\/c\.ts\); a person needs to resolve it/);
  const worktree = readFrState(w.r, '0001')?.worktree ?? '';
  assert.equal(await merging(w, worktree), false, 'no merge is left open');
});

test('fix rounds used up with a conflict: the merge is aborted, stop 7 names the files', async (t) => {
  const { w } = await conflicted(t, profileText(`${VERIFY}\nlimits:\n  fix_rounds: 1`));
  w.script = script(w, async () => {}); // never resolves
  await w.run();
  const branch = w.fake.prs.at(-1)?.head ?? '';
  assert.match(branch, /block/);
  const blocked = await w.fake.git.out(['show', `refs/heads/${branch}:docs/features/blocked/0001-a-small-feature.md`], { cwd: w.repo.origin });
  assert.match(blocked, /merging the base at [0-9a-f]{7} conflicts in src\/a\.ts \(last round lost: the merge is still open/);
});

test('a run that ends while the merge is open resumes the same session in it', async (t) => {
  const { w, pr } = await conflicted(t);
  let crashed = false;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    if (s.kind === 'resume') {
      assert.ok(await merging(w, s.cwd), 'still in the merge');
      await commitMerge(w, s.cwd, { 'src/a.ts': 'export const a = 3;\n' });
      return { status: 'done', summary: 'a' };
    }
    if ((await merging(w, s.cwd)) && !crashed) {
      crashed = true;
      throw new Error('the machine went to sleep');
    }
    await w.build(s.cwd);
    return { status: 'done', summary: 'a' };
  };
  await assert.rejects(w.run(), /the machine went to sleep/);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
});
