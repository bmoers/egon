import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { readBaseVerify } from '../core/base-verify.ts';
import { main } from '../core/cli.ts';
import { decideClosed } from '../core/commands/resume.ts';
import { EXIT, UsageError } from '../core/errors.ts';
import type { Notice } from '../core/channels.ts';
import { openFr } from '../core/frctx.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { LookAgain } from '../core/look.ts';
import { reservationMessage } from '../core/reservation.ts';
import { staleLock } from '../core/run.ts';
import { processAlive, readWatch, setHalt } from '../core/runstate.ts';
import { frStateDir, readFrState, updateFrState } from '../core/state.ts';
import { INTERRUPTED } from '../core/session-run.ts';
import { block, readBlockState } from '../core/steps/block.ts';
import { tempDir, testCtx } from './helpers/ctx.ts';
import { readEvents } from './helpers/events.ts';
import { frText, profileText } from './helpers/fr.ts';
import { originAway, refuseBlockPush } from './helpers/repo.ts';
import { defaultScript, makeWorld, REVIEW_CLEAN, stream, VERIFY, type World } from './helpers/run-world.ts';

test('normal path: build, checks, finalize, review, PR, CI, merge, finish; then nothing to take', async (t) => {
  const w = await makeWorld(t);
  const r = await w.run();
  assert.deepEqual(r, { end: 'idle', message: 'nothing to take' });
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  const pr = w.fake.prs[0];
  assert.equal(pr?.state, 'MERGED');
  assert.equal(pr?.title, 'feat: a small feature');
  assert.match(pr?.body ?? '', /1\. The thing works\.\n {3}Evidence: src\/a\.test\.ts/);
  assert.match(pr?.comments[0] ?? '', /^## Review of [0-9a-f]{7}/);
  const onMain = await w.fake.git.out(['ls-tree', '-r', '--name-only', 'main'], { cwd: w.repo.origin });
  assert.match(onMain, /docs\/features\/done\/0001-a-small-feature\.md/);
  assert.match(onMain, /src\/a\.ts/);
  assert.deepEqual(w.channel.events(), ['started', 'merged', 'info']);
  // The start is told once, when the branch is this run's: with the FR's title and its file on
  // GitHub at the commit it started from (Boris, 2026-12-10).
  const started = w.channel.notices[0];
  assert.equal(started?.event, 'started');
  assert.equal(started?.fr, '0001');
  assert.equal(started?.title, 'A small feature');
  assert.equal(started?.line, 'work begins: A small feature');
  assert.equal(started?.next, 'follow it with egon watch 0001');
  assert.match(started?.link ?? '', /^https:\/\/github\.com\/o\/r\/blob\/[0-9a-f]{40}\/docs\/features\/ready\/0001-a-small-feature\.md$/);
  const reviewBrief = readFileSync(join(w.r.stateDir, 'fr', '0001', 'briefs', 'review-0.md'), 'utf8');
  assert.match(reviewBrief, /- Level of \/code-review: low \(2 changed line\(s\) without docs\/features\/ and the lockfiles\)/);
  // The FR's owner checklist says "None.": nothing for a person to do; the run goes on.
  assert.equal(w.channel.notices.find((n) => n.event === 'merged')?.next, 'the run continues with the queue');
  assert.equal(w.channel.notices[0]?.detail, undefined);
});

const IN_WEB = { 'docs/features/ready/web/0001-a-small-feature.md': frText() };
const featureFiles = (w: Awaited<ReturnType<typeof makeWorld>>) =>
  w.fake.git.out(['ls-tree', '-r', '--name-only', 'main', 'docs/features'], { cwd: w.repo.origin });

test('an FR in an area: from ready/web/ to done/web/, the area in the run state, the brief and status', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nareas: [web, api]`), frs: IN_WEB });
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.equal(readFrState(w.r, '0001')?.area, 'web');
  const reviewBrief = readFileSync(join(w.r.stateDir, 'fr', '0001', 'briefs', 'review-0.md'), 'utf8');
  assert.match(reviewBrief, /- FR file: docs\/features\/done\/web\/0001-a-small-feature\.md/);
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.join('\n'), /^FR 0001 \(web\): review \/ waiting_approval/m);
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'APPROVED';
  assert.deepEqual(await w.run(), { end: 'idle', message: 'nothing to take' });
  assert.equal(pr.state, 'MERGED');
  assert.equal((await featureFiles(w)).trim(), 'docs/features/done/web/0001-a-small-feature.md');
});

test('a stop in an area: the blocking PR moves the FR to blocked/web/', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nareas: [web]`), frs: IN_WEB });
  w.script = async () => ({ status: 'stop', stop: { condition: '4', evidence: 'needs left-pad', needed: 'Name it in new_dependencies.' } });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal((await featureFiles(w)).trim(), 'docs/features/blocked/web/0001-a-small-feature.md');
});

const ANSWER = { text: '80 characters', sender: 'boris', at: '2026-12-01T09:30:00Z' };
const QUESTION = { status: 'question', question: { text: 'Default length?', context: 'T3', options: ['40', '80'] } };

test('question: run waits for the answer, resumes the same session with it, and goes on', async (t) => {
  const w = await makeWorld(t);
  w.channel.answer = () => ANSWER;
  w.script = async (s) => {
    if (s.kind === 'build') return QUESTION;
    if (s.kind === 'resume') {
      assert.match(s.prompt, /^The owner answered your question\..*\n\n> 80 characters\n/s);
      await w.build(s.cwd);
      return { status: 'done', summary: 'built a' };
    }
    return REVIEW_CLEAN;
  };
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'resume', 'review']);
  assert.equal(w.sessions[1]?.sessionId, w.sessions[0]?.sessionId);
  assert.equal(w.channel.asked.length, 1);
  assert.equal(w.channel.asked[0]?.deadline, '2026-12-02T09:00:00.000Z');
  assert.match(w.fake.prs[0]?.body ?? '', /## Questions and answers\n\n> Default length\?\n\nAnswer \(fake\):\n\n> 80 characters/);
});

test('question: a new run waits on without asking again; the deadline counts from the first asking', async (t) => {
  const w = await makeWorld(t);
  w.channel.answer = () => {
    throw new Error('the run was stopped');
  };
  w.script = async (s) => (s.kind === 'build' ? QUESTION : s.kind === 'resume' ? (await w.build(s.cwd), { status: 'done', summary: 'a' }) : REVIEW_CLEAN);
  await assert.rejects(w.run(), /the run was stopped/);
  w.clock.t += 3_600_000;
  w.channel.answer = () => ANSWER;
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.channel.asked.length, 1);
  assert.equal(readFrState(w.r, '0001')?.questions[0]?.askedAt, '2026-12-01T09:00:00.000Z');
});

