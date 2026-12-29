// egon id and egon ready (Boris, 2026-12-02; ADR-003 §2.3): the next free ID for a new FR, and
// the pull request that moves an FR from draft/ or blocked/ to ready/, which a person merges.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sync } from '../core/commands/sync.ts';
import { draftChecks } from '../core/doctor.ts';
import { EXIT, Refused, UsageError } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { nextId, ready } from '../core/steps/ready.ts';
import { bringBack, readAside } from '../core/aside.ts';
import { movedDraftState, readMovedDrafts, settleMovedDrafts } from '../core/drafts.ts';
import { testCtx } from './helpers/ctx.ts';
import { withReadyBy, readFr } from '../core/fr.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

const REVIEW = '\n## Review record\n\nDecided in the conversation: the short form, because it is read on a phone.\n';

/** The text as egon ready lays it into ready/ for the person of these tests (FR 0026). */
const mine = (text: string) => withReadyBy(text, 'owner');

async function world(t: TestContext) {
  const repo = await makeRepo(t);
  repo.write({
    '.claude/egon.md': profileText(''),
    'docs/features/done/0001-a-small-feature.md': frText({ id: '0001' }).replace('## Owner checklist\n\nNone.\n', '## Owner checklist\n\nNone.\n\n## Implementation notes\n\nx\n'),
    'docs/features/draft/0002-a-small-feature.md': frText({ id: '0002' }),
    'docs/features/ready/.gitkeep': '',
  });
  await repo.commit('docs: profile and FRs');
  await repo.push();
  // A reservation of someone else on origin, and a draft only in this checkout.
  await repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/fr/0005'], { cwd: repo.work });
  const local = (name: string, text: string) => {
    mkdirSync(join(repo.work, 'docs', 'features', 'draft'), { recursive: true });
    writeFileSync(join(repo.work, 'docs', 'features', 'draft', name), text);
  };
  local('0003-a-small-feature.md', frText({ id: '0003', append: REVIEW }));
  const fake = new FakeGitHub(repo.origin, repo.env);
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const profile = parseProfile(profileText(''));
  return { repo, fake, ctx, r, gh, profile, local };
}

/** The draft of `id` lies in the checkout while its pull request is open: the person had it put back (FR 0056). */
const putBack = (w: Awaited<ReturnType<typeof world>>, id: string) => bringBack(w.ctx, w.r, async () => w.gh, id);

const show = (w: Awaited<ReturnType<typeof world>>, ref: string, path: string) => w.fake.git.run(['show', `${ref}:${path}`], { cwd: w.repo.origin });

test('egon id: one above every ID on the base, in this checkout and on the branches of origin', async (t) => {
  const w = await world(t);
  assert.equal(await nextId(w.ctx, w.r, w.profile), '0006');
  await w.repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/docs/fr-0009-ready'], { cwd: w.repo.work });
  assert.equal(await nextId(w.ctx, w.r, w.profile), '0010');
});

