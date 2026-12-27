// GitHub part 3: blocking an FR, before and after publishing; merge and clean-up.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { EXIT, UsageError } from '../core/errors.ts';
import { readyFrAt } from '../core/frctx.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { queueView } from '../core/queue.ts';
import { locateRepo, remoteFrBranches } from '../core/repo.ts';
import { reservationMessage } from '../core/reservation.ts';
import { decideClosed } from '../core/commands/resume.ts';
import { loadFrSet } from '../core/store.ts';
import { setHalt } from '../core/runstate.ts';
import { frStateDir, readFrState, updateFrState } from '../core/state.ts';
import { block, blockedSection, finishBlock, putAway, readBlockState } from '../core/steps/block.ts';
import { mergeGate } from '../core/steps/gate.ts';
import { merge } from '../core/steps/merge.ts';
import { reserve } from '../core/steps/reserve.ts';
import { testCtx } from './helpers/ctx.ts';
import { readEvents } from './helpers/events.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo, originAway } from './helpers/repo.ts';

const PROFILE = profileText('commands:\n  setup: "true"\n  verify: "true"');
const READY = 'docs/features/ready/0001-a-small-feature.md';
const BLOCKED = 'docs/features/blocked/0001-a-small-feature.md';
const reason = { condition: '1', evidence: 'T2 says "fast";\n## not a heading\nhow fast?', needed: 'Say how fast in T2.' };

async function started(t: TestContext) {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': PROFILE, [READY]: frText() });
  await repo.commit('docs: profile and FR');
  await repo.push();
  appendFileSync(join(repo.work, '.git', 'info', 'exclude'), '.egon/\n');
  const fake = new FakeGitHub(repo.origin, repo.env);
  fake.protection = { protected: true, requiredChecks: ['quality'] };
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const profile = parseProfile(PROFILE);
  const res = await reserve(ctx, r, gh, profile, '0001');
  assert.ok(res.reserved);
  await repo.git.out(['commit', '--quiet', '--allow-empty', '-m', 'test: add tests'], { cwd: res.frc.worktree });
  return { repo, fake, ctx, r, gh, profile, fr: res.frc.fr, worktree: res.frc.worktree };
}

test('the Blocked section: condition, quoted evidence, what it takes; unknown conditions refused', () => {
  const text = blockedSection(reason);
  assert.equal(
    text,
    '## Blocked\n\nStop condition 1: the FR is ambiguous, and a question does not resolve it.\n\nEvidence:\n\n> T2 says "fast";\n> ## not a heading\n> how fast?\n\nTo continue:\n\n> Say how fast in T2.\n',
  );
  assert.match(blockedSection({ ...reason, condition: 'fr-3' }), /Stop condition fr-3: stop condition 3 of the FR\./);
  assert.throws(() => blockedSection({ ...reason, condition: '9' }), UsageError);
  assert.match(blockedSection({ ...reason, condition: '12' }), /Stop condition 12: a person chose to block the FR: a check stayed red that egon could neither explain nor fix, or its pull request was closed without a merge\./);
  assert.throws(() => blockedSection({ ...reason, condition: '13' }), UsageError);
});