test('question: no answer until answer_hours is stop 11; the FR goes to blocked/', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  answer_hours: 1`) });
  w.script = async (s) => (s.kind === 'build' ? QUESTION : REVIEW_CLEAN);
  assert.equal((await w.run()).end, 'idle');
  assert.ok(w.channel.events().includes('stopped'));
  assert.match(w.fake.prs[0]?.title ?? '', /^chore\(fr\): block 0001$/);
  const onMain = await w.fake.git.out(['ls-tree', '-r', '--name-only', 'main', 'docs/features'], { cwd: w.repo.origin });
  assert.equal(onMain, 'docs/features/blocked/0001-a-small-feature.md');
  const blocked = await w.fake.git.out(['show', `main:${onMain}`], { cwd: w.repo.origin });
  assert.match(blocked, /Stop condition 11: a question stayed unanswered/);
});

test('a stop from the build session blocks the FR', async (t) => {
  const w = await makeWorld(t);
  w.script = async () => ({ status: 'stop', stop: { condition: '4', evidence: 'needs left-pad', needed: 'Name it in new_dependencies.' } });
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.channel.events(), ['started', 'stopped', 'info']);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal(readFrState(w.r, '0001'), undefined, 'the run state is moved aside');
});

test('review findings: a fix round with the findings in the brief, then a clean review and the merge', async (t) => {
  const w = await makeWorld(t);
  let reviews = 0;
  w.script = async (s) => {
    if (s.kind === 'review') {
      reviews += 1;
      return reviews === 1 ? { ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [{ level: 'fix', source: 'tests', where: 'src/a.test.ts', text: 'T2 is missing' }] } : REVIEW_CLEAN;
    }
    await w.build(s.cwd, reviews === 0 ? undefined : { 'src/a.ts': 'export const a = 2;\n' });
    return { status: 'done', summary: 'built a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review', 'build', 'review']);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.fixRound, 1);
  const brief = readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'build-1.md'), 'utf8');
  assert.match(brief, /fix round 1 of 2[\s\S]*- \[fix\] tests, src\/a\.test\.ts:\n\n> T2 is missing/);
  // The fix stayed in a file the first review saw: a follow-up of the fix, without the built-ins.
  const first = readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'review-0.md'), 'utf8');
  assert.match(first, /- Review: full \(no earlier review of this FR\)\n- Target of \/code-review: [0-9a-f]{40}\.\.[0-9a-f]{40}\n/);
  const followUp = readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'review-1.md'), 'utf8');
  assert.match(followUp, /- Review: follow-up of the review of [0-9a-f]{40}; no \/code-review, no \/security-review\n- Range of the fix: [0-9a-f]{40}\.\.[0-9a-f]{40}\n- Files the fix changed: "src\/a\.ts"\n/);
  assert.match(followUp, /### Its findings\n\n- \[fix\]\n\n> tests, src\/a\.test\.ts:\n> T2 is missing/);
  assert.equal(state?.lastRound, undefined, 'saving the review drops what the round was for');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

test('a fix in a file the review did not see: the review runs in full again', async (t) => {
  const w = await makeWorld(t);
  let reviews = 0;
  w.script = async (s) => {
    if (s.kind === 'review') {
      reviews += 1;
      return reviews === 1 ? { ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [{ level: 'fix', source: 'code-review', where: 'src/a.ts', text: 'move it out' }] } : REVIEW_CLEAN;
    }
    await w.build(s.cwd, reviews === 0 ? undefined : { 'src/b.ts': 'export const b = 1;\n' });
    return { status: 'done', summary: 'built' };
  };
  assert.equal((await w.run()).end, 'idle');
  const again = readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'review-1.md'), 'utf8');
  assert.match(again, /- Review: full \(the fix changed file\(s\) the last review did not see: "src\/b\.ts"\)\n/);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

test('polish: never a fix round of its own; it rides along when a round comes anyway', async (t) => {
  const polish = { level: 'polish' as const, source: 'code-review', where: 'README.md:3', text: 'a missing space in the table' };
  const alone = await makeWorld(t);
  alone.script = async (s) => (s.kind === 'review' ? { ...REVIEW_CLEAN, findings: [polish] } : (await alone.build(s.cwd), { status: 'done', summary: 'built' }));
  assert.equal((await alone.run()).end, 'idle');
  assert.deepEqual(alone.sessions.map((s) => s.kind), ['build', 'review']);
  assert.match(alone.fake.prs[0]?.comments[0] ?? '', /- \*\*polish\*\* \(code-review, README\.md:3\): a missing space in the table/);

  const along = await makeWorld(t);
  let reviews = 0;
  along.script = async (s) => {
    if (s.kind === 'review') {
      reviews += 1;
      return reviews === 1 ? { ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [polish, { level: 'fix', source: 'tests', where: 'src/a.test.ts', text: 'T2 is missing' }] } : REVIEW_CLEAN;
    }
    await along.build(s.cwd, reviews === 0 ? undefined : { 'src/a.ts': 'export const a = 2;\n' });
    return { status: 'done', summary: 'built' };
  };
  assert.equal((await along.run()).end, 'idle');
  const brief = readFileSync(join(frStateDir(along.r, '0001'), 'briefs', 'build-1.md'), 'utf8');
  assert.match(brief, /- \[fix\] tests, src\/a\.test\.ts:\n\n> T2 is missing\n\n- \[polish\] code-review, README\.md:3:\n\n> a missing space in the table/);
});

test('fix rounds used up with findings, and the person answers block: stop 7', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  fix_rounds: 1`) });
  w.channel.answer = () => ({ text: MESSAGES.en.findings.options.block, sender: 'boris', at: '2026-12-01T10:00:00Z' });
  let n = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return { ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [{ level: 'fix', source: 'code-review', where: 'src/a.ts', text: 'off by one' }] };
    n += 1;
    await w.build(s.cwd, { 'src/a.ts': `export const a = ${n};\n` });
    return { status: 'done', summary: 'built a' };
  };
  assert.equal((await w.run()).end, 'idle');
  const blocked = await w.fake.git.out(['show', 'main:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
  assert.match(blocked, /Stop condition 7: the fix loop is exhausted[\s\S]*After 1 fix round\(s\):\n> code-review, src\/a\.ts: off by one/);
  assert.equal(w.channel.asked.length, 1);
});