test('egon ready: a PR that moves the checkout\'s draft to ready/, without its review record; again it names that PR', async (t) => {
  const w = await world(t);
  const lines = (await ready(w.ctx, w.r, w.profile, w.gh, '0003')).join('\n');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  assert.equal(pr.title, 'docs(fr): 0003 to ready');
  assert.equal(pr.head, 'docs/fr-0003-ready');
  assert.match(pr.body, /A person merges this pull request; egon never does/);
  const moved = await show(w, 'refs/heads/docs/fr-0003-ready', 'docs/features/ready/0003-a-small-feature.md');
  assert.equal(moved.code, 0);
  // FR 0026, R2.1: and it says who moved it, as the last line of its front matter.
  assert.equal(moved.stdout, mine(frText({ id: '0003' })), 'the review record is gone, ready_by is set, nothing else changed');
  assert.match(moved.stdout, /\nready_by: owner\n---\n/);
  assert.match(lines, /opened https:\/\/github\.test\/o\/r\/pull\/1: FR 0003 to ready/);
  assert.doesNotMatch(lines, /draft/, 'FR 0056: nothing of the draft put aside');
  assert.equal(existsSync(join(w.r.worktreesDir, 'docs-fr-0003-ready')), false, 'no worktree left behind');

  assert.match((await ready(w.ctx, w.r, w.profile, w.gh, '0003')).join('\n'), /the PR for FR 0003 is open: https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.equal(w.fake.prs.length, 1);
  await putBack(w, '0003');
  assert.match((await ready(w.ctx, w.r, w.profile, w.gh, '0003')).join('\n'), /the draft in this checkout stays until the pull request is merged; egon removes it then, as long as it's unchanged \(docs\/features\/draft\/0003-a-small-feature\.md\)/);
});

test('egon ready: a draft on the base leaves draft/ in the same PR', async (t) => {
  const w = await world(t);
  await ready(w.ctx, w.r, w.profile, w.gh, '0002');
  assert.equal((await show(w, 'refs/heads/docs/fr-0002-ready', 'docs/features/ready/0002-a-small-feature.md')).code, 0);
  assert.notEqual((await show(w, 'refs/heads/docs/fr-0002-ready', 'docs/features/draft/0002-a-small-feature.md')).code, 0);
  assert.equal((await show(w, 'refs/heads/docs/fr-0002-ready', 'docs/features/ready/.gitkeep')).code, 0, 'the keeper stays');
});

const BLOCKED = '\n## Blocked\n\nStop condition 7: the fix loop is exhausted.\n';

/** FR 0006 blocked on the base, as a blocking PR leaves it. */
async function withBlocked(t: TestContext) {
  const w = await world(t);
  w.repo.write({ 'docs/features/blocked/0006-a-small-feature.md': frText({ id: '0006', append: BLOCKED }) });
  await w.repo.commit('chore(fr): block 0006');
  await w.repo.push();
  return w;
}

test('egon ready: a blocked FR a person moved to draft/ and edited goes back to ready/, without its Blocked section', async (t) => {
  const w = await withBlocked(t);
  // As with FR 0002 on egon.works: moved to draft/ in the checkout, the text revised.
  const revised = frText({ id: '0006', append: REVIEW }).replace('Input and expectation.', 'Input and the revised expectation.');
  w.local('0006-a-small-feature.md', revised);
  await ready(w.ctx, w.r, w.profile, w.gh, '0006');
  const branch = 'refs/heads/docs/fr-0006-ready';
  const moved = await show(w, branch, 'docs/features/ready/0006-a-small-feature.md');
  assert.equal(moved.stdout, mine(frText({ id: '0006' }).replace('Input and expectation.', 'Input and the revised expectation.')));
  assert.notEqual((await show(w, branch, 'docs/features/blocked/0006-a-small-feature.md')).code, 0, 'blocked/ is left in the same PR');
  assert.match(w.fake.prs[0]?.body ?? '', /from `docs\/features\/draft\/0006-a-small-feature\.md`/);
});

test('egon ready: a blocked FR edited where it lies goes back to ready/; its Blocked section stays behind', async (t) => {
  const w = await withBlocked(t);
  await ready(w.ctx, w.r, w.profile, w.gh, '0006');
  const branch = 'refs/heads/docs/fr-0006-ready';
  assert.equal((await show(w, branch, 'docs/features/ready/0006-a-small-feature.md')).stdout, mine(frText({ id: '0006' })));
  assert.notEqual((await show(w, branch, 'docs/features/blocked/0006-a-small-feature.md')).code, 0);
  assert.match(w.fake.prs[0]?.body ?? '', /Its Blocked section stays behind: in ready\/ the FR alone is the measure\. It leaves `docs\/features\/blocked\/0006-a-small-feature\.md` in the same pull request\./);
});

test('egon ready: the branch of an earlier ready PR still on origin is left as it is; the next name takes it, and again it names that PR (2026-12-10)', async (t) => {
  const w = await withBlocked(t);
  // The merged PR that once moved 0006 to ready/ left its branch, with a commit main does not have.
  const old = await w.repo.git.out(['commit-tree', 'HEAD^{tree}', '-m', 'docs(fr): 0006 to ready'], { cwd: w.repo.work });
  await w.repo.git.out(['push', '--quiet', 'origin', `${old}:refs/heads/docs/fr-0006-ready`], { cwd: w.repo.work });
  const lines = (await ready(w.ctx, w.r, w.profile, w.gh, '0006')).join('\n');
  assert.equal(w.fake.prs[0]?.head, 'docs/fr-0006-ready-2');
  assert.match(lines, /opened https:\/\/github\.test\/o\/r\/pull\/1: FR 0006 to ready/);
  assert.equal((await show(w, 'refs/heads/docs/fr-0006-ready-2', 'docs/features/ready/0006-a-small-feature.md')).stdout, mine(frText({ id: '0006' })));
  assert.equal((await w.fake.git.out(['rev-parse', 'refs/heads/docs/fr-0006-ready'], { cwd: w.repo.origin })), old, 'the old branch is untouched');
  assert.match((await ready(w.ctx, w.r, w.profile, w.gh, '0006')).join('\n'), /the PR for FR 0006 is open: https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.equal(w.fake.prs.length, 1);
});

test('egon ready: an FR that would not pass in ready/ is refused with what is wrong; no PR', async (t) => {
  const w = await world(t);
  w.local('0004-a-small-feature.md', frText({ id: '0004' }).replace(/## Stop conditions[\s\S]*?## Owner checklist/, '## Owner checklist'));
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0004'), (error: unknown) => error instanceof Refused && /FR 0004 would not pass in ready\/:[\s\S]*Stop conditions/.test(error.message));
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0001'), (error: unknown) => error instanceof Refused && /FR 0001 is neither a draft nor blocked: docs\/features\/done\//.test(error.message));
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0042'), (error: unknown) => error instanceof UsageError && /no FR 0042 in draft\/ or blocked\//.test(error.message));
  assert.equal(w.fake.prs.length, 0);
});

/** The ready PR of `id` merged: origin's main moves to its branch, and the checkout fetches. */
async function mergeReady(w: Awaited<ReturnType<typeof world>>, id: string) {
  await w.fake.git.run(['update-ref', 'refs/heads/main', `refs/heads/docs/fr-${id}-ready`], { cwd: w.repo.origin });
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
}

const DRAFT_0003 = 'docs/features/draft/0003-a-small-feature.md';

/** Commits what is staged (and `paths`), never the untracked draft, and pushes it to origin's main. */
async function commitOnly(w: Awaited<ReturnType<typeof world>>, message: string, ...paths: string[]) {
  if (paths.length > 0) await w.repo.git.out(['add', '--', ...paths], { cwd: w.repo.work });
  await w.repo.git.out(['commit', '--quiet', '-m', message], { cwd: w.repo.work });
  await w.repo.push();
}

test('a moved draft put back stays while its pull request is open, and goes once the base has it, unchanged (2026-12-06)', async (t) => {
  const w = await world(t);
  await ready(w.ctx, w.r, w.profile, w.gh, '0003');
  await putBack(w, '0003');
  assert.deepEqual(readMovedDrafts(w.r).map((d) => [d.id, d.path]), [['0003', DRAFT_0003]]);

  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), [], 'not merged yet: it stays');
  assert.ok(existsSync(join(w.repo.work, DRAFT_0003)));

  await mergeReady(w, '0003');
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), [
    `removed the draft of FR 0003 from this checkout (${DRAFT_0003}): its pull request put it on main as docs/features/ready/0003-a-small-feature.md`,
  ]);
  assert.equal(existsSync(join(w.repo.work, DRAFT_0003)), false);
  assert.deepEqual(readMovedDrafts(w.r), [], 'forgotten');
});

test('a moved draft changed since egon ready stays, and is named, never removed', async (t) => {
  const w = await world(t);
  await ready(w.ctx, w.r, w.profile, w.gh, '0003');
  await putBack(w, '0003');
  w.local('0003-a-small-feature.md', frText({ id: '0003', append: `${REVIEW}\nA thought added later.\n` }));
  await mergeReady(w, '0003');
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), []);
  assert.ok(existsSync(join(w.repo.work, DRAFT_0003)), "the person's changes stay");
  const state = await movedDraftState(w.ctx, w.r, w.profile);
  assert.deepEqual(state.changed.map((d) => [d.id, d.target]), [['0003', 'docs/features/ready/0003-a-small-feature.md']]);
  assert.deepEqual(state.removable, []);
});

