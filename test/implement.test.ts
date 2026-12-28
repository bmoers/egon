// An FR built in a person's conversation, /egon:implement (ADR-012).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { scopeViolations } from '../core/checks/scope.ts';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { readFr } from '../core/fr.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { parseProfile } from '../core/profile.ts';
import { loadBaseProfile } from '../core/repo.ts';
import { finishConversation, type RunDeps } from '../core/run.ts';
import { setHalt, withLock } from '../core/runstate.ts';
import { readFrSnapshot, readFrState } from '../core/state.ts';
import { cancelConversation, startConversation } from '../core/steps/implement.ts';
import { testCtx } from './helpers/ctx.ts';
import { frText, profileText, VALID_BODY } from './helpers/fr.ts';
import { makeWorld, REVIEW_CLEAN, VERIFY, type World } from './helpers/run-world.ts';

const DRAFT = 'docs/features/draft/0002-a-small-feature.md';
const DONE = 'docs/features/done/0002-a-small-feature.md';

function deps(w: World): RunDeps {
  return {
    channels: w.channels,
    m: MESSAGES.en,
    sleep: async (ms) => {
      w.clock.t += ms;
    },
    pollSeconds: 60,
    watchSeconds: 120,
    once: true,
    newId: () => `00000000-0000-4000-8000-${String(w.sessions.length + 1).padStart(12, '0')}`,
    connect: async () => new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined),
    readToken: async () => 'tok',
  };
}

const gh = (w: World) => new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);

/** A world with no FR on the base and a draft written in the checkout alone. */
async function draftWorld(t: Parameters<typeof makeWorld>[0], profile = profileText(VERIFY)) {
  const w = await makeWorld(t, { profile, frs: {} });
  w.repo.write({ [DRAFT]: frText({ id: '0002' }) });
  return w;
}

async function start(w: World, id = '0002') {
  const { profile } = await loadBaseProfile(w.ctx, w.r);
  return withLock(w.r, 'implement start', w.ctx.now(), () => startConversation(w.ctx, w.r, gh(w), profile, id));
}

async function finish(w: World, id = '0002', summary?: string) {
  return withLock(w.r, 'implement finish', w.ctx.now(), () => finishConversation(w.ctx, w.r, deps(w), id, summary));
}