test('fix rounds used up with a finding of the core\'s checks: stop 7, and nobody is asked', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  fix_rounds: 1`) });
  let n = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    n += 1;
    await w.build(s.cwd, { 'src/a.ts': `export const a = ${n};\n`, 'elsewhere.txt': `${n}\n` });
    return { status: 'done', summary: 'built a' };
  };
  assert.equal((await w.run()).end, 'idle');
  const blocked = await w.fake.git.out(['show', 'main:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
  assert.match(blocked, /Stop condition 7: the fix loop is exhausted[\s\S]*After 1 fix round\(s\):\n> .*elsewhere\.txt/);
  assert.equal(w.channel.asked.length, 0);
});

test('a full review that ends done without running /code-review is Failed; twice, the FR fails and nothing is published', async (t) => {
  // The skills a full review runs are checked in its stream, not taken from its status: the
  // review of FR 0014 in the sandbox took a /code-review that gave back nothing as clean.
  const w = await makeWorld(t);
  w.script = async (s) => {
    if (s.kind === 'review') return stream(s.sessionId, REVIEW_CLEAN);
    await w.build(s.cwd);
    return { status: 'done', summary: 'a' };
  };
  const out = await w.run();
  assert.equal(out.end, 'failed');
  assert.match(out.message, /review session failed: the session ended with done without running \/code-review low [0-9a-f]{40}\.\.[0-9a-f]{40} and \/security-review through the Skill tool/);
  assert.deepEqual(readFrState(w.r, '0001')?.sessions.map((r) => [r.kind, r.outcome]), [['build', 'done'], ['review', 'failed'], ['review', 'failed']]);
  assert.equal(w.fake.prs.length, 0);
});

test('a session that fails is started once more; twice is Failed, run refuses until resume <id>', async (t) => {
  const w = await makeWorld(t);
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    if (builds === 1) return 'Error: crashed';
    await w.build(s.cwd);
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.equal(builds, 2);

  const v = await makeWorld(t);
  v.script = async (s) => (s.kind === 'review' ? REVIEW_CLEAN : 'Error: crashed');
  const failed = await v.run();
  assert.equal(failed.end, 'failed');
  assert.match(failed.message, /build session failed: the session ended without a result/);
  assert.equal(readFrState(v.r, '0001')?.status, 'failed');
  assert.ok(v.channel.events().includes('failed'));

  const refused = await v.run();
  assert.equal(refused.end, 'refused');
  assert.match(refused.message, /FR 0001 has been Failed since .*After fixing it, run egon resume 0001/);
  assert.deepEqual(v.channel.notices.at(-1)?.waiting, { for: 'failed_frs', frs: ['0001'] }, 'the notice names the Failed FR, not a failed run');

  assert.equal(await main(['resume', '0001'], v.ctx), EXIT.ok);
  // What it lifted, the failure apart on its own line, and how to go on attended.
  assert.match(
    v.ctx.captured.stdout.join('\n'),
    /^FR 0001 is no longer failed and continues where it left off; its attempt counters are unchanged\.\n {2}It had failed with: "build session failed: the session ended without a result[^\n]*"\nStart egon run to continue\.$/m,
  );
  assert.equal(readFrState(v.r, '0001')?.fixRound, 0);
  v.script = (s) => defaultScript(v, s);
  assert.equal((await v.run()).end, 'idle');
  assert.equal(v.fake.prs[0]?.state, 'MERGED');
  assert.equal(await main(['resume', '0001'], v.ctx), EXIT.refused);
});

test('merge: manual waits for approval and ends; merged by hand, the next run does post_merge and finish', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  const first = await w.run();
  assert.equal(first.end, 'waiting_approval');
  assert.match(first.message, /merge: manual/);
  // One pass (--once): the person starts the run again.
  assert.match(w.channel.notices.find((n) => n.event === 'waiting_approval')?.next ?? '', /after the merge, start egon run again$/);
  assert.equal(readFrState(w.r, '0001')?.status, 'waiting_approval');
  await w.mergeByHand(1);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
});

test('merged, post_merge done, the worktree gone: the next run finishes the FR without it', async (t) => {
  // egon.works, 2026-12-02: finish failed on a folder Finder wrote into, the person deleted the
  // folder, and the next run stopped at "FR 0002 has no worktree" instead of finishing.
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.mergeByHand(1);
  const mergeSha = w.fake.prs[0]?.mergeCommit ?? '';
  assert.notEqual(mergeSha, '');
  updateFrState(w.r, '0001', (s) => ({ ...s, postMerged: { sha: mergeSha, ok: true } }));
  const worktree = readFrState(w.r, '0001')?.worktree ?? '';
  rmSync(worktree, { recursive: true, force: true });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(existsSync(worktree), false);
});

test('merged, post_merge done, a folder with only .DS_Store left where the worktree was: finished', async (t) => {
  // What a remove that Finder wrote into leaves: git no longer lists the folder as a worktree,
  // so git in it would answer for the main checkout.
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.mergeByHand(1);
  updateFrState(w.r, '0001', (s) => ({ ...s, postMerged: { sha: w.fake.prs[0]?.mergeCommit ?? '', ok: true } }));
  const worktree = readFrState(w.r, '0001')?.worktree ?? '';
  await w.repo.git.out(['worktree', 'remove', '--force', worktree], { cwd: w.repo.work });
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, '.DS_Store'), 'x');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(existsSync(worktree), false);
});

test('approval given: the gate again, then the core merges', async (t) => {
  const w = await makeWorld(t);
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  const first = await w.run();
  assert.equal(first.end, 'waiting_approval');
  assert.ok(w.channel.events().includes('waiting_approval'));
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'APPROVED';
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
});

/** A run that ends waiting for a code owner, with the PR open. */
async function waitingForOwner(t: TestContext) {
  const w = await makeWorld(t);
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  assert.equal((await w.run()).end, 'waiting_approval');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  return { w, pr };
}

test('T10 (FR 0012), FR 0051 R2.1: an FR in progress whose worktree is gone: run names egon doctor --fix', async (t) => {
  const { w } = await waitingForOwner(t);
  rmSync(join(w.r.main, '.egon', 'worktrees', '0001'), { recursive: true, force: true });
  await w.repo.git.out(['worktree', 'prune'], { cwd: w.repo.work });
  // The CLI prints the error as `egon run: <message>`, and the repair in the block "Your turn" after it.
  await assert.rejects(
    w.run(),
    (e: unknown) =>
      e instanceof UsageError &&
      /^FR 0001 has no worktree at .*\/\.egon\/worktrees\/0001$/.test(e.message) &&
      e.turn?.steps[0]?.say === 'Recreate it from fr/0001:' &&
      e.turn.steps[0].copy?.[0] === 'egon doctor --fix',
  );
});

test('FR 0051 R2.2: the local branch is gone and origin lacks the finalized commit: run names egon doctor, never --fix', async (t) => {
  const { w } = await waitingForOwner(t);
  const state = readFrState(w.r, '0001');
  assert.ok(state?.finalized);
  const reservation = state.reservation?.sha ?? '';
  await w.fake.git.out(['update-ref', 'refs/heads/fr/0001', reservation], { cwd: w.repo.origin });
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  rmSync(join(w.r.main, '.egon', 'worktrees', '0001'), { recursive: true, force: true });
  await w.repo.git.out(['worktree', 'prune'], { cwd: w.repo.work });
  await w.repo.git.out(['branch', '-D', 'fr/0001'], { cwd: w.repo.work });
  const named = (e: unknown) => `${(e as UsageError).message}\n${JSON.stringify((e as UsageError).turn)}`;
  await assert.rejects(
    w.run(),
    (e: unknown) =>
      e instanceof UsageError &&
      /^FR 0001 has no worktree at .*\/\.egon\/worktrees\/0001$/.test(e.message) &&
      e.turn?.steps[0]?.copy?.[0] === 'egon doctor' &&
      !named(e).includes('--fix'),
  );
  // Not in progress: the error names neither.
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'failed' }), new Date('2026-12-02T00:00:00.000Z'));
  await assert.rejects(openFr(w.ctx, '0001'), (e: unknown) => e instanceof UsageError && /has no worktree at/.test(e.message) && e.turn === undefined);
});

const pinSettings = (ref: string) => `${JSON.stringify({ enabledPlugins: { 'egon@egon': true }, extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'o/egon', ref } } } }, null, 2)}\n`;

test('T5 (FR 0013): an installed release the base does not pin refuses to run, and names egon update', async (t) => {
  const w = await makeWorld(t);
  await w.pushToBase({ '.claude/settings.json': pinSettings('v0.1.10') }, 'chore: pin egon v0.1.10');
  const r = await w.run(undefined, { installedRelease: '0.1.5' });
  assert.equal(r.end, 'refused');
  assert.match(r.message, /main pins egon v0\.1\.10; this run is egon v0\.1\.5/);
  const notice = w.channel.notices.at(-1);
  assert.equal(notice?.next, 'egon update, then egon run');
  assert.deepEqual(notice?.waiting, { for: 'pin', base: 'main', pinned: 'v0.1.10', running: 'v0.1.5' });
  assert.equal(readFrState(w.r, '0001'), undefined, 'no FR reserved');
  assert.deepEqual(w.sessions, []);
});

test('T6 (FR 0013): a pin raised while the run watches ends it at the next look', async (t) => {
  const w = await makeWorld(t, { frs: {} });
  await w.pushToBase({ '.claude/settings.json': pinSettings('v0.1.5') }, 'chore: pin egon v0.1.5');
  let pauses = 0;
  const r = await w.run(undefined, {
    installedRelease: '0.1.5',
    once: false,
    sleep: async (ms) => {
      w.clock.t += ms;
      if (ms !== 120_000) return;
      pauses += 1;
      if (pauses === 1) await w.pushToBase({ '.claude/settings.json': pinSettings('v0.1.10') }, 'chore: pin egon v0.1.10');
    },
    stopWatching: () => pauses >= 3,
  });
  assert.equal(r.end, 'refused');
  assert.equal(pauses, 1);
  assert.match(r.message, /main pins egon v0\.1\.10; this run is egon v0\.1\.5/);
});

test('T7 (FR 0013): from a working tree the pin is not checked', async (t) => {
  const w = await makeWorld(t);
  await w.pushToBase({ '.claude/settings.json': pinSettings('v0.1.10') }, 'chore: pin egon v0.1.10');
  const r = await w.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
});

test('base moved outside the FR folder: merged in (no rebase), checks and review again, then merged', async (t) => {
  const { w, pr } = await waitingForOwner(t);
  await w.pushToBase({ 'docs/other.md': 'other\n' });
  pr.reviewDecision = 'APPROVED';
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review', 'review']);
  const events = readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8');
  assert.match(events, /"event":"caught-up"/);
  assert.match(events, /"detail":"origin\/main at [0-9a-f]{7}: chore: merge main into fr\/0001"/);
});

test('the base changed the running FR itself: merged in, but the review runs again', async (t) => {
  const { w, pr } = await waitingForOwner(t);
  const path = 'docs/features/ready/0001-a-small-feature.md';
  await w.pushToBase({ [path]: frText().replace('Do the thing.', 'Do the thing, and do it well.') }, 'docs: sharpen the goal of 0001');
  pr.reviewDecision = 'APPROVED';
  const r = await w.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(pr.state, 'MERGED');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review', 'review']);
  const done = await w.fake.git.out(['show', 'main:docs/features/done/0001-a-small-feature.md'], { cwd: w.repo.origin });
  assert.match(done, /Do the thing, and do it well\./);
});

test('base moved only in the FR folder: merged in, the review carries over', async (t) => {
  const { w, pr } = await waitingForOwner(t);
  await w.pushToBase({ 'docs/features/draft/0009-later.md': frText({ id: '0009' }) });
  pr.reviewDecision = 'APPROVED';
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  assert.match(readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8'), /"event":"review-carried"/);
});

test('a foreign push to the branch comes in; checks and review run again, the fix counter stays', async (t) => {
  const { w, pr } = await waitingForOwner(t);
  const other = join(tempDir(t), 'other');
  await w.repo.git.out(['clone', '--quiet', '--branch', 'fr/0001', w.repo.origin, other], { cwd: w.repo.work });
  writeFileSync(join(other, 'src', 'b.ts'), 'export const b = 1;\n');
  await w.repo.git.out(['add', 'src/b.ts'], { cwd: other });
  await w.repo.git.out(['commit', '--quiet', '-m', 'feat: add b'], { cwd: other });
  await w.repo.git.out(['push', '--quiet', 'origin', 'fr/0001'], { cwd: other });
  pr.reviewDecision = 'APPROVED';
  assert.equal((await w.run()).end, 'idle');
  assert.equal(pr.state, 'MERGED');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review', 'review']);
  assert.equal(readFrState(w.r, '0001')?.fixRound, 0);
  // Not a fix round: the review of a foreign push is a full one.
  assert.match(readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'review-0.md'), 'utf8'), /- Review: full \(no fix round since the last review\)\n/);
  assert.match(await w.fake.git.out(['ls-tree', '-r', '--name-only', 'main', 'src'], { cwd: w.repo.origin }), /src\/b\.ts/);
});

test('a PR closed without a merge: notice, nothing done, the run ends', async (t) => {
  const { w, pr } = await waitingForOwner(t);
  pr.state = 'CLOSED';
  const r = await w.run();
  assert.deepEqual(r, { end: 'closed', message: 'PR #1 was closed without a merge' });
  assert.equal(w.sessions.length, 2);
});

test('halt: run refuses until resume', async (t) => {
  const w = await makeWorld(t);
  setHalt(w.r, { fr: '0000', reason: 'stop condition 9: red on main', at: 'then' });
  const r = await w.run();
  assert.equal(r.end, 'refused');
  assert.match(r.message, /the queue has been halted since then: stop condition 9: red on main\. After fixing it, run egon resume/);
  assert.equal(w.sessions.length, 0);
  assert.equal(await main(['resume'], w.ctx), EXIT.ok);
  assert.equal((await w.run()).end, 'idle');
});

test('halt from red checks: run names the re-run; resume --accept-red lifts it without looking', async (t) => {
  const w = await makeWorld(t);
  setHalt(w.r, { fr: '0000', reason: 'stop condition 9: red on main', at: 'then', mergeSha: 'a'.repeat(40), cause: 'checks', rerun: ['gh run rerun 4711 --failed -R o/r'] });
  const r = await w.run();
  assert.match(r.message, /stop condition 9: red on main\. Fix the cause, re-run the failed jobs \(gh run rerun 4711 --failed -R o\/r\), then run egon resume$/);
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['resume', '--accept-red'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.join(''), /halt lifted while red \(FR 0000: stop condition 9: red on main/);
  assert.match(readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8'), /"event":"resumed","fr":"0000","detail":"accepted red: stop condition 9/);
});

test('merge: auto and an owner checklist: egon does not merge, a person does after the checklist', async (t) => {
  const fr = frText().replace('## Owner checklist\n\nNone.\n', '## Owner checklist\n\nBefore the merge: set the secret.\n');
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0001-a-small-feature.md': fr } });
  const r = await w.run();
  assert.equal(r.end, 'waiting_approval');
  assert.equal(r.message, 'the FR has an owner checklist: a person does what it lists for before the merge, then merges (ADR-006 §2.1)');
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
  assert.equal(w.channel.notices.find((n) => n.event === 'waiting_approval')?.detail, 'Before the merge: set the secret.');
  await w.mergeByHand(1);
  assert.deepEqual(await w.run(), { end: 'idle', message: 'nothing to take' });
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  const merged = w.channel.notices.find((n) => n.event === 'merged');
  assert.equal(merged?.detail, undefined, 'what it names for before the merge is done by then (Boris, 2026-12-06)');
  assert.equal(merged?.next, 'the run continues with the queue');
});

test('after the merge, the notice carries what the owner checklist names for after the merge, and only that', async (t) => {
  const checklist = '- Before the merge: set the secret.\n- After the merge: protect main.';
  const fr = frText().replace('## Owner checklist\n\nNone.\n', `## Owner checklist\n\n${checklist}\n`);
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0001-a-small-feature.md': fr } });
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.equal(w.channel.notices.find((n) => n.event === 'waiting_approval')?.detail, checklist, 'before the merge: all of it');
  await w.mergeByHand(1);
  await w.run();
  const merged = w.channel.notices.find((n) => n.event === 'merged');
  assert.equal(merged?.detail, '- After the merge: protect main.');
  assert.equal(merged?.next, 'the steps below from the owner checklist are for a person, after the merge');
});