test('the next egon ready removes a draft an earlier one moved, before it does its own', async (t) => {
  const w = await world(t);
  await ready(w.ctx, w.r, w.profile, w.gh, '0003');
  await putBack(w, '0003');
  await mergeReady(w, '0003');
  w.local('0004-a-small-feature.md', frText({ id: '0004' }));
  const lines = await ready(w.ctx, w.r, w.profile, w.gh, '0004');
  assert.match(lines[0] ?? '', /^removed the draft of FR 0003 from this checkout/);
  assert.equal(existsSync(join(w.repo.work, DRAFT_0003)), false);
  assert.deepEqual(readMovedDrafts(w.r), []);
  assert.deepEqual(readAside(w.r).map((a) => a.id), ['0004']);
});

test('a moved draft the person removed already is forgotten', async (t) => {
  const w = await world(t);
  await ready(w.ctx, w.r, w.profile, w.gh, '0003');
  await putBack(w, '0003');
  rmSync(join(w.repo.work, DRAFT_0003));
  await mergeReady(w, '0003');
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), []);
  assert.deepEqual(readMovedDrafts(w.r), []);
});

test('another FR with the same ID on the base removes nothing: only the merge of exactly this draft does', async (t) => {
  const w = await world(t);
  await ready(w.ctx, w.r, w.profile, w.gh, '0003');
  await putBack(w, '0003');
  // Someone else's FR 0003 lands while this pull request is still open: other text, same path.
  w.repo.write({ 'docs/features/ready/0003-a-small-feature.md': frText({ id: '0003', append: '\nAnother author.\n' }) });
  await commitOnly(w, 'docs(fr): another 0003', 'docs/features/ready/0003-a-small-feature.md');
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), []);
  assert.ok(existsSync(join(w.repo.work, DRAFT_0003)), 'the draft stays');
  assert.deepEqual((await movedDraftState(w.ctx, w.r, w.profile)).pending.map((d) => d.id), ['0003']);
});

