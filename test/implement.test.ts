// An FR built in a person's conversation, /egon:implement (ADR-012).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scopeViolations } from '../core/checks/scope.ts';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { readFr } from '../core/fr.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { parseProfile } from '../core/profile.ts';
import { loadBaseProfile } from '../core/repo.ts';
import { driveConversation, type RunDeps } from '../core/run.ts';
import { withLock } from '../core/runstate.ts';
import { readFrState } from '../core/state.ts';
import { cancelConversation, handIn, startConversation } from '../core/steps/implement.ts';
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
  return withLock(w.r, 'implement finish', w.ctx.now(), async () => {
    await handIn(w.ctx, w.r, id, summary);
    return driveConversation(w.ctx, w.r, deps(w), id);
  });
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

test('a reservation of another machine is left alone, said once, and the queue goes on (ADR-012 §2.2)', async (t) => {
  const w = await makeWorld(t);
  const main = await w.fake.refSha('refs/heads/main');
  await w.fake.git.out(['update-ref', 'refs/heads/fr/0001', main ?? ''], { cwd: w.repo.origin });
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.deepEqual(w.sessions, []);
  assert.ok(w.channel.notices.some((n) => n.line === MESSAGES.en.reservedElsewhere('0001')));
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