test('an owner checklist reaches the person before the merge: in the PR and in the notice that waits for them', async (t) => {
  const fr = frText().replace('## Owner checklist\n\nNone.\n', '## Owner checklist\n\nBefore the merge: set the secret.\n');
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0001-a-small-feature.md': fr } });
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.match(w.fake.prs[0]?.body ?? '', /## Owner checklist\n\n[^\n]+\n\nBefore the merge: set the secret\.\n/);
  const waiting = w.channel.notices.find((n) => n.event === 'waiting_approval');
  assert.equal(waiting?.detail, 'Before the merge: set the secret.');
  assert.match(waiting?.next ?? '', /^the owner checklist below is for a person; anything it lists for before the merge comes first; https:\/\/github\.test\/o\/r\/pull\/1/);
});

test('a lock whose process is gone is taken over with a notice', async (t) => {
  const w = await makeWorld(t);
  mkdirSync(w.r.stateDir, { recursive: true });
  writeFileSync(join(w.r.stateDir, 'lock'), JSON.stringify({ pid: 999_999, host: hostname(), command: 'run', since: 'yesterday' }));
  const stale = staleLock(w.r, processAlive);
  assert.equal(stale, "'run', pid 999999, since yesterday");
  assert.equal((await w.run(stale)).end, 'idle');
  assert.equal(w.channel.notices[0]?.line, "took over the lock of a process that no longer exists: 'run', pid 999999, since yesterday");
});

test('verify red on the base: no session, a state of the queue; a new base commit runs it again', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`commands:\n  verify: "! grep -q red status.txt 2>/dev/null"`), frs: { 'docs/features/ready/0001-a-small-feature.md': frText(), 'status.txt': 'red\n' } });
  const r = await w.run();
  assert.equal(r.end, 'base_red');
  assert.equal(w.sessions.length, 0);
  assert.equal(readFrState(w.r, '0001'), undefined, 'no FR is Failed');
  assert.deepEqual(w.channel.notices.map((n) => n.waiting), [{ for: 'base', base: 'main', tries: 1, then: 'run' }], 'the notice says what the run waits for, for a channel that leaves the machine');
  assert.equal((await w.run()).end, 'base_red');
  assert.equal(readBaseVerify(w.r)?.tries, 1, 'the same base commit is not verified again at once');
  await w.pushToBase({ 'status.txt': 'green\n' }, 'fix: base is green');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

test('verify red on the base: the same commit is tried again after 2 and 30 minutes, then stays red until a person starts over', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`commands:\n  verify: "! grep -q red status.txt 2>/dev/null"`), frs: { 'docs/features/ready/0001-a-small-feature.md': frText(), 'status.txt': 'red\n' } });
  const tries = () => readBaseVerify(w.r)?.tries;
  assert.equal((await w.run()).end, 'base_red');
  assert.equal(tries(), 1);
  // This run ends here: the next one tries again, and the notice never says that egon does so by itself.
  assert.match(w.channel.notices.at(-1)?.line ?? '', /^verify is red on origin\/main at [0-9a-f]{7} \(verify: exit code 1\); no FR starts$/);
  assert.equal(w.channel.notices.at(-1)?.next, 'egon run tries the same commit again from 2026-12-01T09:02:00.000Z; a new commit on main is checked at once');

  // egon status names the try and when the next one is due.
  const shown = async () => {
    w.ctx.captured.stdout.length = 0;
    assert.equal(await main(['status'], w.ctx), EXIT.ok);
    return w.ctx.captured.stdout.join('\n');
  };
  assert.match(await shown(), /^verify on the base: [0-9a-f]{7} red \(verify: exit code 1\), try 1 of 3, .*base-verify-[0-9a-f]{12}\.log\n {2}next: egon tries this commit again from 2026-12-01T09:02:00\.000Z; a new commit on the base is checked at once$/m);

  w.clock.t += 2 * 60_000;
  assert.equal((await w.run()).end, 'base_red');
  assert.equal(tries(), 2, 'tried again after two minutes');
  assert.deepEqual(w.channel.notices.at(-1)?.waiting, { for: 'base', base: 'main', tries: 2, then: 'run' });
  w.clock.t += 29 * 60_000;
  await w.run();
  assert.equal(tries(), 2, 'the third try waits 30 minutes');

  w.clock.t += 60_000;
  assert.equal((await w.run()).end, 'base_red');
  assert.equal(tries(), 3);
  const last = w.channel.notices.at(-1);
  assert.match(last?.line ?? '', /^verify stayed red on origin\/main at [0-9a-f]{7} in 3 tries \(verify: exit code 1\); no FR starts$/);
  assert.match(last?.next ?? '', /if the cause was on the machine, start over with egon resume --verify-base$/);
  assert.deepEqual(last?.waiting, { for: 'base', base: 'main', tries: 3, then: 'commit' });
  // Every try of the commit is in its log.
  const log = readFileSync(readBaseVerify(w.r)?.log ?? '', 'utf8');
  assert.match(log, /^# try 1 of 3, .*\n\$ verify\n[^]*\n\n# try 2 of 3, [^]*\n\n# try 3 of 3, /);

  assert.match(await shown(), /^verify on the base: [0-9a-f]{7} red \(verify: exit code 1\), try 3 of 3, .*\n {2}next: fix the base \(a new commit is checked at once\); if the cause was on the machine, start over with egon resume --verify-base$/m);

  w.clock.t += 24 * 3_600_000;
  await w.run();
  assert.equal(tries(), 3, 'with every try used, the commit stays red');
  assert.equal(w.sessions.length, 0);

  // A person starts over; an FR or the halt is not what it is for, and a green base has nothing to forget.
  assert.equal(await main(['resume', '0001', '--verify-base'], w.ctx), EXIT.usage);
  assert.equal(await main(['resume', '--verify-base'], w.ctx), EXIT.ok);
  assert.match(w.ctx.captured.stdout.join('\n'), /verify on the base runs again at [0-9a-f]{7}, starting with the first try; it was red \(verify: exit code 1\)\.\nStart egon run to run it\./);
  assert.equal(readBaseVerify(w.r), undefined);
  assert.equal(await main(['resume', '--verify-base'], w.ctx), EXIT.refused);
  assert.equal((await w.run()).end, 'base_red');
  assert.equal(tries(), 1);
  // The log keeps the tries from before the person started over.
  assert.match(readFileSync(readBaseVerify(w.r)?.log ?? '', 'utf8'), /# try 3 of 3, [^]*\n\n# try 1 of 3, /);

  await w.pushToBase({ 'status.txt': 'green\n' }, 'fix: base is green');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readBaseVerify(w.r)?.tries, 1, 'a new commit starts with its first try');
  assert.equal(await main(['resume', '--verify-base'], w.ctx), EXIT.refused, 'a green base has nothing to run again');
});