test('a merged draft whose FR moved on to done/ since is still recognised and removed', async (t) => {
  const w = await world(t);
  await ready(w.ctx, w.r, w.profile, w.gh, '0003');
  await putBack(w, '0003');
  await mergeReady(w, '0003');
  // egon built it meanwhile: the FR left ready/ for done/, with notes.
  await w.repo.git.out(['pull', '--quiet', 'origin', 'main'], { cwd: w.repo.work });
  await w.repo.git.out(['mv', 'docs/features/ready/0003-a-small-feature.md', 'docs/features/done/0003-a-small-feature.md'], { cwd: w.repo.work });
  await commitOnly(w, 'docs(fr): 0003 done');
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  assert.equal((await settleMovedDrafts(w.ctx, w.r, w.profile)).length, 1);
  assert.equal(existsSync(join(w.repo.work, DRAFT_0003)), false);
});

// A blocked FR edited where it lies (2026-12-14): a change to a tracked file, which kept egon sync
// from following the base after its ready pull request was merged.
const BLOCKED_0006 = 'docs/features/blocked/0006-a-small-feature.md';
const READY_0006 = 'docs/features/ready/0006-a-small-feature.md';
const REVISED_0006 = frText({ id: '0006', append: BLOCKED }).replace('Input and expectation.', 'Input and the revised expectation.');

/** FR 0006 blocked on the base and in this checkout's commit, edited here without a commit. */
async function withEditedBlocked(t: TestContext) {
  const w = await withBlocked(t);
  writeFileSync(join(w.repo.work, BLOCKED_0006), REVISED_0006);
  const lines = (await ready(w.ctx, w.r, w.profile, w.gh, '0006')).join('\n');
  return { ...w, lines };
}

const syncOut = async (w: Awaited<ReturnType<typeof world>>) => {
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await sync.run(ctx, []), EXIT.ok);
  return ctx.captured.stdout.join('\n');
};

test('a blocked FR edited where it lies: once its ready PR is merged, egon sync puts back the committed version and fast-forwards', async (t) => {
  const w = await withEditedBlocked(t);
  assert.match(w.lines, /your edit of FR 0006 in this checkout stays until the pull request is merged; egon puts back the committed version then, as long as it's unchanged \(docs\/features\/blocked\/0006-a-small-feature\.md\)/);
  const [entry] = readMovedDrafts(w.r);
  assert.deepEqual([entry?.id, entry?.path, entry?.target, entry?.kind], ['0006', BLOCKED_0006, READY_0006, undefined], 'a plain entry, as an older egon reads it');
  // Again while the pull request is open, nothing changed here: the same record, the same line.
  assert.match((await ready(w.ctx, w.r, w.profile, w.gh, '0006')).join('\n'), /the PR for FR 0006 is open[\s\S]*your edit of FR 0006 in this checkout stays until the pull request is merged/);
  assert.deepEqual(readMovedDrafts(w.r).map((d) => d.sha256), [entry?.sha256]);

  await mergeReady(w, '0006');
  assert.deepEqual(
    (await draftChecks(w.ctx, w.r, w.profile)).map((c) => [c.detail, c.fix]),
    [[`FR 0006 is still modified in this checkout (${BLOCKED_0006}), and its pull request put your edit on main as ${READY_0006}; git pull refuses to overwrite it`, "egon doctor --fix puts back this checkout's committed version; git pull then brings the merged one"]],
  );
  const out = await syncOut(w);
  assert.match(out, new RegExp(`put back the committed version of FR 0006 in this checkout \\(${BLOCKED_0006}\\): its pull request put your edit on main as ${READY_0006}, and git pull brings it`));
  assert.match(out, /this checkout is at origin\/main now: 1 commit\(s\) brought in/);
  assert.equal(await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.repo.work }), await w.repo.git.out(['rev-parse', 'origin/main'], { cwd: w.repo.work }));
  assert.equal(existsSync(join(w.repo.work, BLOCKED_0006)), false, 'blocked/ left with the merge');
  assert.equal(readFileSync(join(w.repo.work, READY_0006), 'utf8'), mine(REVISED_0006.replace(BLOCKED, '')), 'the edit is in ready/, tracked');
  assert.equal(await w.repo.git.out(['status', '--porcelain', '--untracked-files=no'], { cwd: w.repo.work }), '');
  assert.deepEqual(readMovedDrafts(w.r), [], 'forgotten');
  assert.deepEqual(await draftChecks(w.ctx, w.r, w.profile), []);
});

