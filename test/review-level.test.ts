import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProfile } from '../core/profile.ts';
import { changedLines, reviewLevel, reviewMode, securityReview } from '../core/review-level.ts';
import { profileText } from './helpers/fr.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';

test('level by size: up to 50 low, up to 400 medium, above high; or fixed; never sinks', () => {
  const auto = parseProfile(profileText(''));
  assert.deepEqual(auto.review, { codeReview: 'auto', lowMax: 50, mediumMax: 400 });
  assert.equal(reviewLevel(50, auto, undefined), 'low');
  assert.equal(reviewLevel(51, auto, undefined), 'medium');
  assert.equal(reviewLevel(400, auto, undefined), 'medium');
  assert.equal(reviewLevel(401, auto, undefined), 'high');
  assert.equal(reviewLevel(10, auto, 'medium'), 'medium', 'a smaller fix round keeps the level');
  assert.equal(reviewLevel(500, auto, 'low'), 'high');
  const own = parseProfile(profileText('review:\n  low_max: 10\n  medium_max: 20'));
  assert.equal(reviewLevel(15, own, undefined), 'medium');
  assert.equal(reviewLevel(1000, parseProfile(profileText('review:\n  code_review: low')), undefined), 'low');
  assert.throws(() => parseProfile(profileText('review:\n  code_review: ultra')), /review.code_review/);
  assert.throws(() => parseProfile(profileText('review:\n  low_max: 400\n  medium_max: 50')), /greater than review.low_max/);
});

test('changed lines: without the features path and the lockfiles from the profile', async (t) => {
  const w = await makeFrWorktree(t, { profile: profileText('lockfiles: [package-lock.json]\ncommands:\n  verify: "true"') });
  const base = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.worktree });
  w.write({ 'src/a.ts': 'one\ntwo\nthree\n', 'package-lock.json': 'x\n'.repeat(500), 'docs/features/draft/0009-x.md': 'y\n'.repeat(100) });
  await w.commit('feat: a');
  const frc = await w.open();
  assert.equal(await changedLines(w.ctx, w.worktree, base, frc.profile), 3);
});

test('full or follow-up: files decide; a new file, a merge or no earlier review means full', async (t) => {
  const w = await makeFrWorktree(t, { profile: profileText('commands:\n  verify: "true"') });
  const sha = () => w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.worktree });
  const base = await sha();
  w.write({ 'src/a.ts': 'a\n', 'src/b.ts': 'b\n' });
  await w.commit('feat: a and b');
  const reviewed = await sha();
  const frc = await w.open();
  const mode = (last: string | undefined) => sha().then((head) => reviewMode(w.ctx, w.worktree, frc.profile, base, last, head));
  assert.deepEqual(await mode(undefined), { kind: 'full', reason: 'no earlier review of this FR' });
  // A fix in a reviewed file, with the FR's notes beside it: a follow-up of exactly that file.
  w.write({ 'src/a.ts': 'a fixed\n', 'docs/features/done/0001-a-small-feature.md': 'notes\n' });
  await w.commit('fix: a');
  assert.deepEqual(await mode(reviewed), { kind: 'follow-up', from: reviewed, files: ['src/a.ts'] });
  // However small, a file the review did not see makes it full.
  w.write({ 'src/c.ts': 'c\n' });
  await w.commit('fix: c');
  assert.deepEqual(await mode(reviewed), { kind: 'full', reason: 'the fix changed file(s) the last review did not see: "src/c.ts"' });
  // A commit that is not on the branch any more (a lost round) is no ground for a follow-up.
  const git = (args: string[]) => w.repo.git.out(args, { cwd: w.worktree });
  await git(['checkout', '--quiet', '-b', 'other', base]);
  w.write({ 'src/z.ts': 'z\n' });
  await w.commit('feat: elsewhere');
  const lost = await mode(reviewed);
  assert.match(lost.kind === 'full' ? lost.reason : 'a follow-up', /is not an ancestor of the head/);
  // A merge since the last review (catch-up or conflict round): full.
  await git(['checkout', '--quiet', '-b', 'merged', reviewed]);
  await git(['merge', '--quiet', '--no-ff', '--no-edit', 'other']);
  assert.deepEqual(await mode(reviewed), { kind: 'full', reason: 'the base was merged in since the last review' });
});

test('/security-review: skipped only when every changed path outside the FR folder is documentation', async (t) => {
  const w = await makeFrWorktree(t, { profile: profileText('lockfiles: [package-lock.json]\ncommands:\n  verify: "true"') });
  const sha = () => w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.worktree });
  const base = await sha();
  const frc = await w.open();
  const security = async () => securityReview(w.ctx, w.worktree, frc.profile, base, await sha());
  w.write({ 'README.md': 'r\n', 'docs/guide.ADOC': 'g\n', 'public/llms.txt': 'l\n', 'docs/features/done/0001-a-small-feature.md': 'notes\n', 'docs/features/x.ts': 'not counted\n' });
  await w.commit('docs: guide');
  assert.deepEqual(await security(), { run: false, reason: 'every changed path outside docs/features/ is documentation (.md, .txt, .rst, .adoc)' });
  for (const code of ['src/page.mdx', 'public/logo.svg', 'package-lock.json']) {
    w.write({ [code]: 'x\n' });
    await w.commit(`chore: ${code}`);
    assert.deepEqual(await security(), { run: true }, code);
    await w.repo.git.out(['reset', '--quiet', '--hard', 'HEAD~1'], { cwd: w.worktree });
  }
});