test('block before the first push: the reservation stays until the block is merged, work kept, blocking PR changes only the FR', async (t) => {
  const w = await started(t);
  const reserved = readFrState(w.r, '0001')?.reservation?.sha;
  const r = await block(w.ctx, w.r, w.gh, w.profile, w.fr, reason);

  // FR 0025, R1.1: the FR lies in ready/ until the blocking PR is merged, and its reservation is
  // all that keeps another instance from taking it.
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), reserved);
  assert.deepEqual(queueView(await loadFrSet(w.ctx, w.r, 'origin/main', w.profile), await remoteFrBranches(w.ctx, w.r)).eligible, []);
  assert.equal(r.keptBranch, 'fr/0001-blocked-1');
  assert.ok(await w.repo.git.ok(['rev-parse', '--verify', 'refs/heads/fr/0001-blocked-1'], { cwd: w.repo.work }));
  assert.equal(existsSync(w.worktree), false);
  assert.equal(readFrState(w.r, '0001')?.status, 'blocked');
  // FR 0001, R1.1: the stop for the card of the local page, with the blocking PR.
  assert.deepEqual(readFrState(w.r, '0001')?.stop, { condition: '1', needed: 'Say how fast in T2.', pr: { number: r.pr.number, url: r.pr.url } });

  const pr = w.fake.prs[0];
  assert.equal(pr?.title, 'chore(fr): block 0001');
  assert.equal(pr?.head, 'fr/0001-block');
  const files = await w.repo.git.out(['show', '--name-status', '--no-renames', '--format=', r.sha], { cwd: w.repo.work });
  assert.equal(files, `A\t${BLOCKED}\nD\t${READY}`);
  const content = await w.repo.git.out(['show', `${r.sha}:${BLOCKED}`], { cwd: w.repo.work });
  assert.equal(`${content}\n`, `${frText()}\n${blockedSection(reason)}`);

  // Gate for a blocking PR, merge, clean-up.
  w.fake.checks.set(r.sha, [{ name: 'quality' }]);
  const fr = await readyFrAt(w.ctx, w.r, 'origin/main', w.profile, '0001');
  const input = { kind: 'blocking' as const, number: r.pr.number, head: r.sha, fr, profile: w.profile };
  assert.equal((await mergeGate(w.ctx, w.r, w.gh, { ...input, requiredChecks: ['quality'] })).verdict, 'ok');
  const outcome = await merge(w.ctx, w.r, w.gh, input, 'Blocks feature request 0001 (stop condition 1).');
  assert.ok(outcome.merged);
  const onMain = await w.fake.git.out(['ls-tree', '-r', '--name-only', 'main', 'docs/features'], { cwd: w.repo.origin });
  assert.equal(onMain, BLOCKED);

  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), reserved, 'still reserved until the block is finished');
  await finishBlock(w.ctx, w.r, w.gh, '0001');
  assert.equal(existsSync(frStateDir(w.r, '0001')), false);
  assert.ok(existsSync(`${frStateDir(w.r, '0001')}-blocked-1`));
  assert.equal(await w.fake.refSha('refs/heads/fr/0001-block'), undefined);
  // R1.2: in blocked/ now, the reservation goes.
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined);
});

