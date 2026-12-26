// Findings of the review with the fix rounds used up (FR 0046; ADR-004 §2.7, ADR-008 §2.1): egon
// publishes the reviewed commit and asks a person; it never merges with open findings.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AskedQuestion } from '../core/channels.ts';
import { readyFrAt } from '../core/frctx.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { loadBaseProfile } from '../core/repo.ts';
import { frStateDir, readFrState } from '../core/state.ts';
import { mergeGate } from '../core/steps/gate.ts';
import { merge } from '../core/steps/merge.ts';
import { Gh } from '../core/wrap/gh.ts';
import { result } from './helpers/ctx.ts';
import { readEvents } from './helpers/events.ts';
import { profileText } from './helpers/fr.ts';
import { makeWorld, REVIEW_CLEAN, VERIFY, type World } from './helpers/run-world.ts';

const FIX = { level: 'fix', source: 'code-review', where: 'src/a.ts', text: 'off by one' };
const POLISH = { level: 'polish', source: 'code-review', where: 'README.md:3', text: 'a missing space in the table' };
const NOTE = { level: 'note', source: 'code-review', where: 'src/a.ts', text: 'could be shorter' };
const WEAK = { hit: 'src/a.test.ts:4 test.skip', justified: false, reason: 'the FR does not ask for it' };
const LINE = 'code-review, src/a.ts: off by one';

const open = (over: Record<string, unknown> = {}) => ({ ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [FIX], ...over });
const options = () => MESSAGES.en.findings.options;

interface Options {
  /** The reviews in order; the last one goes on. */
  readonly reviews?: readonly unknown[];
  /** The person's answers in order; after them nobody answers. */
  readonly answers?: readonly (() => string)[];
  readonly profile?: string;
  /** The builds (from 0) that commit nothing. */
  readonly idle?: readonly number[];
}

/** Every build commits something new, with one fix round allowed unless the profile says otherwise. */
async function findingsWorld(t: TestContext, o: Options = {}): Promise<World> {
  const w = await makeWorld(t, { profile: profileText(o.profile ?? `${VERIFY}\nlimits:\n  fix_rounds: 1`) });
  const reviews = o.reviews ?? [open()];
  let reviewed = 0;
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return reviews[Math.min(reviewed++, reviews.length - 1)];
    builds += 1;
    if (!o.idle?.includes(builds - 1)) await w.build(s.cwd, { 'src/a.ts': `export const a = ${builds};\n` });
    return { status: 'done', summary: `built ${builds}` };
  };
  let n = 0;
  w.channel.answer = () => {
    const answer = o.answers?.[n];
    if (answer === undefined) return undefined;
    n += 1;
    // A person takes a while: the next question is asked at another time.
    w.clock.t += 60_000;
    return { text: answer(), sender: 'boris', by: 'Boris', at: new Date(w.clock.t).toISOString() };
  };
  return w;
}

const STOPPED = 'the run was stopped';
const stopRun = (): string => {
  throw new Error(STOPPED);
};

/** The run up to the question, stopped while it waits for the answer. */
async function asked(t: TestContext, o: Options = {}): Promise<{ w: World; q: AskedQuestion; head: string }> {
  const w = await findingsWorld(t, { ...o, answers: [stopRun] });
  await assert.rejects(w.run(), new RegExp(STOPPED));
  assert.equal(w.channel.asked.length, 1, 'one question');
  return { w, q: w.channel.asked[0] as AskedQuestion, head: readFrState(w.r, '0001')?.reviewed?.sha ?? '' };
}