test('verify red on the base while the run watches: it tries again by itself and says so once, and once more when every try is used', async (t) => {
  const worse = join(tempDir(t), 'worse');
  const w = await makeWorld(t, { profile: profileText(`commands:\n  verify: "if test -e ${worse}; then exit 2; else exit 1; fi"`) });
  let pauses = 0;
  const r = await w.run(undefined, {
    once: false,
    sleep: async (ms) => {
      w.clock.t += ms;
      if (ms !== 120_000) return;
      pauses += 1;
      // The second try ends in another way than the first: still the same notice, not a new one.
      if (pauses === 1) writeFileSync(worse, '');
    },
    stopWatching: () => pauses >= 18,
  });
  assert.equal(r.end, 'base_red');
  assert.equal(readBaseVerify(w.r)?.tries, 3);
  const said = w.channel.notices.filter((n) => n.waiting?.for === 'base');
  assert.deepEqual(said.map((n) => n.waiting), [{ for: 'base', base: 'main', tries: 1, then: 'again' }, { for: 'base', base: 'main', tries: 3, then: 'commit' }]);
  assert.match(said[0]?.line ?? '', /^verify is red on origin\/main at [0-9a-f]{7}; no FR starts, and egon runs verify again by itself$/);
  assert.match(said[0]?.next ?? '', /^nothing to do yet: egon tries the same commit again; a new commit on main is checked at once$/);
  assert.match(said[1]?.line ?? '', /^verify stayed red on origin\/main at [0-9a-f]{7} in 3 tries \(verify: exit code 2\); no FR starts$/);
  const events = readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8');
  assert.match(events, /red \(verify: exit code 1\), try 1 of 3"[^]*red \(verify: exit code 2\), try 2 of 3"[^]*red \(verify: exit code 2\), try 3 of 3"/);
  assert.equal(w.sessions.length, 0);
});

test('verify red on the base from the state of the machine: green at the second try on the same commit, and the FR starts', async (t) => {
  const flag = join(tempDir(t), 'down');
  writeFileSync(flag, '');
  const w = await makeWorld(t, { profile: profileText(`commands:\n  verify: "test ! -e ${flag}"`) });
  assert.equal((await w.run()).end, 'base_red');
  rmSync(flag);
  w.clock.t += 2 * 60_000;
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual({ ok: readBaseVerify(w.r)?.ok, tries: readBaseVerify(w.r)?.tries }, { ok: true, tries: 2 });
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  const events = readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8');
  assert.match(events, /"event":"base-verify","detail":"[0-9a-f]{7}: red \(verify: exit code 1\), try 1 of 3"/);
  assert.match(events, /"event":"base-verify","detail":"[0-9a-f]{7}: green \(verify: exit code 0\), try 2 of 3"/);
});

test('a build session the run lost is resumed with the fixed text; review starts anew', async (t) => {
  const w = await makeWorld(t);
  w.script = async (s) => {
    if (s.kind === 'build') throw new Error('the machine went to sleep');
    if (s.kind === 'resume') {
      assert.equal(s.prompt, INTERRUPTED);
      await w.build(s.cwd);
      return { status: 'done', summary: 'a' };
    }
    return REVIEW_CLEAN;
  };
  await assert.rejects(w.run(), /the machine went to sleep/);
  assert.equal(readFrState(w.r, '0001')?.sessions[0]?.endedAt, undefined);
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'resume', 'review']);
  assert.equal(w.sessions[1]?.sessionId, w.sessions[0]?.sessionId);
});

const TWO = {
  'docs/features/ready/0001-a-small-feature.md': frText(),
  'docs/features/ready/0002-another-feature.md': frText({ id: '0002' }).replace('title: A small feature', 'title: Another feature'),
};