test('finishBlock leaves a fr/<id> that is someone else\'s by then, and finishes a block of an earlier release whose branch is gone (FR 0025, R1.3, R1.5)', async (t) => {
  const inOrigin = (w: Awaited<ReturnType<typeof started>>, args: string[]) => w.fake.git.out(args, { cwd: w.repo.origin });
  const theirs = await started(t);
  await block(theirs.ctx, theirs.r, theirs.gh, theirs.profile, theirs.fr, reason);
  // Deleted by a person, and reserved again by another instance.
  const main = await inOrigin(theirs, ['rev-parse', 'refs/heads/main']);
  const other = await inOrigin(theirs, ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit-tree', await inOrigin(theirs, ['rev-parse', `${main}^{tree}`]), '-p', main, '-m', reservationMessage('0001', 'mona')]);
  await inOrigin(theirs, ['update-ref', 'refs/heads/fr/0001', other]);
  await finishBlock(theirs.ctx, theirs.r, theirs.gh, '0001');
  assert.equal(await theirs.fake.refSha('refs/heads/fr/0001'), other);
  assert.ok(readEvents(theirs.r).some((e) => e.event === 'branch-left' && e.fr === '0001'));

  const gone = await started(t);
  await block(gone.ctx, gone.r, gone.gh, gone.profile, gone.fr, reason);
  await inOrigin(gone, ['update-ref', '-d', 'refs/heads/fr/0001']);
  await finishBlock(gone.ctx, gone.r, gone.gh, '0001');
  assert.ok(existsSync(`${frStateDir(gone.r, '0001')}-blocked-1`));
  assert.equal(readEvents(gone.r).some((e) => e.event === 'branch-left'), false);
});

test('block goes on when the folder of the FR is no worktree and holds files: the folder stays', async (t) => {
  // By then the PR is closed: a throw would leave it half done.
  const w = await started(t);
  await w.repo.git.out(['worktree', 'remove', '--force', w.worktree], { cwd: w.repo.work });
  mkdirSync(w.worktree, { recursive: true });
  writeFileSync(join(w.worktree, 'notes.md'), 'mine\n');
  const r = await block(w.ctx, w.r, w.gh, w.profile, w.fr, reason);
  assert.equal(readFrState(w.r, '0001')?.status, 'blocked');
  assert.equal(r.keptBranch, 'fr/0001-blocked-1');
  assert.equal(existsSync(join(w.worktree, 'notes.md')), true);
  assert.ok(readEvents(w.r).some((e) => e.event === 'worktree-kept' && /notes\.md/.test(e.detail ?? '')));
});

test('block with an open PR: closed with the reason as a comment', async (t) => {
  const w = await started(t);
  w.fake.prs.push({ number: 1, title: 'feat: x', body: '', head: 'fr/0001', base: 'main', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: '', mergeCommit: null, comments: [], reviewRequests: [], latestReviews: [], unknownViews: 0 });
  updateFrState(w.r, '0001', (s) => ({ ...s, pr: { number: 1, url: 'https://github.test/o/r/pull/1' } }));
  await block(w.ctx, w.r, w.gh, w.profile, w.fr, reason);
  assert.equal(w.fake.prs[0]?.state, 'CLOSED');
  assert.match(w.fake.prs[0]?.comments[0] ?? '', /^Blocked\.\n\n## Blocked\n\nStop condition 1/);
  assert.equal(readBlockState(w.r, '0001')?.pr.number, 2);
});

test('an invalid condition changes nothing', async (t) => {
  const w = await started(t);
  await assert.rejects(block(w.ctx, w.r, w.gh, w.profile, w.fr, { ...reason, condition: '9' }), UsageError);
  assert.ok(await w.fake.refSha('refs/heads/fr/0001'));
  assert.ok(existsSync(w.worktree));
});

test('the gate refuses a blocking PR that changes anything besides the FR', async (t) => {
  const w = await started(t);
  const r = await block(w.ctx, w.r, w.gh, w.profile, w.fr, reason);
  const tree = readBlockState(w.r, '0001')?.worktree ?? '';
  appendFileSync(join(tree, 'README.md'), 'more\n');
  await w.repo.git.out(['commit', '--quiet', '-am', 'docs: and more'], { cwd: tree });
  const head = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: tree });
  const fr = await readyFrAt(w.ctx, w.r, 'origin/main', w.profile, '0001');
  const gate = await mergeGate(w.ctx, w.r, w.gh, { kind: 'blocking', number: r.pr.number, head, fr, profile: w.profile, requiredChecks: [] });
  assert.equal(gate.verdict, 'refused');
  assert.match(gate.reasons.map((x) => x.message).join('\n'), /change nothing else; it changes A docs\/features\/blocked/);
  assert.ok(readFileSync(join(tree, BLOCKED)).length > 0);
});

test('reserve from the command line respects the halt and the queue', async (t) => {
  const w = await started(t);
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env, gh: w.fake.runner });
  assert.equal(await main(['reserve', '0001'], ctx), EXIT.refused);
  assert.match(ctx.captured.stderr.join(''), /FR 0001 is in progress; one at a time/);
  setHalt(w.r, { fr: '0000', reason: 'red on main', at: 'now' });
  const halted = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['reserve', '0001'], halted), EXIT.refused);
  // The halt in the line; the command that lifts it in the block "Your turn" after it.
  assert.match(halted.captured.stderr.join(''), /the queue has been halted since now \(FR 0000: red on main\)\n[^]*── Your turn[^]*\n {6}egon resume\n/);
});