const comments = (w: World) => w.fake.prs[0]?.comments ?? [];
const reviewComments = (w: World) => comments(w).filter((c) => c.startsWith('## Review of '));
const askComments = (w: World) => comments(w).filter((c) => c.includes('egon asks'));
const briefOf = (w: World, round: number) => readFileSync(join(frStateDir(w.r, '0001'), 'briefs', `build-${round}.md`), 'utf8');
const blockedFr = (w: World) => w.fake.git.out(['show', 'main:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
const kinds = (w: World) => w.sessions.map((s) => s.kind);

test('R1.1: a fix finding after round 2 of 2 is a question, not a block', async (t) => {
  const { w } = await asked(t, { profile: VERIFY });
  const state = readFrState(w.r, '0001');
  assert.equal(state?.fixRound, 2);
  assert.equal(state?.status, 'waiting_input');
  assert.ok(!w.channel.events().includes('stopped'));
  assert.equal(w.fake.prs.length, 1, 'no blocking PR');
});

test('R2.1: the question names the count, the rounds and the commit, its context the PR; nothing of the finding', async (t) => {
  const { q, head } = await asked(t);
  assert.match(q.text, /\b1 finding\(s\)/);
  assert.match(q.text, /\b1 fix round\(s\)/);
  assert.match(head, /^[0-9a-f]{40}$/);
  assert.ok(q.text.includes(head.slice(0, 7)), q.text);
  assert.ok(q.context.includes('https://github.test/o/r/pull/1'), q.context);
  assert.deepEqual(q.options, [options().round, options().block]);
  const sent = [q.text, q.context, ...q.options].join('\n');
  for (const part of [FIX.text, FIX.where, FIX.source]) assert.ok(!sent.includes(part), sent);
});

test('R2.2: the reviewed commit on origin, the PR open with the title of the review, its comment, then the one that says egon asks', async (t) => {
  const { w, head } = await asked(t, { reviews: [open({ title: 'feat: a first title' }), open({ title: 'feat: the last title' })] });
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), head);
  const pr = w.fake.prs[0];
  assert.equal(pr?.state, 'OPEN');
  assert.equal(pr?.title, 'feat: the last title');
  assert.match(pr?.body ?? '', /^Feature request 0001: /);
  assert.match(pr?.body ?? '', /Fix rounds: 1\./);
  assert.equal(pr?.comments.length, 2);
  assert.match(pr?.comments[0] ?? '', new RegExp(`^## Review of ${head.slice(0, 7)}\n\nFindings that need a fix round\\.[\\s\\S]*- \\*\\*fix\\*\\* \\(code-review, src/a\\.ts\\): off by one`));
  const ask = pr?.comments[1] ?? '';
  assert.match(ask, /egon asks/);
  assert.match(ask, /The fix rounds are used up \(1\)/);
  assert.match(ask, /\b1 finding\(s\)/);
  assert.match(ask, /stays open until a person answers/);
  assert.match(ask, /does not merge it while its review has open findings/);
});

test('R2.3: fix findings and unjustified weakened tests count, polish and note do not', async (t) => {
  const { q } = await asked(t, { reviews: [open({ findings: [POLISH, FIX, NOTE], weakening: [WEAK, { ...WEAK, justified: true }] })] });
  assert.match(q.text, /\b2 finding\(s\)/);
});

test('R2.4: with a round left the next one starts, nobody is asked, nothing was pushed', async (t) => {
  const w = await findingsWorld(t, { profile: VERIFY, reviews: [open(), open(), REVIEW_CLEAN] });
  const script = w.script;
  const seen: { prs: number; subject: string }[] = [];
  w.script = async (s) => {
    if (s.kind !== 'review') seen.push({ prs: w.fake.prs.length, subject: await w.fake.git.out(['log', '-1', '--format=%s', 'fr/0001'], { cwd: w.repo.origin }) });
    return script(s);
  };
  assert.equal((await w.run()).end, 'idle');
  assert.equal(seen.length, 3, 'the build and two rounds');
  assert.deepEqual(seen[2], { prs: 0, subject: 'chore(fr): reserve 0001' }, 'no pull request and only the reservation on origin');
  assert.equal(w.channel.asked.length, 0);
  assert.equal(readFrState(w.r, '0001')?.fixRound, 2);
  assert.equal(readFrState(w.r, '0001')?.granted, undefined);
});

