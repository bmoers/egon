// Red CI on an FR's commit (ADR-004 §2.7, ADR-008 §2.1): the log reaches the fix round, and red
// CI egon cannot explain or fix is a question to a person, with the PR open (Boris, 2026-12-14).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AskedQuestion } from '../core/channels.ts';
import { MESSAGES } from '../core/i18n.ts';
import { readFrState, updateFrState } from '../core/state.ts';
import { readBlockState } from '../core/steps/block.ts';
import { profileText } from './helpers/fr.ts';
import { originAway } from './helpers/repo.ts';
import { makeWorld, REVIEW_CLEAN, VERIFY, type World } from './helpers/run-world.ts';

const RED = { name: 'quality', conclusion: 'failure', id: 7, run: 4711 };
const GREEN = { name: 'quality', id: 8, run: 4711 };
const LOG = 'npm test\n\u001b[31mnot ok 1 - T1 counts the words\u001b[0m\n# pass 0, fail 1';
const LINK = 'https://github.test/o/r/actions/runs/4711/job/7';
const O = MESSAGES.en.ci.options;

/** A fix of the session's own in its clone. */
async function fix(w: World, cwd: string, text = 'export const a = 2;\n'): Promise<void> {
  writeFileSync(join(cwd, 'src/a.ts'), text);
  await w.repo.git.out(['commit', '--quiet', '-am', 'fix: a'], { cwd });
}

function events(w: World): string {
  return readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8');
}

function briefOf(w: World, n: number): string {
  const brief = readFrState(w.r, '0001')?.sessions[n]?.brief ?? '';
  return readFileSync(brief, 'utf8');
}