test('a blocking PR closed without a merge, then --rebuild: the FR is released and its reservation goes (FR 0025, R1.4)', async (t) => {
  const w = await started(t);
  const r = await block(w.ctx, w.r, w.gh, w.profile, w.fr, reason);
  assert.ok(await w.fake.refSha('refs/heads/fr/0001'));
  const blocking = w.fake.prs.find((p) => p.number === r.pr.number);
  assert.ok(blocking);
  blocking.state = 'CLOSED';
  await decideClosed(w.ctx, w.r, '0001', 'rebuild', w.gh);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined);
  assert.equal(readFrState(w.r, '0001'), undefined);
});

// --- FR 0043: the FR's own is put away last ------------------------------------------------

type Started = Awaited<ReturnType<typeof started>>;

const OPEN_PR = { number: 1, title: 'feat: x', body: '', head: 'fr/0001', base: 'main', state: 'OPEN' as const, isDraft: false, mergeable: 'MERGEABLE' as const, reviewDecision: '' as const, mergeCommit: null, reviewRequests: [], latestReviews: [], unknownViews: 0 };

function withOpenPr(w: Started): void {
  w.fake.prs.push({ ...OPEN_PR, comments: [] });
  updateFrState(w.r, '0001', (s) => ({ ...s, pr: { number: 1, url: 'https://github.test/o/r/pull/1' } }));
}

const localSha = async (w: Started, branch: string) => (await w.repo.git.run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: w.repo.work })).stdout.trim();
const blockedComments = (w: Started) => (w.fake.prs[0]?.comments ?? []).filter((c) => c.startsWith('Blocked.'));

/** The FR's worktree on fr/0001 and the branch at its commit, and no kept branch. */
async function untouched(w: Started, sha: string): Promise<void> {
  const list = await w.repo.git.out(['worktree', 'list', '--porcelain'], { cwd: w.repo.work });
  assert.match(list, /branch refs\/heads\/fr\/0001\n/);
  assert.ok(existsSync(w.worktree));
  assert.equal(await localSha(w, 'fr/0001'), sha);
  assert.equal(await localSha(w, 'fr/0001-blocked-1'), '');
}

test('FR 0043 R1.1, R1.2: the fetch fails: nothing of the FR is touched; blocked again, there is one blocking PR and the work is kept', async (t) => {
  const w = await started(t);
  const sha = await localSha(w, 'fr/0001');
  const back = originAway(w.repo);
  await assert.rejects(block(w.ctx, w.r, w.gh, w.profile, w.fr, reason), /git fetch origin failed/);
  assert.equal(readFrState(w.r, '0001')?.status, 'running');
  await untouched(w, sha);
  assert.equal(w.fake.prs.length, 0);

  back();
  await block(w.ctx, w.r, w.gh, w.profile, w.fr, reason);
  assert.equal(readFrState(w.r, '0001')?.status, 'blocked');
  assert.deepEqual(w.fake.prs.map((p) => p.head), ['fr/0001-block']);
  assert.equal(await localSha(w, 'fr/0001-blocked-1'), sha);
});

test("FR 0043 R1.3: the blocking PR cannot be opened: the FR's PR, worktree and branch stay as they were", async (t) => {
  const w = await started(t);
  withOpenPr(w);
  const sha = await localSha(w, 'fr/0001');
  w.fake.failOn = (args) => args[3] === 'POST' && /\/pulls$/.test(args[4] ?? '');
  await assert.rejects(block(w.ctx, w.r, w.gh, w.profile, w.fr, reason), /injected failure/);
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
  assert.deepEqual(blockedComments(w), []);
  await untouched(w, sha);
  assert.equal(readFrState(w.r, '0001')?.status, 'running');
});

test('FR 0043 R1.4, R2.5: a block that goes through: blocked with the stop and the PR, no record left, the PR closed with one comment, the work kept', async (t) => {
  const w = await started(t);
  withOpenPr(w);
  const sha = await localSha(w, 'fr/0001');
  let during: unknown;
  w.fake.failOn = (args) => {
    if (args[3] === 'POST' && /\/pulls$/.test(args[4] ?? '')) during = readFrState(w.r, '0001')?.stopping;
    return false;
  };
  const r = await block(w.ctx, w.r, w.gh, w.profile, w.fr, reason);
  assert.deepEqual(during, { ...reason, since: w.ctx.now().toISOString() }, 'recorded before anything is carried out');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'blocked');
  assert.deepEqual(state?.stop, { condition: '1', needed: reason.needed, pr: r.pr });
  assert.equal(state !== undefined && 'stopping' in state, false);
  assert.equal(w.fake.prs[0]?.state, 'CLOSED');
  assert.equal(blockedComments(w).length, 1);
  assert.equal(existsSync(w.worktree), false);
  assert.equal(await localSha(w, 'fr/0001-blocked-1'), sha);
});