test('R2.5: a red pr: nothing pushed, nobody asked, stop 7 with the finding and how pr ended', async (t) => {
  const w = await findingsWorld(t, { profile: `${VERIFY}\n  pr: echo "the title is too long"; exit 3\nlimits:\n  fix_rounds: 1` });
  await w.run();
  assert.equal(w.channel.asked.length, 0);
  assert.deepEqual(w.fake.prs.map((p) => p.head), ['fr/0001-block'], 'the blocking PR alone');
  assert.ok(!readEvents(w.r).some((e) => e.event === 'published'));
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 7/);
  assert.ok(blocked.includes(`> After 1 fix round(s):\n> ${LINE}\n> pr: exit code 3`), blocked);
});

test('R2.5: a title that is no PR title counts as a red pr: stop 7 with the finding and the problem, nobody asked', async (t) => {
  const w = await findingsWorld(t, { reviews: [open({ title: 'Add a small feature' })] });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.channel.asked.length, 0);
  assert.deepEqual(w.fake.prs.map((p) => p.head), ['fr/0001-block'], 'the blocking PR alone');
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 7/);
  assert.ok(blocked.includes(`> After 1 fix round(s):\n> ${LINE}\n> pr: not run, the PR title 'Add a small feature' is not a Conventional Commit header`), blocked);
});

test('a clean review with such a title is a fix round, and the next review hears of it', async (t) => {
  const w = await findingsWorld(t, { reviews: [{ ...REVIEW_CLEAN, title: 'Add a small feature' }, REVIEW_CLEAN] });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.fixRound, 1);
  assert.match(readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'review-1.md'), 'utf8'), /the PR title 'Add a small feature' is not a Conventional Commit header/);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal(w.fake.prs[0]?.title, REVIEW_CLEAN.title);
});

test('R2.6: a red check of the pushed commit starts no round and is no question of its own', async (t) => {
  const w = await findingsWorld(t);
  w.fake.defaultChecks = [{ name: 'quality', conclusion: 'failure', id: 7, run: 4711 }];
  w.fake.jobLogs.set(7, 'not ok 1 - T1');
  let polls = 0;
  let reads = 0;
  w.fake.onChecksRead = () => {
    reads += 1;
  };
  w.channel.answer = () => {
    polls += 1;
    if (polls === 5) throw new Error(STOPPED);
    return undefined;
  };
  await assert.rejects(w.run(), new RegExp(STOPPED));
  // The next run waits for the same question.
  polls = 0;
  await assert.rejects(w.run(), new RegExp(STOPPED));
  assert.equal(reads, 0, 'no check was read');
  assert.equal(w.channel.asked.length, 1);
  assert.match(w.channel.asked[0]?.text ?? '', /finding\(s\)/);
  assert.equal(readFrState(w.r, '0001')?.fixRound, 1);
  assert.deepEqual(kinds(w), ['build', 'review', 'build', 'review']);
  assert.equal(comments(w).length, 2);
});

test('R2.7: the merge gate refuses the pull request, and egon merge merges nothing', async (t) => {
  const { w, head } = await asked(t);
  // What the two commands take from the run state (core/commands/github.ts); they need a remote on
  // GitHub to be called here.
  const state = readFrState(w.r, '0001');
  assert.ok(state?.pr);
  const { profile } = await loadBaseProfile(w.ctx, w.r);
  const gh = new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const input = { kind: 'code' as const, number: state.pr.number, head, fr: await readyFrAt(w.ctx, w.r, 'origin/main', profile, '0001'), profile, state };
  const gate = await mergeGate(w.ctx, w.r, gh, { ...input, requiredChecks: ['quality'] });
  assert.deepEqual(gate.reasons, [{ verdict: 'refused', message: `no review result without open findings for ${head.slice(0, 7)}` }]);
  const outcome = await merge(w.ctx, w.r, gh, input, 'body');
  assert.equal(outcome.merged, false);
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
});

test('R3.1: one more round beyond the limit, granted, with the fix and the polish finding in its brief', async (t) => {
  const w = await findingsWorld(t, { reviews: [open(), open({ findings: [POLISH, FIX] }), REVIEW_CLEAN], answers: [() => options().round] });
  assert.equal((await w.run()).end, 'idle');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.fixRound, 2);
  assert.equal(state?.granted, 1);
  const brief = briefOf(w, 2);
  assert.match(brief, /- \[fix\] code-review, src\/a\.ts:\n\n> off by one/);
  assert.match(brief, /- \[polish\] code-review, README\.md:3:\n\n> a missing space in the table/);
  assert.doesNotMatch(brief, /A hint from the person/);
});