test('a blocked FR changed again after egon ready stays the person\'s: egon sync stays where it is, and doctor names it', async (t) => {
  const w = await withEditedBlocked(t);
  const again = REVISED_0006.replace('the revised expectation', 'the revised expectation, once more');
  writeFileSync(join(w.repo.work, BLOCKED_0006), again);
  await mergeReady(w, '0006');
  const out = await syncOut(w);
  assert.doesNotMatch(out, /put back/);
  assert.match(out, /this checkout stays where it is: the checkout has uncommitted changes/);
  assert.match(out, /1 file\(s\) changed here since egon proposed them; they are yours, and egon doctor names them/);
  assert.equal(readFileSync(join(w.repo.work, BLOCKED_0006), 'utf8'), again, "the person's changes stay");
  assert.deepEqual(
    (await draftChecks(w.ctx, w.r, w.profile)).map((c) => [c.detail, c.fix]),
    [[`FR 0006 (${BLOCKED_0006}) has changed in this checkout since egon ready, and its pull request put the earlier edit on main as ${READY_0006}; egon sync and git pull refuse to overwrite it`, `drop your changes once you don't need them: git checkout -- ${BLOCKED_0006}`]],
  );
});

test('a blocked FR edited where it lies is left alone while its ready PR is open', async (t) => {
  const w = await withEditedBlocked(t);
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), []);
  const out = await syncOut(w);
  assert.match(out, /this checkout stays where it is: the checkout has uncommitted changes/);
  assert.match(out, /1 file\(s\) of this checkout wait in pull requests egon opened/);
  assert.equal(readFileSync(join(w.repo.work, BLOCKED_0006), 'utf8'), REVISED_0006);
  assert.deepEqual((await movedDraftState(w.ctx, w.r, w.profile)).pending.map((d) => d.path), [BLOCKED_0006]);
});

test('another FR 0006 that lands in ready/ puts back nothing of an edited blocked FR', async (t) => {
  const w = await withEditedBlocked(t);
  w.repo.write({ [READY_0006]: frText({ id: '0006', append: '\nAnother author.\n' }) });
  await commitOnly(w, 'docs(fr): another 0006', READY_0006);
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  assert.deepEqual(await settleMovedDrafts(w.ctx, w.r, w.profile), []);
  assert.equal(readFileSync(join(w.repo.work, BLOCKED_0006), 'utf8'), REVISED_0006, 'the edit stays');
  assert.deepEqual((await movedDraftState(w.ctx, w.r, w.profile)).pending.map((d) => d.id), ['0006']);
});

test('a blocked FR this checkout did not change is not remembered by egon ready', async (t) => {
  const w = await withBlocked(t);
  const lines = (await ready(w.ctx, w.r, w.profile, w.gh, '0006')).join('\n');
  assert.doesNotMatch(lines, /stays until the pull request is merged/);
  assert.deepEqual(readMovedDrafts(w.r), []);
});