test('FR 0043 R2: another stop replaces the recorded one, the same one keeps its time; an unknown condition and a conversation leave no record', async (t) => {
  const w = await started(t);
  const back = originAway(w.repo);
  await assert.rejects(block(w.ctx, w.r, w.gh, w.profile, w.fr, { ...reason, condition: '9' }), UsageError);
  assert.equal(readFrState(w.r, '0001')?.stopping, undefined);
  const later = { ...w.ctx, now: () => new Date(w.ctx.now().getTime() + 60_000) };
  await assert.rejects(block(w.ctx, w.r, w.gh, w.profile, w.fr, reason));
  await assert.rejects(block(later, w.r, w.gh, w.profile, w.fr, reason));
  assert.deepEqual(readFrState(w.r, '0001')?.stopping, { ...reason, since: w.ctx.now().toISOString() });
  const other = { condition: '12', evidence: 'a person', needed: 'theirs' };
  await assert.rejects(block(later, w.r, w.gh, w.profile, w.fr, other));
  assert.deepEqual(readFrState(w.r, '0001')?.stopping, { ...other, since: later.now().toISOString() });

  updateFrState(w.r, '0001', ({ stopping: _gone, ...s }) => ({ ...s, conversation: { by: 'mona', at: 'now', path: READY } }));
  await assert.rejects(block(w.ctx, w.r, w.gh, w.profile, w.fr, reason));
  assert.equal(readFrState(w.r, '0001')?.stopping, undefined);
  back();
});

test('FR 0043 R4: cut off between the noted name and the rename, the branch gets that name; a worktree with changes stays, said once', async (t) => {
  const w = await started(t);
  const sha = await localSha(w, 'fr/0001');
  await assert.rejects(
    block(w.ctx, w.r, w.gh, w.profile, w.fr, reason, () => {
      throw new Error('cut off');
    }),
    /cut off/,
  );
  await untouched(w, sha);
  const file = join(frStateDir(w.r, '0001'), 'block.json');
  writeFileSync(file, JSON.stringify({ ...readBlockState(w.r, '0001'), keptBranch: 'fr/0001-blocked-3' }));
  writeFileSync(join(w.worktree, 'notes.md'), 'mine\n');
  assert.equal((await putAway(w.ctx, w.r, w.gh, '0001')).keptBranch, 'fr/0001-blocked-3');
  await putAway(w.ctx, w.r, w.gh, '0001');
  assert.equal(await localSha(w, 'fr/0001-blocked-3'), sha);
  assert.equal(await localSha(w, 'fr/0001'), '');
  assert.ok(existsSync(join(w.worktree, 'notes.md')));
  assert.equal(readEvents(w.r).filter((e) => e.event === 'worktree-kept').length, 1);
});

test("FR 0043: the FR's PR is merged by then: nothing is put away, and the block is not finished over it", async (t) => {
  const w = await started(t);
  withOpenPr(w);
  const sha = await localSha(w, 'fr/0001');
  await block(w.ctx, w.r, w.gh, w.profile, w.fr, reason, () => {
    const pr = w.fake.prs[0];
    assert.ok(pr);
    pr.state = 'MERGED';
  });
  await untouched(w, sha);
  assert.deepEqual(blockedComments(w), []);
  await assert.rejects(finishBlock(w.ctx, w.r, w.gh, '0001'), /PR #1 of FR 0001 is merged/);
  await untouched(w, sha);
  assert.ok(await w.fake.refSha('refs/heads/fr/0001'));
});