test('R3.2: a reply in words is a granted round with the finding and the reply as a quoted hint', async (t) => {
  const w = await findingsWorld(t, { reviews: [open(), open(), REVIEW_CLEAN], answers: [() => 'Count from zero in the loop.'] });
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.granted, 1);
  const brief = briefOf(w, 2);
  assert.match(brief, /> off by one/);
  assert.match(brief, /### A hint from the person who answered egon's question about the findings of the review \(fake, Boris\)\n\n> Count from zero in the loop\./);
});

test('R3.3: clean after the granted round: the new commit, a second review comment, the merge', async (t) => {
  const w = await findingsWorld(t, { reviews: [open(), open(), REVIEW_CLEAN], answers: [() => options().round] });
  assert.equal((await w.run()).end, 'idle');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(w.channel.asked.length, 1);
  const pr = w.fake.prs[0];
  assert.equal(w.fake.prs.length, 1);
  assert.equal(pr?.state, 'MERGED');
  const reviews = reviewComments(w);
  assert.equal(reviews.length, 2);
  assert.ok(reviews[1]?.startsWith(`## Review of ${state?.reviewed?.sha.slice(0, 7)}\n\nNo finding needs a fix.`), reviews[1]);
  assert.equal(pr?.comments.at(-1), reviews[1]);
  assert.match(pr?.body ?? '', /## Questions and answers[\s\S]*Answer \(fake, Boris\):\n\n> One more fix round/);
});

test('R3.4: findings again: the new commit on the same PR with its review, and a second question', async (t) => {
  const heads: string[] = [];
  const w: World = await findingsWorld(t, {
    answers: [
      () => {
        heads.push(readFrState(w.r, '0001')?.reviewed?.sha ?? '');
        return options().round;
      },
      stopRun,
    ],
  });
  await assert.rejects(w.run(), new RegExp(STOPPED));
  const head = readFrState(w.r, '0001')?.reviewed?.sha ?? '';
  assert.notEqual(head, heads[0]);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), head);
  assert.equal(w.fake.prs.length, 1);
  assert.ok(reviewComments(w)[1]?.startsWith(`## Review of ${head.slice(0, 7)}\n\nFindings that need a fix round.`));
  assert.equal(askComments(w).length, 2);
  assert.equal(w.channel.asked.length, 2);
  assert.notEqual(w.channel.asked[0]?.id, w.channel.asked[1]?.id);
  assert.match(w.channel.asked[1]?.text ?? '', /\b2 fix round\(s\)/);
  assert.ok(w.channel.asked[1]?.text.includes(head.slice(0, 7)));
});

test('R3: a granted round without a commit: asked again for the commit as it is, without a new review', async (t) => {
  const w = await findingsWorld(t, { answers: [() => options().round, stopRun], idle: [2] });
  await assert.rejects(w.run(), new RegExp(STOPPED));
  assert.deepEqual(kinds(w), ['build', 'review', 'build', 'review', 'build']);
  const head = readFrState(w.r, '0001')?.reviewed?.sha ?? '';
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), head);
  assert.deepEqual(reviewComments(w).map((c) => c.split('\n')[0]), [`## Review of ${head.slice(0, 7)}`, `## Review of ${head.slice(0, 7)}`]);
  assert.equal(w.channel.asked.length, 2);
  assert.match(w.channel.asked[1]?.text ?? '', /\b2 fix round\(s\)/);
});