test('pick: with two to take, the pick session chooses; its reason goes into the PR', async (t) => {
  const w = await makeWorld(t, { frs: TWO });
  w.script = async (s) => {
    if (s.kind === 'pick') {
      assert.equal(s.prompt, '/egon:pick');
      return { status: 'done', id: '0002', reason: 'It unblocks the most.' };
    }
    if (s.kind === 'review') return REVIEW_CLEAN;
    const id = /([0-9]{4})$/.exec(s.prompt)?.[1] ?? '';
    await w.build(s.cwd, { [`src/${id}.ts`]: 'export {};\n', 'src/a.ts': `export const a = '${id}';\n` }, { [`src/${id}.test.ts`]: 'T1 T2\n' });
    return { status: 'done', summary: id };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['pick', 'build', 'review', 'build', 'review']);
  assert.match(w.fake.prs[0]?.body ?? '', /Feature request 0002[\s\S]*## Why this FR\n\n> It unblocks the most\./);
  assert.match(w.fake.prs[1]?.body ?? '', /Feature request 0001[\s\S]*It was the only FR that could be taken\./);
  // What the build session said it built goes into the PR (ADR-011 §2.4).
  assert.match(w.fake.prs[0]?.body ?? '', /## How it was built\n\n\*\*Build\*\*\n\n> 0002\n/);
  assert.deepEqual(readFrState(w.r, '0002')?.built, [{ round: 0, summary: '0002' }]);
  // The pick session counts for the FR it chose, in the run state and in the PR.
  assert.deepEqual(readFrState(w.r, '0002')?.sessions.map((s) => s.kind), ['pick', 'build', 'review']);
  assert.match(w.fake.prs[0]?.body ?? '', /## Sessions\n\n\| Session \| Round \| Seconds \| Input \| Cache read \| Cache write \| Output \| USD  \|\n[\s\S]*\| pick    \| 0     \|/);
});

test('pick: a choice outside the candidates is refused', async (t) => {
  const w = await makeWorld(t, { frs: TWO });
  w.script = async () => ({ status: 'done', id: '0007', reason: 'mine' });
  const r = await w.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /pick chose 0007, which is not among 0001, 0002/);
});

test('post_merge red: halt; after resume the run finishes the FR without checking again', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\n  post_merge: "exit 1"`) });
  const r = await w.run();
  assert.equal(r.end, 'halted');
  assert.match(r.message, /stop condition 9/);
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
  assert.equal((await w.run()).end, 'refused');
  assert.equal(await main(['resume'], w.ctx), EXIT.ok);
  assert.equal((await w.run()).end, 'idle');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(state?.commands.filter((c) => c.name === 'post_merge').length, 1);
});

test('a build that changes the agent configuration is stop 6', async (t) => {
  const w = await makeWorld(t);
  w.script = async (s) => {
    await w.build(s.cwd, { 'src/a.ts': 'export const a = 1;\n', 'CLAUDE.md': 'be bold\n' });
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run()).end, 'idle');
  const blocked = await w.fake.git.out(['show', 'main:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
  assert.match(blocked, /Stop condition 6:[\s\S]*CLAUDE\.md \(tracked, A\)/);
});

test('status: lock, halt, verify on the base, and what an FR waits for', async (t) => {
  const { w } = await waitingForOwner(t);
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  // The local page shows the branch verify ran on.
  assert.equal(readBaseVerify(w.r)?.base, 'main');
  assert.match(out, /^lock: free\nhalt: none\nverify on the base: [0-9a-f]{7} green\nFR 0001: review \/ waiting_approval, fix round 0, PR #1 https:\/\/github\.test\/o\/r\/pull\/1\n {2}next: approve the pull request \(https:\/\/github\.test\/o\/r\/pull\/1\); egon run goes on after it\n {2}last session: review /);
});

test('the run command: refused while halted, and never from inside a session', async (t) => {
  const w = await makeWorld(t);
  setHalt(w.r, { fr: '0000', reason: 'red', at: 'then' });
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['run'], ctx), EXIT.refused);
  assert.match(ctx.captured.stdout.join('\n'), /run ended: refused: the queue has been halted/);
  const inside = testCtx({ cwd: w.repo.work, env: { ...w.repo.env, EGON_SESSION: 'build' } });
  assert.equal(await main(['run'], inside), EXIT.refused);
});

test('an FR merged once and back in ready/ starts afresh; its old run state is moved aside', async (t) => {
  const w = await makeWorld(t);
  assert.equal((await w.run()).end, 'idle');
  // A person puts the FR back into ready/ (the sandbox's reset does that).
  await w.pushToBase({ 'docs/features/ready/0001-a-small-feature.md': frText(), 'src/a.ts': '' }, 'chore: back to ready');
  await w.repo.git.out(['rm', '--quiet', 'docs/features/done/0001-a-small-feature.md', 'src/a.ts', 'src/a.test.ts'], { cwd: w.repo.work });
  await w.repo.commit('chore: reset');
  await w.repo.push();
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.fake.prs[1]?.state, 'MERGED');
  assert.ok(readdirSync(join(w.r.stateDir, 'fr')).includes('0001-done-1'));
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(readFrState(w.r, '0001')?.fixRound, 0);
});

// Watching (Boris, 2026-12-02): where a run used to end with nothing to do, it waits and looks
// again every watchSeconds; halt, Failed and refusals still end it. Ctrl-C for a person,
// stopWatching here.
test('watch: merge manual waits for the merge, says so once, then finishes and waits again', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  let pauses = 0;
  const seen: (string | undefined)[] = [];
  const r = await w.run(undefined, {
    once: false,
    sleep: async (ms) => {
      w.clock.t += ms;
      if (ms !== 120_000) return;
      pauses += 1;
      seen.push(readWatch(w.r)?.end);
      if (pauses === 2) await w.mergeByHand(1);
    },
    stopWatching: () => pauses >= 4,
  });
  assert.equal(r.end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.deepEqual(seen, ['waiting_approval', 'waiting_approval', 'idle', 'idle']);
  assert.equal(readWatch(w.r), undefined, 'gone once the run goes on or ends');
  const events = w.channel.events();
  assert.equal(events.filter((e) => e === 'waiting_approval').length, 1, 'said once, though run looked twice');
  assert.equal(events.filter((e) => e === 'info').length, 1);
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  // Watching, nobody restarts the run (egon.works, 2026-12-02).
  const waiting = w.channel.notices.find((n) => n.event === 'waiting_approval')?.next ?? '';
  assert.match(waiting, /egon is watching and continues after the merge$/);
  assert.doesNotMatch(waiting, /start egon run again/);
});

test('watch: Look again now ends the pause at once, and the run looks again (FR 0007)', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  const look = new LookAgain();
  let pauses = 0;
  let byButton = false;
  const r = await w.run(undefined, {
    once: false,
    look,
    sleep: async (ms, signal) => {
      w.clock.t += ms;
      if (ms !== 120_000) return;
      pauses += 1;
      if (pauses !== 1) return;
      // The person merges and presses the button: the pause ends without its two minutes.
      await w.mergeByHand(1);
      setImmediate(() => look.request(Date.now()));
      await new Promise<void>((resolve) => {
        const fallback = setTimeout(resolve, 5_000);
        signal?.addEventListener('abort', () => {
          byButton = true;
          clearTimeout(fallback);
          resolve();
        }, { once: true });
      });
    },
    stopWatching: () => pauses >= 2,
  });
  assert.ok(byButton, 'the button ended the pause');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete', 'the look after it finished the merged FR');
  assert.equal(r.end, 'idle');
});

test('watch: with nothing to take, run waits and takes an FR that reaches ready/ meanwhile', async (t) => {
  const w = await makeWorld(t, { frs: {} });
  let pauses = 0;
  const r = await w.run(undefined, {
    once: false,
    sleep: async (ms) => {
      w.clock.t += ms;
      if (ms !== 120_000) return;
      pauses += 1;
      if (pauses === 1) await w.pushToBase({ 'docs/features/ready/0001-a-small-feature.md': frText() }, 'docs: 0001 to ready');
    },
    stopWatching: () => pauses >= 3,
  });
  assert.equal(r.end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  const nothing = w.channel.notices.filter((n) => n.event === 'info' && n.line === 'nothing to take');
  assert.equal(nothing.length, 2, 'before the FR, and again after the merge; not on the look that changed nothing');
  assert.equal(nothing[0]?.next, 'move an FR to ready/; egon is watching and takes it within a few minutes');
});

test('watch: a halt still ends the run; --once and watch: false end where watching would wait', async (t) => {
  const w = await makeWorld(t, { frs: {} });
  setHalt(w.r, { fr: '0001', reason: 'post_merge red', at: '2026-12-01T09:00:00Z' });
  assert.equal((await w.run(undefined, { once: false, stopWatching: () => true })).end, 'refused');

  const idle = await makeWorld(t, { frs: {} });
  idle.repo.write({ '.claude/egon.local.md': '---\nwatch: false\n---\n' });
  let slept = 0;
  const r = await idle.run(undefined, { once: false, sleep: async () => void (slept += 1) });
  assert.equal(r.end, 'idle');
  assert.equal(slept, 0, 'watch: false in egon.local.md: no wait');
});

test('an FR egon refuses is named once while it takes the others, not only when nothing is left', async (t) => {
  const w = await makeWorld(t, {
    frs: {
      'docs/features/ready/0001-a-small-feature.md': frText(),
      'docs/features/ready/0002-a-page.md': frText({ id: '0002', frontmatter: 'design:\n  - "a page like the others"' }),
    },
  });
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  // First, before 0001 is taken; then, with nothing left, in the idle line as before.
  assert.deepEqual(w.channel.notices[0], { event: 'info', line: 'not taken: 0002 (design must be true, or left out (ADR-007 §2.3))', next: 'fix the FR and merge the fix; egon validate shows why' });
  assert.deepEqual(w.channel.events(), ['info', 'started', 'merged', 'info']);
  assert.match(w.channel.notices.at(-1)?.line ?? '', /^nothing to take; not taken: 0002/);
});

test('an FR in ready/ that egon does not take is named with why, not hidden behind nothing to take', async (t) => {
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0002-a-page.md': frText({ id: '0002', frontmatter: 'design:\n  - "a page like the others"' }) } });
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.equal(r.message, 'nothing to take; not taken: 0002 (design must be true, or left out (ADR-007 §2.3))');
  assert.equal(w.channel.notices.at(-1)?.next, 'fix the FR and merge the fix; egon validate shows why');
});

// FR 0034: a state that waits for a person is said again every notify_repeat minutes.

const MANUAL = profileText(`${VERIFY}\nmerge: manual`);
const LOOK_MS = 120_000;

/** The attended settings with `notify_repeat`. */
function repeatEvery(w: World, minutes: number): void {
  w.repo.write({ '.claude/egon.local.md': `---\nnotify_repeat: ${minutes}\n---\n` });
}

/** Watches until the run has looked every two minutes for `minutes`; `after` runs in the pause that ends at that minute. */
async function lookFor(w: World, minutes: number, after: (minute: number) => Promise<void> | void = () => undefined) {
  let pauses = 0;
  return w.run(undefined, {
    once: false,
    sleep: async (ms) => {
      w.clock.t += ms;
      if (ms !== LOOK_MS) return;
      pauses += 1;
      await after(pauses * 2);
    },
    // The look at `minutes` still happens: the watch ends in the pause behind it.
    stopWatching: () => pauses * 2 > minutes,
  });
}

const ofKind = (w: World, event: Notice['event']) => w.channel.notices.filter((n) => n.event === event);
/** When each notice of the kind was recorded, as the run's events have it. */
const recorded = (w: World, event: Notice['event']) => readEvents(w.r).filter((e) => e.event === `notice:${event}`);

test('FR 0034 R1.1: an FR that waits for a merge is said again after notify_repeat minutes, as a repeat', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  repeatEvery(w, 60);
  assert.equal((await lookFor(w, 62)).end, 'waiting_approval');
  const [first, second, ...more] = ofKind(w, 'waiting_approval');
  assert.ok(first && second);
  assert.equal(more.length, 0);
  assert.equal(second.fr, '0001');
  assert.equal(first.since, undefined);
  const at = recorded(w, 'waiting_approval')[0]?.at ?? '?';
  assert.equal(second.since, at);
  assert.ok(second.line.includes(first.line) && second.line.includes(at), second.line);
  assert.equal(second.next, first.next);
  assert.ok(first.link);
  assert.equal(second.link, first.link);
});

test('FR 0034 R1.2: before notify_repeat minutes have passed, the state is said once', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  repeatEvery(w, 60);
  await lookFor(w, 58);
  assert.equal(ofKind(w, 'waiting_approval').length, 1);
});

test('FR 0034 R1.3: it is said again and again, each time with the time of the first', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  repeatEvery(w, 60);
  await lookFor(w, 122);
  const at = recorded(w, 'waiting_approval')[0]?.at;
  assert.ok(at);
  const said = ofKind(w, 'waiting_approval');
  assert.deepEqual(said.map((n) => n.since), [undefined, at, at]);
  // The words come once, not on top of the repeat before.
  assert.equal(said[2]?.line, said[1]?.line);
});

test('FR 0034 R1.4: once the pull request is merged, nothing is said again', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  repeatEvery(w, 60);
  const r = await lookFor(w, 126, async (minute) => {
    if (minute !== 62) return;
    assert.equal(ofKind(w, 'waiting_approval').length, 2, 'the first repeat is out');
    await w.mergeByHand(1);
  });
  assert.equal(r.end, 'idle');
  assert.equal(ofKind(w, 'waiting_approval').length, 2);
  const merged = ofKind(w, 'merged');
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.since, undefined);
});

test('FR 0034 R1.5: notify_repeat of the local settings sets the minutes', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  repeatEvery(w, 10);
  await lookFor(w, 12);
  assert.equal(ofKind(w, 'waiting_approval').length, 2);
});

test('FR 0034 R1.6: a stop is said once, its blocking pull request that waits is said again', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  repeatEvery(w, 60);
  w.script = async () => ({ status: 'stop', stop: { condition: '4', evidence: 'needs left-pad', needed: 'Name it in new_dependencies.' } });
  await lookFor(w, 62);
  assert.equal(ofKind(w, 'stopped').length, 1);
  const said = ofKind(w, 'waiting_approval');
  assert.deepEqual(said.map((n) => n.fr), ['0001', '0001']);
  assert.deepEqual(said.map((n) => n.since), [undefined, recorded(w, 'waiting_approval')[0]?.at]);
});

test('FR 0034 R1.7: the record of a repeat has since when', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  repeatEvery(w, 60);
  await lookFor(w, 62);
  const notices = readEvents(w.r).filter((e) => e.event.startsWith('notice:'));
  const last = notices.at(-1) as (typeof notices)[number] & { readonly since?: string };
  assert.equal(last.event, 'notice:waiting_approval');
  assert.equal(last.since, recorded(w, 'waiting_approval')[0]?.at);
  assert.notEqual(last.since, last.at);
});

test('FR 0034 R1.8: a run with --once says it once and ends', async (t) => {
  const w = await makeWorld(t, { profile: MANUAL });
  repeatEvery(w, 60);
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.equal(ofKind(w, 'waiting_approval').length, 1);
});

test('FR 0034 R1: another line is a new notice, said at once, and the minutes count from it', async (t) => {
  const w = await makeWorld(t);
  repeatEvery(w, 60);
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  await lookFor(w, 92, (minute) => {
    const pr = w.fake.prs[0];
    if (minute === 30 && pr) pr.reviewDecision = 'CHANGES_REQUESTED';
  });
  const said = ofKind(w, 'waiting_approval');
  assert.deepEqual(said.map((n) => n.since), [undefined, undefined, recorded(w, 'waiting_approval')[1]?.at]);
  assert.match(said[0]?.line ?? '', /a review by a code owner is pending/);
  assert.match(said[1]?.line ?? '', /a reviewer requested changes/);
  assert.match(said[2]?.line ?? '', /a reviewer requested changes/);
});

test('FR 0034 R2.4: attended, a halt is said once and ends the run', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\n  post_merge: "exit 1"`) });
  repeatEvery(w, 60);
  assert.equal((await lookFor(w, 62)).end, 'halted');
  assert.equal(ofKind(w, 'halted').length, 1);
});