test('a draft of the checkout alone: reserved, built in its clone, handed over, reviewed, merged; never a build session', async (t) => {
  const w = await draftWorld(t);
  const { frc, started } = await start(w);
  assert.equal(started, true);
  const state = readFrState(w.r, '0002');
  assert.equal(state?.conversation?.path, DRAFT);
  assert.equal(state?.conversation?.local, DRAFT);
  assert.equal(state?.conversation?.by, 'owner');
  assert.ok(existsSync(join(frc.work, '.git')), 'the clone the conversation works in');
  assert.ok(await w.fake.refSha('refs/heads/fr/0002'), 'reserved on origin');

  await w.build(frc.work);
  const r = await finish(w, '0002', 'tests first, then a');
  assert.equal(r.waits, false);
  assert.equal(readFrState(w.r, '0002')?.status, 'complete');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['review']);
  const pr = w.fake.prs[0];
  assert.equal(pr?.state, 'MERGED');
  assert.match(pr?.body ?? '', /## Built in conversation\n\nowner built this FR in their own Claude Code conversation/);
  assert.match(pr?.body ?? '', /tests first, then a/);
  const onMain = await w.fake.git.out(['show', `main:${DONE}`], { cwd: w.repo.origin });
  assert.match(onMain, /```metrics\nbuild: conversation\n/);
  assert.match(onMain, /^## Goal$/m);
  // The draft leaves the checkout once the base has the text finalize put in done/ (drafts.ts).
  assert.ok(existsSync(join(w.repo.work, DRAFT)));
  assert.equal((await w.run()).end, 'idle');
  assert.equal(existsSync(join(w.repo.work, DRAFT)), false);
});

test('FR 0058 R1.4: egon implement finish merges and finishes the FR although the clone has an uncommitted change', async (t) => {
  const w = await draftWorld(t, profileText(`${VERIFY}\n  post_merge: rm README.md`));
  const { frc } = await start(w);
  await w.build(frc.work);
  const r = await finish(w);
  assert.equal(r.waits, false);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal(readFrState(w.r, '0002')?.status, 'complete');
  assert.ok(existsSync(join(frc.work, '.git')));
  assert.equal(existsSync(join(frc.work, 'README.md')), false);
  assert.equal(existsSync(frc.worktree), false);
});

test('egon run never builds an FR of a conversation: it waits for the hand-over and says so', async (t) => {
  const w = await draftWorld(t);
  await start(w);
  const r = await w.run();
  assert.equal(r.end, 'conversation');
  assert.deepEqual(w.sessions, []);
  assert.equal(w.channel.notices.at(-1)?.line, MESSAGES.en.conversationWaits('0002', 0));
  assert.equal(w.channel.notices.at(-1)?.next, 'in the conversation: egon implement finish 0002');
});

test('a finding of the review goes back to the person, without a limit of rounds; the next hand-over goes on', async (t) => {
  const w = await draftWorld(t, profileText(`${VERIFY}\nlimits: { fix_rounds: 1 }`));
  let reviews = 0;
  w.script = async (s) => {
    if (s.kind !== 'review') throw new Error(`no ${s.kind} session in a conversation`);
    reviews += 1;
    return reviews <= 2 ? { ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [{ level: 'fix', source: 'code-review', where: 'src/a.ts', text: 'off by one' }] } : REVIEW_CLEAN;
  };
  const { frc } = await start(w);
  await w.build(frc.work);
  assert.equal((await finish(w)).end, 'conversation');
  // Past fix_rounds: 1, still back to the person, never stop 7.
  writeFileSync(join(frc.work, 'src/a.ts'), 'export const a = 3;\n');
  await w.repo.git.out(['commit', '--quiet', '-am', 'fix: try again'], { cwd: frc.work });
  const first = await finish(w);
  assert.equal(first.end, 'conversation');
  const back = readFrState(w.r, '0002');
  assert.equal(back?.fixRound, 2);
  assert.equal(back?.next?.findings[0]?.text, 'off by one');
  assert.equal(back?.status, 'running', 'no stop 7 past fix_rounds');
  // The clone followed the core: the finalize commit is there for the person to build on.
  const inClone = await w.repo.git.out(['log', '--format=%s', '-1'], { cwd: frc.work });
  assert.match(inClone, /^chore\(fr\): (finalize|update notes of) 0002$/);
  writeFileSync(join(frc.work, 'src/a.ts'), 'export const a = 2;\n');
  await w.repo.git.out(['commit', '--quiet', '-am', 'fix: off by one'], { cwd: frc.work });
  const second = await finish(w);
  assert.equal(second.waits, false);
  assert.equal(readFrState(w.r, '0002')?.status, 'complete');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

test("a question of the review is a finding: back to the person, whose answer goes into the FR's text", async (t) => {
  const w = await draftWorld(t);
  let reviews = 0;
  w.script = async () => {
    reviews += 1;
    return reviews === 1 ? { status: 'question', question: { text: 'Which length?', context: 'R1', options: ['40', '80'] } } : REVIEW_CLEAN;
  };
  const { frc } = await start(w);
  await w.build(frc.work);
  assert.equal((await finish(w)).end, 'conversation');
  const back = readFrState(w.r, '0002');
  assert.deepEqual(back?.questions, []);
  assert.match(back?.next?.quoted[0]?.text ?? '', /Which length\?[\s\S]*Options: 40 \| 80/);
  // The person writes the answer into the FR in the checkout; the next hand-over keeps it.
  writeFileSync(join(w.repo.work, DRAFT), frText({ id: '0002', body: VALID_BODY.replace('Do the thing.', 'Do the thing. The length is 80.') }));
  const r = await finish(w);
  assert.equal(r.message, '');
  assert.equal(readFrState(w.r, '0002')?.status, 'complete');
  assert.match(await w.fake.git.out(['show', `main:${DONE}`], { cwd: w.repo.origin }), /The length is 80\./);
});

test('finish never waits for CI: it ends, and the next call goes on', async (t) => {
  const w = await draftWorld(t);
  w.fake.defaultChecks = [{ name: 'quality', status: 'in_progress', conclusion: null }];
  const { frc } = await start(w);
  await w.build(frc.work);
  const first = await finish(w);
  assert.equal(first.waits, true);
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
  w.fake.defaultChecks = [{ name: 'quality' }];
  const second = await finish(w);
  assert.equal(second.waits, false);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal(w.sessions.filter((s) => s.kind === 'review').length, 1, 'one review for one commit');
});

test('cancel: the reservation goes, the commits stay on a kept branch, the draft stays in the checkout', async (t) => {
  const w = await draftWorld(t);
  w.fake.defaultChecks = [{ name: 'quality', status: 'in_progress', conclusion: null }];
  const { frc } = await start(w);
  await w.build(frc.work);
  assert.equal((await finish(w)).waits, true);
  const r = await cancelConversation(w.ctx, w.r, gh(w), '0002');
  assert.equal(await w.fake.refSha('refs/heads/fr/0002'), undefined);
  assert.equal(readFrState(w.r, '0002'), undefined);
  assert.ok(existsSync(r.archive));
  assert.ok(existsSync(join(w.repo.work, DRAFT)));
  assert.equal(w.fake.prs[0]?.state, 'CLOSED');
  assert.match(r.keptBranch ?? '', /^fr\/0002-blocked-1$/);
});

test('a branch without a reservation commit and nothing of the FR here is someone unknown\'s: left alone, said once, and the queue goes on (ADR-012 §2.2, ADR-013 §2.5)', async (t) => {
  const w = await makeWorld(t);
  const main = await w.fake.refSha('refs/heads/main');
  await w.fake.git.out(['update-ref', 'refs/heads/fr/0001', main ?? ''], { cwd: w.repo.origin });
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.deepEqual(w.sessions, []);
  assert.ok(w.channel.notices.some((n) => n.line === MESSAGES.en.reservedElsewhere([{ id: '0001' }])));
  assert.equal(readFrState(w.r, '0001'), undefined);
});

test('a reservation whose run state was lost here stays Failed: a local branch fr/<id> is the sign', async (t) => {
  const w = await makeWorld(t);
  const main = await w.fake.refSha('refs/heads/main');
  await w.fake.git.out(['update-ref', 'refs/heads/fr/0001', main ?? ''], { cwd: w.repo.origin });
  await w.repo.git.out(['branch', 'fr/0001'], { cwd: w.repo.work });
  assert.equal((await w.run()).end, 'failed');
});

test('start refuses with implement: off, and an FR egon run works on', async (t) => {
  const off = await draftWorld(t, profileText(`${VERIFY}\nimplement: off`));
  await assert.rejects(start(off), /implement: off/);
  const busy = await makeWorld(t);
  busy.fake.newPrReview = 'REVIEW_REQUIRED';
  assert.equal((await busy.run()).end, 'waiting_approval');
  await assert.rejects(start(busy, '0001'), /in work by egon run already/);
});

test('profile: implement is on unless the profile says off', () => {
  assert.equal(parseProfile(profileText(VERIFY)).implement, 'on');
  assert.equal(parseProfile(profileText(`${VERIFY}\nimplement: off`)).implement, 'off');
  assert.throws(() => parseProfile(profileText(`${VERIFY}\nimplement: maybe`)), /implement/);
});

test('scope: an FR on no branch comes to done/ new; one on the base must be moved', () => {
  const profile = parseProfile(profileText(VERIFY));
  const read = readFr(DRAFT, Buffer.from(frText({ id: '0002' })), 'docs/features');
  assert.ok(read.fr);
  const fr = read.fr;
  const done = fr.bytes;
  const added = [{ path: DONE, status: 'A' as const }];
  assert.deepEqual(scopeViolations(added, fr, profile, done, false), []);
  assert.match(scopeViolations(added, fr, profile, done, true)[0]?.reason ?? '', /without being moved/);
});

test('egon status names the conversation and the hand-over it waits for', async (t) => {
  const w = await draftWorld(t);
  await start(w);
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['status'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /^ {2}built in conversation by owner, from docs\/features\/draft\/0002-a-small-feature\.md$/m);
  assert.match(out, /^ {2}next: in the conversation, egon implement finish 0002$/m);
});

test('a PR a person merged: finish makes no hand-over and does what follows the merge; its notice names finish, not egon run', async (t) => {
  const w = await draftWorld(t, profileText(`${VERIFY}\nmerge: manual`));
  const { frc } = await start(w);
  await w.build(frc.work);
  const first = await finish(w);
  assert.equal(first.end, 'waiting_approval');
  const waiting = w.channel.notices.find((n) => n.event === 'waiting_approval');
  assert.match(waiting?.next ?? '', /after the merge, in the conversation: egon implement finish 0002$/);
  await w.mergeByHand(1);
  const second = await finish(w);
  assert.equal(second.handed, undefined);
  assert.equal(readFrState(w.r, '0002')?.status, 'complete');
});

test('finish refuses while the queue is halted, as egon run does', async (t) => {
  const w = await draftWorld(t);
  const { frc } = await start(w);
  await w.build(frc.work);
  setHalt(w.r, { fr: '0001', reason: 'stop condition 9: red on main', at: 'then' });
  await assert.rejects(finish(w), /halted since then: stop condition 9/);
  assert.equal(w.sessions.length, 0);
  assert.equal(w.fake.prs.length, 0);
});

test('after a finish that waits, the clone has the core\'s commits: the next commit of the person builds on them', async (t) => {
  const w = await draftWorld(t);
  w.fake.defaultChecks = [{ name: 'quality', status: 'in_progress', conclusion: null }];
  const { frc } = await start(w);
  await w.build(frc.work);
  assert.equal((await finish(w)).waits, true);
  const core = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: frc.worktree });
  assert.equal(await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: frc.work }), core);
  writeFileSync(join(frc.work, 'src/a.ts'), 'export const a = 2;\n');
  await w.repo.git.out(['commit', '--quiet', '-am', 'fix: a better a'], { cwd: frc.work });
  w.fake.defaultChecks = [{ name: 'quality' }];
  assert.equal((await finish(w)).waits, false);
  assert.equal(readFrState(w.r, '0002')?.status, 'complete');
});

test('implement exec holds the lock: it refuses while another egon process works on the repository', async (t) => {
  const w = await draftWorld(t);
  await start(w);
  writeFileSync(join(w.r.stateDir, 'lock'), `${JSON.stringify({ pid: process.ppid, host: hostname(), command: 'run', since: 'then' })}\n`);
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['implement', 'exec', '0002', 'verify'], ctx), EXIT.refused);
  assert.match(ctx.captured.stderr.join('\n'), /another egon process holds this repository: 'run'/);
});

test('start fetches first and takes the base\'s text over an unchanged copy of a checkout that is behind', async (t) => {
  const w = await makeWorld(t);
  const READY = 'docs/features/ready/0001-a-small-feature.md';
  const newer = frText({ body: VALID_BODY.replace('Do the thing.', 'Do the thing, corrected on main.') });
  await w.pushToBase({ [READY]: newer }, 'docs: correct FR 0001');
  // This checkout and its origin/main stay one commit behind, as before a fetch.
  await w.repo.git.out(['reset', '--quiet', '--hard', 'HEAD~1'], { cwd: w.repo.work });
  await w.repo.git.out(['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.repo.work });
  await start(w, '0001');
  assert.match(readFrSnapshot(w.r, '0001')?.toString('utf8') ?? '', /corrected on main/);
  assert.equal(readFrState(w.r, '0001')?.conversation?.local, undefined);
});

test('start as the app: the conversation is the person\'s, named by their own gh login; an installation token has no user', async (t) => {
  const w = await draftWorld(t);
  // GitHub answers an app's token 403 on GET user (live, 2026-12-18).
  w.fake.user = (token) => (token ? 403 : 'mona');
  const { profile } = await loadBaseProfile(w.ctx, w.r);
  const app = new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => 'ghs_installation');
  const started = await withLock(w.r, 'implement start', w.ctx.now(), () => startConversation(w.ctx, w.r, app, profile, '0002'));
  assert.equal(started.started, true);
  const state = readFrState(w.r, '0002');
  assert.equal(state?.conversation?.by, 'mona');
  assert.equal(state?.reservation?.instance, 'mona', 'and the reservation names the same instance as a run\'s would');
  assert.ok(w.fake.calls.some((c) => c.args[4]?.endsWith('git/commits') && c.token === 'ghs_installation'), 'the reservation itself is the app\'s');
  // FR 0025, R3: asked once who the person is, for the conversation's record and the reservation alike.
  assert.equal(w.fake.restCalls().filter((c) => c === 'GET user').length, 1);
});

test('a copy of the checkout changed only after start is the person\'s: after the merge it goes back to the commit, so git pull follows', async (t) => {
  // Live, 2026-12-19 (sandbox-open #19): unchanged at start, edited before the hand-over, and
  // left behind after the merge, where `git pull` and `egon sync` refused.
  const w = await makeWorld(t);
  const READY = 'docs/features/ready/0001-a-small-feature.md';
  const { frc } = await start(w, '0001');
  assert.equal(readFrState(w.r, '0001')?.conversation?.local, undefined);
  w.repo.write({ [READY]: frText({ body: VALID_BODY.replace('Do the thing.', 'Do the thing, as the person decided.') }) });
  await w.build(frc.work);
  await finish(w, '0001');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(state?.conversation?.local, READY);
  assert.match(await w.fake.git.out(['show', 'main:docs/features/done/0001-a-small-feature.md'], { cwd: w.repo.origin }), /as the person decided/);
  // finish drives one FR: no queue goes on after its merge.
  assert.equal(w.channel.notices.find((n) => n.event === 'merged')?.next, MESSAGES.en.nothingToDo);
  await w.run();
  assert.equal(await w.repo.git.out(['status', '--porcelain', '--', READY], { cwd: w.repo.work }), '');
});
