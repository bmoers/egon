import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProfile } from '../core/profile.ts';
import { changedLines, reviewLevel } from '../core/review-level.ts';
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