test('FR 0034 R3.1: nothing to take is said once, however long the run looks', async (t) => {
  const w = await makeWorld(t, { frs: {} });
  repeatEvery(w, 60);
  assert.equal((await lookFor(w, 62)).end, 'idle');
  assert.deepEqual(w.channel.notices.map((n) => n.line), ['nothing to take']);
});

test('FR 0034 R3.2: a reservation left behind is named once, however long the run looks', async (t) => {
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0015-a-small-feature.md': frText({ id: '0015' }) } });
  repeatEvery(w, 60);
  const at = new Date(w.clock.t - 30 * 3_600_000).toISOString();
  const origin = { cwd: w.repo.origin };
  const base = (await w.fake.refSha('refs/heads/main')) ?? '';
  const tree = await w.fake.git.out(['rev-parse', `${base}^{tree}`], origin);
  const commit = await w.fake.git.out(['-c', 'user.name=someone', '-c', 'user.email=someone@example.invalid', 'commit-tree', tree, '-p', base, '-m', reservationMessage('0015', 'mona')], { ...origin, env: { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
  await w.fake.git.out(['update-ref', 'refs/heads/fr/0015', commit], origin);
  await lookFor(w, 62);
  assert.equal(w.channel.notices.filter((n) => n.left !== undefined).length, 1);
});

test('FR 0034 R3.3: a red base with every try used is not said again', async (t) => {
  const w = await makeWorld(t, { profile: profileText('commands:\n  verify: "exit 1"') });
  repeatEvery(w, 60);
  let usedUp = -1;
  // The third try comes 32 minutes after the first; 62 more minutes follow it.
  assert.equal((await lookFor(w, 102, (minute) => {
    if (minute === 40) usedUp = ofKind(w, 'waiting').length;
  })).end, 'base_red');
  assert.equal(readBaseVerify(w.r)?.tries, 3);
  assert.equal(usedUp, 2);
  assert.equal(ofKind(w, 'waiting').length, 2);
});

// --- FR 0043: a block that was cut off ------------------------------------------------------

const STOP4 = { condition: '4', evidence: 'needs left-pad', needed: 'Name it in new_dependencies.' };
const BLOCKED_FR = 'docs/features/blocked/0001-a-small-feature.md';
const blockedOnMain = (w: World) => w.fake.git.out(['show', `main:${BLOCKED_FR}`], { cwd: w.repo.origin });
const branchSha = async (w: World, branch: string) => (await w.repo.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: w.repo.work })).stdout.trim();

/** The build session commits and stops with condition 4; `cut` prepares what cuts its block off. */
async function stopped4(t: TestContext, cut: (w: World) => void): Promise<World> {
  const w = await makeWorld(t);
  w.script = async (s) => {
    await w.build(s.cwd);
    cut(w);
    return { status: 'stop', stop: STOP4 };
  };
  await assert.rejects(w.run());
  assert.notEqual(readFrState(w.r, '0001')?.status, 'blocked');
  assert.equal(readFrState(w.r, '0001')?.stopping?.condition, '4');
  return w;
}

test('FR 0043 R2.1: a stop a session reported, cut off at the fetch, is recorded and carried out by the next run without a session', async (t) => {
  let back = (): void => undefined;
  const w = await stopped4(t, (world) => {
    back = originAway(world.repo);
  });
  const { since, ...stop } = readFrState(w.r, '0001')?.stopping ?? { since: '' };
  assert.deepEqual(stop, STOP4);
  assert.ok(!Number.isNaN(Date.parse(since)));
  assert.equal(w.channel.events().includes('stopped'), false);
  back();
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.sessions.length, 1, 'no further session');
  assert.match(await blockedOnMain(w), /Stop condition 4: [\s\S]*> needs left-pad\n[\s\S]*> Name it in new_dependencies\.$/);
  assert.equal(w.channel.events().filter((e) => e === 'stopped').length, 1);
});