test('a blocked FR edited again after egon ready, and egon ready again on the open PR: the record of what the PR carries stays, and the file stays the person\'s', async (t) => {
  const w = await withEditedBlocked(t);
  const [entry] = readMovedDrafts(w.r);
  const again = REVISED_0006.replace('the revised expectation', 'the revised expectation, once more');
  writeFileSync(join(w.repo.work, BLOCKED_0006), again);
  assert.match((await ready(w.ctx, w.r, w.profile, w.gh, '0006')).join('\n'), new RegExp(`${BLOCKED_0006} in this checkout is not what the open pull request carries: the change is not in it, and egon leaves it to you; close the pull request, and egon ready 0006 opens a new one with it`));
  assert.deepEqual(readMovedDrafts(w.r), [entry], 'the record of what the pull request carries stays');
  await mergeReady(w, '0006');
  const out = await syncOut(w);
  assert.doesNotMatch(out, /put back|wait in pull requests/);
  assert.match(out, /1 file\(s\) changed here since egon proposed them/);
  assert.equal(readFileSync(join(w.repo.work, BLOCKED_0006), 'utf8'), again);
  assert.equal((await draftChecks(w.ctx, w.r, w.profile)).length, 1, 'doctor names it');
});

test('a draft on the base edited in place goes back to the committed version once its ready PR is merged, and egon sync fast-forwards', async (t) => {
  const w = await world(t);
  const path = 'docs/features/draft/0002-a-small-feature.md';
  writeFileSync(join(w.repo.work, path), frText({ id: '0002' }).replace('Input and expectation.', 'Input and the edited expectation.'));
  assert.match((await ready(w.ctx, w.r, w.profile, w.gh, '0002')).join('\n'), /your edit of FR 0002 in this checkout stays until the pull request is merged/);
  await mergeReady(w, '0002');
  const out = await syncOut(w);
  assert.match(out, /put back the committed version of FR 0002 in this checkout \(docs\/features\/draft\/0002-a-small-feature\.md\)/);
  assert.match(out, /this checkout is at origin\/main now/);
  assert.equal(existsSync(join(w.repo.work, path)), false);
  assert.match(readFileSync(join(w.repo.work, 'docs/features/ready/0002-a-small-feature.md'), 'utf8'), /the edited expectation/);
  assert.equal(await w.repo.git.out(['status', '--porcelain', '--untracked-files=no'], { cwd: w.repo.work }), '');
});

// Several FRs in one pull request (Boris, 2026-12-17): moving every draft one by one was too much.