/** The blocked FR: on the blocking PR's branch (its CI may be as red as the FR's). */
async function blockedFr(w: World): Promise<string> {
  return w.fake.git.out(['show', 'fr/0001-block:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
}

test('a red check with a log that can be read and a real failure goes to a fix round as before, the log in the brief', async (t) => {
  const w = await makeWorld(t);
  w.fake.defaultChecks = [RED];
  w.fake.jobLogs.set(7, LOG);
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    if (builds === 1) await w.build(s.cwd);
    else {
      await fix(w, s.cwd);
      w.fake.defaultChecks = [GREEN];
    }
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.channel.asked.length, 0, 'no question');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  const brief = briefOf(w, 2);
  assert.match(brief, /### CI check quality: failure\n\nLink: https:\/\/github\.test\/o\/r\/actions\/runs\/4711\/job\/7\n\negon's own verify was green on the code of this commit\.\n\n> npm test\n> not ok 1 - T1 counts the words\n> # pass 0, fail 1/);
  assert.doesNotMatch(brief, /\u001b|\(no output\)/);
});

test('a log that cannot be read is a question, not a blind fix round; the PR stays open, and block is stop 12 with the link', async (t) => {
  const w = await makeWorld(t);
  w.fake.defaultChecks = [RED]; // no log for job 7: GitHub answers 404
  let open: { state?: string; comments: number } | undefined;
  w.channel.answer = (q) => {
    open = { state: w.fake.prs[0]?.state, comments: w.fake.prs[0]?.comments.length ?? 0 };
    return { text: O.block, sender: 'boris', at: '2026-12-01T10:00:00Z' };
  };
  w.script = async (s) => (s.kind === 'review' ? REVIEW_CLEAN : (await w.build(s.cwd), { status: 'done', summary: 'a' }));
  await w.run();
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review'], 'no build round without the log');
  const q = w.channel.asked[0] as AskedQuestion;
  assert.match(q.text, /^CI is red on [0-9a-f]{7} \(quality\), and egon could not read the log\. How should egon continue\?$/);
  assert.match(q.context, new RegExp(`^Run: ${LINK.replace(/[./]/g, '\\$&')}\\. The log's lines and what egon tried: https://github\\.test/o/r/pull/1\\.`));
  assert.deepEqual(q.options, [O.rerun, O.round, O.block]);
  assert.deepEqual(open, { state: 'OPEN', comments: 2 }, 'the PR open while egon waits, with the review comment and the question comment');
  const comment = w.fake.prs[0]?.comments[1] ?? '';
  assert.match(comment, /^## Red CI on [0-9a-f]{40}: egon asks\n\negon could not read the log of a red job/);
  assert.match(comment, /The log could not be read:\n\n```text\nGitHub answered HTTP 404 Not Found\n```/);
  assert.match(events(w), /"event":"ci-log-unreadable","fr":"0001","detail":"quality: GitHub answered HTTP 404 Not Found"/);
  assert.match(events(w), /"event":"ci-answer","fr":"0001","detail":"block"/);
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 12: a person chose to block the FR: a check stayed red that egon could neither explain nor fix, or its pull request was closed without a merge\./);
  assert.ok(blocked.includes(`> ${LINK}`), 'the link in the evidence');
  assert.match(blocked, /> The log could not be read: GitHub answered HTTP 404 Not Found/);
});

test('fix rounds used up with red CI left: a question; a reply in words is one more round with it as a hint', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  fix_rounds: 1`) });
  w.fake.defaultChecks = [RED];
  w.fake.jobLogs.set(7, LOG);
  w.channel.answer = () => ({ text: 'The teardown races: await pool.end() first.', sender: 'boris', by: 'Boris', at: '2026-12-01T10:00:00Z' });
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    if (builds === 1) await w.build(s.cwd);
    else if (builds === 2) await fix(w, s.cwd);
    else {
      await fix(w, s.cwd, 'export const a = 3;\n');
      w.fake.defaultChecks = [GREEN];
    }
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.equal(w.channel.asked.length, 1);
  assert.match(w.channel.asked[0]?.text ?? '', /^CI is still red on [0-9a-f]{7} \(quality\) after 1 fix round\(s\)\./);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.granted, 1);
  assert.equal(state?.fixRound, 2);
  assert.match(briefOf(w, 4), /### A hint from the person who answered egon's question about the red check \(fake, Boris\)\n\n> The teardown races: await pool\.end\(\) first\./);
  assert.match(briefOf(w, 4), /> not ok 1 - T1 counts the words/);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

test('a CI round without a commit is asked about; re-run waits for the new attempt and merges', async (t) => {
  const w = await makeWorld(t);
  w.fake.defaultChecks = [RED];
  w.fake.jobLogs.set(7, 'Error: Connection terminated\n# pass 312, fail 0, 1 error');
  let reruns = 0;
  w.channel.answer = () => ({ text: O.rerun, sender: 'boris', at: '2026-12-01T10:00:00Z' });
  w.fake.onChecksRead = () => {
    // The person re-runs the job a while after the answer: until then the old run is still red.
    if (readFrState(w.r, '0001')?.rerun && (reruns += 1) === 3) w.fake.defaultChecks = [GREEN];
  };
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    if (builds === 1) await w.build(s.cwd);
    return { status: 'done', summary: 'verify is green here; the log names nothing in the code' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review', 'build'], 'no further session after the re-run');
  assert.match(w.channel.asked[0]?.text ?? '', /and the build session of fix round 1 changed nothing\. How should egon continue\?$/);
  assert.match(w.fake.prs[0]?.comments[1] ?? '', /What the build session said, quoted:\n\n> verify is green here; the log names nothing in the code/);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal(readFrState(w.r, '0001')?.rerun, undefined);
  assert.match(events(w), /"event":"ci-question","fr":"0001","detail":"unchanged: quality on [0-9a-f]{7}"/);
});

test('a stop of the build session in a CI round without a commit is asked about, not carried out; one more round goes on', async (t) => {
  const w = await makeWorld(t);
  w.fake.defaultChecks = [RED];
  w.fake.jobLogs.set(7, LOG);
  w.channel.answer = () => ({ text: O.round, sender: 'boris', at: '2026-12-01T10:00:00Z' });
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    if (builds === 1) await w.build(s.cwd);
    else if (builds === 2) return { status: 'stop', stop: { condition: '4', evidence: 'GitHub Actions itself seems to fail', needed: 'Check the billing.' } };
    else {
      await fix(w, s.cwd);
      w.fake.defaultChecks = [GREEN];
    }
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.match(w.channel.asked[0]?.text ?? '', /changed nothing and reported stop condition 4\./);
  assert.match(w.fake.prs[0]?.comments[1] ?? '', /The build session reported stop condition 4, quoted:\n\n> GitHub Actions itself seems to fail/);
  assert.ok(!w.channel.events().includes('stopped'));
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal(readFrState(w.r, '0001')?.granted, undefined, 'a round within the limit grants nothing');
});

test('re-run answered, but no new attempt within ci_minutes: Failed, the old run counts as not run', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  ci_minutes: 5`) });
  w.fake.defaultChecks = [RED];
  w.channel.answer = () => ({ text: O.rerun, sender: 'boris', at: '2026-12-01T10:00:00Z' });
  w.script = async (s) => (s.kind === 'review' ? REVIEW_CLEAN : (await w.build(s.cwd), { status: 'done', summary: 'a' }));
  const r = await w.run();
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
  assert.match(r.message ?? readFrState(w.r, '0001')?.failure?.message ?? '', /quality on [0-9a-f]{7} did not run again within limits\.ci_minutes after the answer to re-run it; re-run the failed jobs on GitHub, then egon resume 0001/);
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
});