test('FR 0043 R2.2: a stop the core came to: stop 7 is carried out by the next run without a session and without verify', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  fix_rounds: 1`) });
  let back = (): void => undefined;
  let n = 0;
  w.script = async (s) => {
    n += 1;
    // Tests without the code they need: verify is red.
    await w.build(s.cwd, { 'src/b.ts': `export const b = ${n};\n` });
    if (n === 2) back = originAway(w.repo);
    return { status: 'done', summary: 'built b' };
  };
  await assert.rejects(w.run(), /git fetch origin failed/);
  const verifies = (path: string) => (JSON.parse(readFileSync(path, 'utf8')) as { commands: { name: string }[] }).commands.filter((c) => c.name === 'verify').length;
  const before = verifies(join(frStateDir(w.r, '0001'), 'state.json'));
  assert.ok(before >= 2);
  assert.equal(readFrState(w.r, '0001')?.stopping?.condition, '7');
  back();
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'build']);
  assert.equal(verifies(join(`${frStateDir(w.r, '0001')}-blocked-1`, 'state.json')), before);
  assert.match(await blockedOnMain(w), /Stop condition 7: [^\n]*\n\nEvidence:\n\n> After 1 fix round\(s\):\n/);
});

test('FR 0043 R3: a person deletes the folder of the try before plainly: the next look blocks the FR', async (t) => {
  let letThrough = (): void => undefined;
  const w = await stopped4(t, (world) => {
    letThrough = refuseBlockPush(world.repo);
  });
  letThrough();
  rmSync(join(w.r.worktreesDir, '0001-block'), { recursive: true });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.sessions.length, 1);
  assert.match(await blockedOnMain(w), /Stop condition 4: /);
});

test("FR 0050 R1.5: after a session's stop, cut off with the worktree made: the next run blocks the FR without a session or a question", async (t) => {
  let letThrough = (): void => undefined;
  const w = await stopped4(t, (world) => {
    letThrough = refuseBlockPush(world.repo);
  });
  letThrough();
  assert.ok(existsSync(join(w.r.worktreesDir, '0001-block')));
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.sessions.length, 1);
  assert.equal(w.channel.asked.length, 0);
  assert.deepEqual(w.fake.prs.map((p) => p.head), ['fr/0001-block']);
  assert.match(await blockedOnMain(w), /Stop condition 4: /);
  assert.equal(w.channel.events().filter((e) => e === 'stopped').length, 1);
});

/** Someone pushes onto the blocking branch: it is no longer at the commit the run state notes. Returns theirs. */
async function pushedByOther(w: World): Promise<string> {
  const tree = await w.fake.git.out(['rev-parse', 'fr/0001-block^{tree}'], { cwd: w.repo.origin });
  const theirs = await w.fake.git.out(['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit-tree', tree, '-p', 'fr/0001-block', '-m', 'docs: mine'], { cwd: w.repo.origin });
  await w.fake.git.out(['update-ref', 'refs/heads/fr/0001-block', theirs], { cwd: w.repo.origin });
  return theirs;
}

test('FR 0050 R2.1, R2.2: a branch of that name from elsewhere ends every look, without a session, until a person removes it', async (t) => {
  const w = await stopped4(t, (world) => {
    world.fake.failOn = (args) => args[3] === 'POST' && /\/pulls$/.test(args[4] ?? '');
  });
  w.fake.failOn = undefined;
  const theirs = await pushedByOther(w);
  const own = await branchSha(w, 'fr/0001');
  for (let look = 0; look < 2; look += 1) {
    await assert.rejects(w.run(), /fr\/0001-block .*a person needs to look at it and remove it/);
    assert.equal(await w.fake.refSha('refs/heads/fr/0001-block'), theirs);
    assert.equal(readFrState(w.r, '0001')?.stopping?.condition, '4');
    assert.equal(await branchSha(w, 'fr/0001'), own);
    assert.equal(w.fake.prs.length, 0);
  }
  await w.fake.git.out(['update-ref', '-d', 'refs/heads/fr/0001-block'], { cwd: w.repo.origin });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.sessions.length, 1);
  assert.equal(w.channel.asked.length, 0);
  assert.match(await blockedOnMain(w), /Stop condition 4: /);
});

/** FR 0001 is blocked with an open blocking PR, and the block was cut off before the FR's own was put away. */
async function notPutAway(t: TestContext): Promise<{ w: World; sha: string; worktree: string }> {
  let back = (): void => undefined;
  const w = await stopped4(t, (world) => {
    back = originAway(world.repo);
  });
  back();
  const frc = await openFr(w.ctx, '0001', w.r);
  const gh = new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);
  await assert.rejects(
    block(w.ctx, w.r, gh, frc.profile, frc.fr, STOP4, () => {
      throw new Error('cut off');
    }),
    /cut off/,
  );
  assert.equal(readFrState(w.r, '0001')?.status, 'blocked');
  assert.ok(existsSync(frc.worktree));
  const sha = await branchSha(w, 'fr/0001');
  assert.notEqual(sha, '');
  return { w, sha, worktree: frc.worktree };
}

test('FR 0043 R4.1: cut off before the work was put away: the next run puts it away, with the blocking PR still waiting', async (t) => {
  const { w, sha, worktree } = await notPutAway(t);
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'REVIEW_REQUIRED';
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.equal(existsSync(worktree), false);
  assert.equal(await branchSha(w, 'fr/0001-blocked-1'), sha);
  assert.equal(await branchSha(w, 'fr/0001'), '');
  assert.equal(readBlockState(w.r, '0001')?.keptBranch, 'fr/0001-blocked-1');
});

test('FR 0043 R4.3: merged before the work was put away: the run finishes the block with the work kept under one number', async (t) => {
  const { w, sha } = await notPutAway(t);
  await w.mergeByHand(1);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(await branchSha(w, 'fr/0001'), '');
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined);
  assert.equal(await branchSha(w, 'fr/0001-blocked-1'), sha);
  assert.equal(readFrState(w.r, '0001'), undefined);
  assert.ok(existsSync(`${frStateDir(w.r, '0001')}-blocked-1`));
});

/** The block of FR 0001 was cut between its two last writes: block.json is there, and the run state does not say `blocked`. */
async function lastWriteCut(t: TestContext): Promise<{ w: World; sha: string; worktree: string }> {
  const cut = await notPutAway(t);
  const b = readBlockState(cut.w.r, '0001');
  assert.ok(b);
  updateFrState(cut.w.r, '0001', ({ stop: _stop, failure: _failure, ...s }) => ({ ...s, status: 'running', stopping: { ...STOP4, since: cut.w.ctx.now().toISOString(), sha: b.sha } }), cut.w.ctx.now());
  return cut;
}

test('FR 0050 R1.4: cut between the last two writes: the next run takes its own blocking PR up, says it once and puts the work away', async (t) => {
  const { w, sha, worktree } = await lastWriteCut(t);
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'REVIEW_REQUIRED';
  for (let run = 0; run < 2; run += 1) {
    assert.equal((await w.run()).end, 'waiting_approval');
    assert.equal(w.fake.prs.length, 1);
    const state = readFrState(w.r, '0001');
    assert.equal(state?.status, 'blocked');
    assert.equal(state?.stop?.pr.number, 1);
    assert.equal(state?.stopping, undefined);
    assert.equal(w.channel.events().filter((e) => e === 'stopped').length, 1);
    assert.equal(existsSync(worktree), false);
    assert.equal(await branchSha(w, 'fr/0001-blocked-1'), sha);
  }
  assert.equal(w.sessions.length, 1);
});

test('FR 0050: cut between the last two writes, and a person closed or merged the blocking PR since: their decision counts', async (t) => {
  const closed = await lastWriteCut(t);
  const pr = closed.w.fake.prs[0];
  assert.ok(pr);
  pr.state = 'CLOSED';
  assert.equal((await closed.w.run()).end, 'closed');
  assert.match(closed.w.channel.notices.at(-1)?.next ?? '', /--rebuild .*--block/);
  assert.equal(closed.w.fake.prs.length, 1, 'no second blocking PR');

  const merged = await lastWriteCut(t);
  await merged.w.mergeByHand(1);
  assert.equal((await merged.w.run()).end, 'idle');
  assert.equal(readFrState(merged.w.r, '0001'), undefined);
  assert.equal(await branchSha(merged.w, 'fr/0001-blocked-1'), merged.sha);
});

test("FR 0050 R2: cut between the last two writes, then a person's --block cut off too: the FR's own stays until the run state says blocked", async (t) => {
  const { w, sha, worktree } = await lastWriteCut(t);
  const first = w.fake.prs[0];
  assert.ok(first);
  first.state = 'CLOSED';
  w.fake.failOn = (args) => args[3] === 'POST' && /\/pulls$/.test(args[4] ?? '');
  await assert.rejects(decideClosed(w.ctx, w.r, '0001', 'block', new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined)), /injected failure/);
  w.fake.failOn = undefined;
  const theirs = await pushedByOther(w);
  for (let look = 0; look < 2; look += 1) {
    await assert.rejects(w.run(), /fr\/0001-block .*a person needs to look at it and remove it/);
    assert.equal(readFrState(w.r, '0001')?.status, 'running');
    assert.match(readFrState(w.r, '0001')?.stopping?.evidence ?? '', /^The blocking PR #1 was closed without a merge/);
    assert.ok(existsSync(worktree));
    assert.equal(await branchSha(w, 'fr/0001'), sha);
    assert.equal(await branchSha(w, 'fr/0001-blocked-1'), '');
    assert.equal(await w.fake.refSha('refs/heads/fr/0001-block'), theirs);
  }
  await w.fake.git.out(['update-ref', '-d', 'refs/heads/fr/0001-block'], { cwd: w.repo.origin });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.sessions.length, 1);
  assert.equal(w.fake.prs.length, 2);
  assert.equal(await branchSha(w, 'fr/0001-blocked-1'), sha);
  assert.match(await blockedOnMain(w), /Stop condition 4: [\s\S]*> The blocking PR #1 was closed without a merge/);
});