test('egon ready with several IDs: one PR moves them all, checked together, so a draft that depends on another passes', async (t) => {
  const w = await world(t);
  w.local('0007-a-small-feature.md', frText({ id: '0007', dependsOn: '["0003"]' }));
  // Alone, 0007 needs 0003 on the base first.
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0007'), (error: unknown) => error instanceof Refused && /FR 0007 would not pass in ready\/:[\s\S]*0003/.test(error.message));
  assert.equal(w.fake.prs.length, 0);

  const lines = (await ready(w.ctx, w.r, w.profile, w.gh, '0007', '0002', '0003', '0003')).join('\n');
  assert.equal(w.fake.prs.length, 1);
  const pr = w.fake.prs[0];
  assert.equal(pr?.title, 'docs(fr): 0002, 0003, 0007 to ready');
  assert.equal(pr?.head, 'docs/frs-0002-0007-ready');
  assert.match(pr?.body ?? '', /Moves 3 FRs to ready\/, checked together/);
  assert.match(pr?.body ?? '', /- FR 0003 "A small feature" from `docs\/features\/draft\/0003-a-small-feature\.md` to `docs\/features\/ready\/0003-a-small-feature\.md`\. Its review record stays behind/);
  const branch = 'refs/heads/docs/frs-0002-0007-ready';
  for (const id of ['0002', '0003', '0007']) assert.equal((await show(w, branch, `docs/features/ready/${id}-a-small-feature.md`)).code, 0, `${id} in ready/`);
  assert.equal((await show(w, branch, 'docs/features/ready/0003-a-small-feature.md')).stdout, mine(frText({ id: '0003' })), 'without its review record');
  assert.notEqual((await show(w, branch, 'docs/features/draft/0002-a-small-feature.md')).code, 0, "the base's draft leaves draft/");
  assert.match(lines, /opened https:\/\/github\.test\/o\/r\/pull\/1: FRs 0002, 0003, 0007 to ready/);
  assert.deepEqual(readAside(w.r).map((a) => a.id).sort(), ['0003', '0007'], 'both drafts of this checkout are aside until the merge');

  assert.match((await ready(w.ctx, w.r, w.profile, w.gh, '0002', '0003', '0007')).join('\n'), /the PR for FRs 0002, 0003, 0007 is open: https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.equal(w.fake.prs.length, 1);
  assert.equal(await nextId(w.ctx, w.r, w.profile), '0008');
});

test('egon ready with several IDs: one that would not pass keeps all of them back, each named with what is wrong', async (t) => {
  const w = await world(t);
  w.local('0004-a-small-feature.md', frText({ id: '0004' }).replace(/## Stop conditions[\s\S]*?## Owner checklist/, '## Owner checklist'));
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0003', '0004', '0042'), (error: unknown) => {
    assert.ok(error instanceof Refused);
    assert.match(error.message, /no FR 0042 in draft\/ or blocked\//);
    assert.match(error.message, /no pull request: the 3 FRs go together or not at all/);
    return true;
  });
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0003', '0004'), (error: unknown) => error instanceof Refused && /FR 0004 would not pass in ready\/:[\s\S]*Stop conditions[\s\S]*go together or not at all/.test(error.message));
  assert.equal(w.fake.prs.length, 0);
  assert.deepEqual(readMovedDrafts(w.r), []);
});

test('egon ready: an FR in an open PR of another ready branch is refused, never proposed twice', async (t) => {
  const w = await world(t);
  w.local('0004-a-small-feature.md', frText({ id: '0004' }));
  await ready(w.ctx, w.r, w.profile, w.gh, '0003', '0004');
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0003'), (error: unknown) => error instanceof Refused && /FR 0003 is in an open pull request already: https:\/\/github\.test\/o\/r\/pull\/1\nmerge or close it first/.test(error.message));
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0002', '0004'), (error: unknown) => error instanceof Refused && /FR 0004 is in an open pull request already/.test(error.message));
  assert.equal(w.fake.prs.length, 1);
});

test('egon ready with several IDs: an open PR of the same branch name that moves other FRs is refused, never taken for this one', async (t) => {
  const w = await world(t);
  w.local('0004-a-small-feature.md', frText({ id: '0004' }));
  await ready(w.ctx, w.r, w.profile, w.gh, '0002', '0004');
  // docs/frs-0002-0004-ready again: 0003 would be in none, and the person told the PR is open.
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0002', '0003', '0004'), (error: unknown) => error instanceof Refused && /the open pull request https:\/\/github\.test\/o\/r\/pull\/1 moves FR 0002, 0004, not 0002, 0003, 0004\nmerge or close it first, then egon ready 0002 0003 0004/.test(error.message));
  assert.equal(w.fake.prs.length, 1);
  assert.match((await ready(w.ctx, w.r, w.profile, w.gh, '0004', '0002')).join('\n'), /the PR for FRs 0002, 0004 is open/);
});

test('egon id: the last ID of a ready branch of several counts', async (t) => {
  const w = await world(t);
  await w.repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/docs/frs-0003-0012-ready'], { cwd: w.repo.work });
  assert.equal(await nextId(w.ctx, w.r, w.profile), '0013');
  await w.repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/docs/fr-0014-ready-2'], { cwd: w.repo.work });
  assert.equal(await nextId(w.ctx, w.r, w.profile), '0015');
});

test('once the PR of several is merged, every draft it moved goes from this checkout', async (t) => {
  const w = await world(t);
  w.local('0004-a-small-feature.md', frText({ id: '0004' }));
  await ready(w.ctx, w.r, w.profile, w.gh, '0003', '0004');
  await putBack(w, '0003');
  await putBack(w, '0004');
  await w.fake.git.run(['update-ref', 'refs/heads/main', 'refs/heads/docs/frs-0003-0004-ready'], { cwd: w.repo.origin });
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  assert.equal((await settleMovedDrafts(w.ctx, w.r, w.profile)).length, 2);
  assert.equal(existsSync(join(w.repo.work, DRAFT_0003)), false);
  assert.equal(existsSync(join(w.repo.work, 'docs/features/draft/0004-a-small-feature.md')), false);
  assert.deepEqual(readMovedDrafts(w.r), []);
});

test('FR 0026 R2: egon ready sets ready_by to the person who runs it, once, also for an FR that comes back from blocked/; again, the PR is unchanged', async (t) => {
  const w = await world(t);
  // Blocked on the base, with the login of whoever handed it over before.
  w.repo.write({ 'docs/features/blocked/0006-a-small-feature.md': frText({ id: '0006', frontmatter: 'ready_by: mona', append: BLOCKED }) });
  await w.repo.commit('chore(fr): block 0006');
  await w.repo.push();
  w.fake.user = () => 'ben';
  await ready(w.ctx, w.r, w.profile, w.gh, '0006');
  const branch = 'refs/heads/docs/fr-0006-ready';
  const moved = (await show(w, branch, 'docs/features/ready/0006-a-small-feature.md')).stdout;
  assert.equal(moved, withReadyBy(frText({ id: '0006' }), 'ben'));
  assert.equal(moved.match(/^ready_by:/gm)?.length, 1);
  assert.doesNotMatch(moved, /mona/);
  assert.match(w.fake.prs[0]?.body ?? '', /It is ben's from here on \(`ready_by`\)/);

  const head = await w.fake.refSha(branch);
  await ready(w.ctx, w.r, w.profile, w.gh, '0006');
  assert.equal(await w.fake.refSha(branch), head, 'the same person again: nothing new');
  assert.equal(w.fake.prs.length, 1);
});

test('FR 0026 R2.3: without a gh login egon ready refuses before it opens anything', async (t) => {
  const w = await world(t);
  w.fake.userEnd = { code: 4, stderr: 'gh auth login' };
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0003'), (e: unknown) => e instanceof Refused && /ready_by.*gh has no login/.test(e.message) && e.turn?.steps[0]?.copy?.[0] === 'gh auth login');
  assert.deepEqual(w.fake.prs, []);
  assert.equal(await w.fake.refSha('refs/heads/docs/fr-0003-ready'), undefined);
});

test('FR 0026: withReadyBy changes one line of the front matter and quotes what YAML would not read as text', () => {
  const text = frText({ id: '0003' });
  const set = withReadyBy(text, 'mona');
  assert.equal(set, text.replace('\n---\n\n', '\nready_by: mona\n---\n\n'));
  assert.equal(withReadyBy(set, 'ben'), text.replace('\n---\n\n', '\nready_by: ben\n---\n\n'), 'replaced, not added');
  for (const login of ['007', 'true', 'Null', '1a']) {
    const quoted = withReadyBy(text, login);
    assert.match(quoted, new RegExp(`\\nready_by: "${login}"\\n---\\n`));
    assert.equal(readFr('docs/features/ready/0003-a-small-feature.md', Buffer.from(quoted), 'docs/features').fr?.meta.readyBy, login);
  }
});

test('FR 0026 R1: ready_by is a GitHub login or a problem that names the key', () => {
  const read = (frontmatter: string) => readFr('docs/features/ready/0003-a-small-feature.md', Buffer.from(frText({ id: '0003', frontmatter })), 'docs/features');
  assert.equal(read('ready_by: mona-2_x').fr?.meta.readyBy, 'mona-2_x');
  assert.deepEqual(read('ready_by: mona').problems, []);
  assert.equal(readFr('docs/features/ready/0003-a-small-feature.md', Buffer.from(frText({ id: '0003' })), 'docs/features').fr?.meta.readyBy, undefined);
  for (const bad of ['ready_by: "mona lisa"', 'ready_by: ""', 'ready_by: [mona]', `ready_by: ${'m'.repeat(40)}`, 'ready_by: -mona']) {
    const r = read(bad);
    assert.ok(r.problems.some((p) => /ready_by/.test(p)), bad);
    assert.equal(r.fr?.meta.readyBy, undefined, bad);
  }
});

test('FR 0026: a ready_by over several lines is refused, since replacing it would move its lines to the key above', async (t) => {
  const w = await world(t);
  // The list below ready_by would be read as two more entries of touches once its first line is gone.
  w.local('0004-a-small-feature.md', frText({ id: '0004', touches: '\n  - src/', frontmatter: 'ready_by:\n  - README.md' }));
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0004'), (e: unknown) => e instanceof Refused && /FR 0004: its ready_by cannot be replaced without changing the rest of the front matter/.test(e.message));
  assert.deepEqual(w.fake.prs, []);
  // The same for the build's settings, which the rewrite would have widened without a problem left.
  w.local('0004-a-small-feature.md', frText({ id: '0004', frontmatter: 'build:\n  model: sonnet\nready_by:\n  effort: max' }));
  await assert.rejects(ready(w.ctx, w.r, w.profile, w.gh, '0004'), /ready_by cannot be replaced/);
  assert.deepEqual(w.fake.prs, []);
});