test('no answer to the question about red CI: stop 11, with the link in the evidence', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nlimits:\n  answer_hours: 1`) });
  w.fake.defaultChecks = [RED];
  w.script = async (s) => (s.kind === 'review' ? REVIEW_CLEAN : (await w.build(s.cwd), { status: 'done', summary: 'a' }));
  await w.run();
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 11: a question stayed unanswered/);
  assert.ok(blocked.includes(`> ${LINK}`));
});

test('another red check than an Actions job: no re-run offered, it would end the wait at once', async (t) => {
  const w = await makeWorld(t);
  w.fake.defaultChecks = [RED];
  w.fake.onChecksRead = (sha) => w.fake.statuses.set(sha, [{ context: 'coverage', state: 'failure' }]);
  w.channel.answer = () => ({ text: O.block, sender: 'boris', at: '2026-12-01T10:00:00Z' });
  w.script = async (s) => (s.kind === 'review' ? REVIEW_CLEAN : (await w.build(s.cwd), { status: 'done', summary: 'a' }));
  await w.run();
  assert.deepEqual(w.channel.asked[0]?.options, [O.round, O.block]);
});

/** Red CI egon cannot read the log of, answered with block; `then` prepares what cuts the block off. */
async function answeredBlock(t: Parameters<typeof makeWorld>[0], then: (w: World) => void): Promise<World> {
  const w = await makeWorld(t);
  w.fake.defaultChecks = [RED];
  w.channel.answer = () => {
    then(w);
    return { text: O.block, sender: 'boris', at: '2026-12-01T10:00:00Z' };
  };
  await assert.rejects(w.run());
  assert.equal(w.channel.asked.length, 1);
  return w;
}

test("FR 0043 R2.3: a person's answer to block, cut off at the fetch, is carried out by the next run without a question or a session", async (t) => {
  let back = (): void => undefined;
  const w = await answeredBlock(t, (world) => {
    back = originAway(world.repo);
  });
  assert.equal(readFrState(w.r, '0001')?.stopping?.condition, '12');
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
  back();
  const sessions = w.sessions.length;
  await w.run();
  assert.equal(w.channel.asked.length, 1);
  assert.equal(w.sessions.length, sessions);
  assert.equal(readFrState(w.r, '0001')?.status, 'blocked');
  assert.match(await blockedFr(w), /Stop condition 12: /);
});

test("FR 0043 R4.2: GitHub refuses to close the FR's PR once the FR is blocked: said once, closed at the next run, nothing done twice", async (t) => {
  const w = await answeredBlock(t, (world) => {
    world.fake.newPrReview = 'REVIEW_REQUIRED';
    world.fake.defaultChecks = [GREEN];
    world.fake.failOn = (args) => args[3] === 'PATCH' && /\/pulls\/1$/.test(args[4] ?? '');
  });
  const comments = () => (w.fake.prs[0]?.comments ?? []).filter((c) => c.startsWith('Blocked.')).length;
  const stops = () => w.channel.events().filter((e) => e === 'stopped').length;
  const branches = () => w.repo.git.out(['for-each-ref', '--format=%(refname:short)', 'refs/heads/fr/0001', 'refs/heads/fr/0001-blocked-*'], { cwd: w.repo.work });
  assert.equal(readFrState(w.r, '0001')?.status, 'blocked');
  assert.equal(stops(), 1);
  assert.equal(comments(), 1);
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
  w.fake.failOn = undefined;
  // The second run puts away what is left, the third finds nothing to do.
  for (let run = 0; run < 2; run += 1) {
    assert.equal((await w.run()).end, 'waiting_approval');
    assert.equal(w.fake.prs[0]?.state, 'CLOSED');
    assert.equal(comments(), 1);
    assert.equal(stops(), 1);
    assert.equal(await branches(), 'fr/0001-blocked-1');
  }
});

test("FR 0043: a person merges the FR's PR before egon closed it: the FR is finished, the blocking PR dropped", async (t) => {
  const w = await answeredBlock(t, (world) => {
    world.fake.newPrReview = 'REVIEW_REQUIRED';
    world.fake.defaultChecks = [GREEN];
    world.fake.failOn = (args) => args[3] === 'PATCH' && /\/pulls\/1$/.test(args[4] ?? '');
  });
  assert.equal(readFrState(w.r, '0001')?.status, 'blocked');
  w.fake.failOn = undefined;
  await w.mergeByHand(1);
  assert.equal((await w.run()).end, 'idle');
  assert.match(events(w), /"event":"post_merge_ok","fr":"0001"/);
  assert.doesNotMatch(events(w), /"event":"released"/);
  assert.equal(w.channel.events().filter((e) => e === 'merged').length, 1);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.equal(state?.stop, undefined);
  assert.equal(readBlockState(w.r, '0001'), undefined);
  assert.equal(w.fake.prs[1]?.state, 'CLOSED');
  assert.equal(await w.fake.refSha('refs/heads/fr/0001-block'), undefined);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined);
  assert.equal(await w.repo.git.out(['for-each-ref', '--format=%(refname:short)', 'refs/heads/fr'], { cwd: w.repo.work }), '');
});

test("FR 0050: cut between the block's last two writes: the FR's PR a person merged finishes the FR, one they closed leaves it blocked with one blocking PR", async (t) => {
  for (const by of ['merge', 'close'] as const) {
    const w = await answeredBlock(t, (world) => {
      world.fake.newPrReview = 'REVIEW_REQUIRED';
      world.fake.defaultChecks = [GREEN];
      world.fake.failOn = (args) => args[3] === 'PATCH' && /\/pulls\/1$/.test(args[4] ?? '');
    });
    w.fake.failOn = undefined;
    const b = readBlockState(w.r, '0001');
    const needed = readFrState(w.r, '0001')?.stop?.needed ?? '';
    assert.ok(b);
    const evidence = 'a person chose block';
    updateFrState(w.r, '0001', ({ stop: _stop, failure: _failure, ...s }) => ({ ...s, status: 'running', stopping: { condition: '12', evidence, needed, since: w.ctx.now().toISOString(), sha: b.sha } }), w.ctx.now());
    const pr = w.fake.prs[0];
    assert.ok(pr);
    if (by === 'merge') await w.mergeByHand(1);
    else pr.state = 'CLOSED';
    assert.equal((await w.run()).end, by === 'merge' ? 'idle' : 'waiting_approval');
    const state = readFrState(w.r, '0001');
    assert.equal(state?.status, by === 'merge' ? 'complete' : 'blocked');
    assert.equal(state?.stopping, undefined);
    assert.equal(w.fake.prs.length, 2, 'no second blocking PR');
    assert.equal(w.fake.prs[1]?.state, by === 'merge' ? 'CLOSED' : 'OPEN');
  }
});