test('R3.5: block: stop 7, the evidence with the findings but no polish, the PR closed with that reason', async (t) => {
  const w = await findingsWorld(t, { reviews: [open({ findings: [POLISH, FIX], weakening: [WEAK] })], answers: [() => options().block] });
  assert.equal((await w.run()).end, 'idle');
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 7/);
  assert.ok(blocked.includes(`> After 1 fix round(s):\n> ${LINE}\n> weakening, ${WEAK.hit}: ${WEAK.reason}\n`), blocked);
  assert.ok(!blocked.includes(POLISH.text), blocked);
  assert.equal(w.fake.prs[0]?.state, 'CLOSED');
  assert.match(comments(w).at(-1) ?? '', /^Blocked\.\n/);
  assert.ok(comments(w).at(-1)?.includes(LINE));
  const stopped = w.channel.notices.find((n) => n.event === 'stopped');
  assert.ok(!`${stopped?.line}\n${stopped?.next}`.includes(FIX.text), 'nothing of the finding in the notice');
});

test('R3.6: nobody answers: stop 11, the evidence with how long and the finding, the PR closed', async (t) => {
  const w = await findingsWorld(t, { reviews: [open({ findings: [POLISH, FIX] })], profile: `${VERIFY}\nlimits:\n  fix_rounds: 1\n  answer_hours: 1` });
  await w.run();
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 11/);
  assert.match(blocked, /stayed open for 1 hours/);
  assert.ok(blocked.includes(`After 1 fix round(s):\n> ${LINE}`), blocked);
  assert.ok(!blocked.includes(POLISH.text), blocked);
  assert.equal(w.fake.prs[0]?.state, 'CLOSED');
});

test('R3.7: a person merges the PR while the question is open: the FR is complete, nothing granted, nothing blocked', async (t) => {
  const w = await findingsWorld(t);
  let merged = false;
  const sleep = async (ms: number) => {
    w.clock.t += ms;
    if (merged || w.channel.asked.length === 0) return;
    merged = true;
    await w.mergeByHand(1);
  };
  assert.equal((await w.run(undefined, { sleep })).end, 'idle');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(state?.postMerged?.ok, true);
  assert.equal(state?.granted, undefined);
  assert.equal(state?.fixRound, 1);
  assert.equal(state?.questions[0]?.ended?.why, 'merged');
  assert.equal(w.fake.prs.length, 1, 'no blocking PR');
  assert.ok(!w.channel.events().includes('stopped'));
});

/** GitHub refuses every comment whose body `refused` names, until `heal`. */
function refusing(w: World, refused: (body: string) => boolean): { heal: () => void } {
  const gh = w.ctx.gh;
  Object.assign(w.ctx, {
    gh: new Gh(w.ctx.config.bins.gh, w.ctx.config.env, async (command, args, o) =>
      args.some((x) => x.endsWith('/comments')) && refused(String(o?.input ?? '')) ? result('', 1, 'the network is down') : w.fake.runner(command, args, o),
    ),
  });
  return { heal: () => Object.assign(w.ctx, { gh }) };
}

test('the comment that says egon asks holds no question up, and is written while egon waits', async (t) => {
  const w = await findingsWorld(t);
  const github = refusing(w, (body) => body.includes('egon asks'));
  let polls = 0;
  let written = -1;
  w.channel.answer = () => {
    polls += 1;
    if (polls === 3) github.heal();
    if (polls < 5) return undefined;
    written = askComments(w).length;
    return { text: options().block, sender: 'boris', at: new Date(w.clock.t).toISOString() };
  };
  await w.run();
  assert.equal(w.channel.asked.length, 1);
  assert.equal(written, 1, 'written once, before the answer');
  assert.equal(readEvents(w.r).filter((e) => e.event === 'findings-comment-failed').length, 1, 'logged once for the row');
});

test('an answer a run broke on is carried out by the next one: no second question, no second push', async (t) => {
  const w = await findingsWorld(t, { answers: [() => options().block] });
  const github = refusing(w, (body) => body.includes('Blocked.'));
  await assert.rejects(w.run());
  assert.equal(readFrState(w.r, '0001')?.questions[0]?.answer?.text, options().block);
  github.heal();
  assert.equal((await w.run()).end, 'idle');
  assert.match(await blockedFr(w), /Stop condition 7/);
  assert.equal(w.channel.asked.length, 1);
  assert.equal(reviewComments(w).length, 1);
});
