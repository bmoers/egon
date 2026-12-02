import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { frFileProblem } from '../core/checks/scope.ts';
import { verifyFr } from '../core/checks/verify.ts';
import { main } from '../core/cli.ts';
import { EXIT, Refused } from '../core/errors.ts';
import { readFrState, updateFrState, writeFrState, type FrState } from '../core/state.ts';
import { finalize, implementationNotes, metricsOf, withNotes } from '../core/steps/finalize.ts';
import { testCtx } from './helpers/ctx.ts';
import { frText, profileText } from './helpers/fr.ts';
import { DONE_PATH, FR_PATH, makeFrWorktree } from './helpers/fr-worktree.ts';

const profile = profileText('commands:\n  verify: test -f src/a.ts');

async function built(t: Parameters<typeof makeFrWorktree>[0]) {
  const w = await makeFrWorktree(t, { state: true, profile });
  w.write({ 'src/a.test.ts': 'x\n' });
  await w.commit('test: add tests');
  w.write({ 'src/a.ts': 'export const a = 1;\n' });
  await w.commit('feat: add a');
  return w;
}

test('finalize: FR moved to done/, base bytes, one blank line, metrics block first; scope still passes', async (t) => {
  const w = await built(t);
  assert.deepEqual((await verifyFr(w.ctx, await w.open())).findings, []);
  const later = testCtx({ cwd: w.repo.work, env: w.repo.env, now: new Date('2026-12-01T09:42:20Z') });
  const r = await finalize(later, await w.open());
  assert.equal(r.committed, true);

  const done = readFileSync(join(w.worktree, DONE_PATH), 'utf8');
  assert.equal(
    done,
    `${frText()}\n## Implementation notes\n\n\`\`\`metrics\nduration_minutes: 42\nfix_rounds: 0\nstopped: 0\n\`\`\`\n`,
  );
  const files = await w.repo.git.out(['show', '--name-status', '--no-renames', '--format=%s', 'HEAD'], { cwd: w.worktree });
  assert.equal(files, `chore(fr): finalize 0001\n\nA\t${DONE_PATH}\nD\t${FR_PATH}`);

  const state = readFrState(w.r, '0001');
  assert.equal(state?.stage, 'review');
  assert.equal(state?.finalized?.sha, r.sha);
  // The review runs on this commit; the core's checks accept it as it is.
  assert.deepEqual((await verifyFr(w.ctx, await w.open())).findings, []);
});

test('finalize refuses a HEAD that is not the verified commit, and a dirty worktree', async (t) => {
  const w = await built(t);
  await assert.rejects(finalize(w.ctx, await w.open()), (e: unknown) => e instanceof Refused && /not the verified commit/.test(e.message));
  await verifyFr(w.ctx, await w.open());
  w.write({ 'src/a.ts': 'changed after verify\n' });
  await assert.rejects(finalize(w.ctx, await w.open()), /uncommitted changes/);
});

test('after a fix round the notes are rewritten from the base file', async (t) => {
  const w = await built(t);
  await verifyFr(w.ctx, await w.open());
  await finalize(w.ctx, await w.open());
  // A fix round: new code, round counted, a question answered meanwhile.
  w.write({ 'src/a.ts': 'export const a = 2;\n' });
  await w.commit('fix: correct a');
  updateFrState(w.r, '0001', (s) => ({
    ...s,
    fixRound: 1,
    sessions: [
      { kind: 'build', id: 's1', round: 0, startedAt: 'x', tokens: 1000, costUsd: 0.125 },
      { kind: 'build', id: 's2', round: 1, startedAt: 'y', tokens: 500, costUsd: 0.2 },
    ],
    questions: [
      {
        session: 's2',
        stage: 'build',
        askedAt: '2026-12-01T10:00:00Z',
        text: 'Which unit?',
        context: '',
        options: [],
        answer: { text: 'Metres.\n## Not a section\n```', sender: '42', channel: 'local', at: '2026-12-01T10:05:00Z' },
      },
    ],
  }));
  assert.deepEqual((await verifyFr(w.ctx, await w.open())).findings, []);
  const r = await finalize(w.ctx, await w.open());
  assert.equal(r.committed, true);
  assert.equal(await w.repo.git.out(['log', '-1', '--format=%s'], { cwd: w.worktree }), 'chore(fr): update notes of 0001');
  const done = readFileSync(join(w.worktree, DONE_PATH), 'utf8');
  assert.match(done, /fix_rounds: 1\ntokens: 1500\ncost_usd: 0\.33\nanswer_wait_minutes: 5\nstopped: 0\n/);
  assert.match(done, /> Metres\.\n> ## Not a section\n> ```\n$/);
  assert.equal(done.split('## Implementation notes').length, 2);
  // An answer cannot open a section or a fence: the core's own check accepts the file.
  assert.deepEqual((await verifyFr(w.ctx, await w.open())).findings, []);
});

test('the duration leaves out the pauses: Failed, a question, an approval; it stops at complete', async (t) => {
  const w = await makeFrWorktree(t, { state: true }); // started 09:00
  const at = (time: string) => new Date(`2026-12-01T${time}:00.000Z`);
  const minutes = (time: string) => metricsOf(readFrState(w.r, '0001') as never, at(time)).durationMinutes;
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'failed', failure: { at: at('09:10').toISOString(), message: 'x' } }), at('09:10'));
  assert.equal(minutes('16:00'), 10, 'Failed does not count');
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'running' }), at('16:00'));
  assert.equal(minutes('16:05'), 15);
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'waiting_input' }), at('16:05'));
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'running' }), at('16:35'));
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'waiting_approval' }), at('16:40'));
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'running' }), at('18:40'));
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'complete' }), at('18:45'));
  assert.equal(minutes('23:00'), 25, '10 + 5 + 5 + 5: the pauses and the time after complete are out');
  assert.throws(() => updateFrState(w.r, '0001', (s) => ({ ...s, status: 'running' })), /status complete -> running without a time/);
});

test('a state from before v0.1.5 on Failed: its pause starts at the failure', async (t) => {
  const w = await makeFrWorktree(t, { state: true }); // started 09:00
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'failed', failure: { at: '2026-12-01T09:10:00.000Z', message: 'x' } }), new Date('2026-12-01T09:10:00Z'));
  const { statusSince: _older, ...old } = readFrState(w.r, '0001') as FrState;
  assert.equal(metricsOf(old as never, new Date('2026-12-01T16:00:00Z')).durationMinutes, 10);
  writeFrState(w.r, old);
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'running' }), new Date('2026-12-01T16:00:00Z'));
  assert.equal(metricsOf(readFrState(w.r, '0001') as never, new Date('2026-12-01T16:05:00Z')).durationMinutes, 15);
});

test('notes and metrics, pure', () => {
  const state = {
    startedAt: '2026-12-01T09:00:00Z',
    fixRound: 2,
    sessions: [{ kind: 'build' as const, id: 'a', round: 0, startedAt: '' }],
    questions: [],
  };
  assert.deepEqual(metricsOf(state as never, new Date('2026-12-01T08:00:00Z')), { durationMinutes: 0, fixRounds: 2, stopped: 0 });
  // The sessions' own time and the wait for answers, each a measure of its own.
  const timed = {
    ...state,
    sessions: [
      { kind: 'build' as const, id: 'a', round: 0, startedAt: '', durationMs: 11_270 },
      { kind: 'build' as const, id: 'a', round: 0, startedAt: '', durationMs: 20_658 },
    ],
    questions: [{ session: 'a', stage: 'build', askedAt: '2026-12-01T09:00:00Z', sentAt: '2026-12-01T09:00:01Z', text: 'q', context: '', options: [], answer: { text: '50', sender: 'x', channel: 'telegram', at: '2026-12-01T09:13:21Z' } }],
  };
  const m = metricsOf(timed as never, new Date('2026-12-01T09:20:00Z'));
  assert.equal(m.sessionSeconds, 32);
  assert.equal(m.answerWaitMinutes, 13);
  assert.match(implementationNotes(m, []), /session_seconds: 32\nanswer_wait_minutes: 13\n/);
  const notes = implementationNotes({ durationMinutes: 1, fixRounds: 0, stopped: 0 }, [
    { session: 's', stage: 'build', askedAt: 't', text: 'Q?', context: '', options: [] },
  ]);
  assert.match(notes, /^## Implementation notes\n\n```metrics\n/);
  assert.match(notes, /Answer: none\n$/);
  const noNewline = Buffer.from('text');
  assert.equal(withNotes(noNewline, '## Implementation notes\n').toString(), 'text\n\n## Implementation notes\n');
});

test('the FR file check wants exactly one blank line before the notes', () => {
  const base = Buffer.from('x\n');
  assert.equal(frFileProblem(base, Buffer.from('x\n\n## Implementation notes\nok\n')), undefined);
  assert.match(frFileProblem(base, Buffer.from('x\n\n\n## Implementation notes\n')) ?? '', /only one blank line/);
  assert.match(frFileProblem(base, Buffer.from('x\n## Implementation notes\n')) ?? '', /only one blank line/);
});

test('finalize from the command line; refused inside a session', async (t) => {
  const w = await built(t);
  const person = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['verify', '0001'], person), EXIT.ok);
  assert.equal(await main(['finalize', '0001'], person), EXIT.ok);
  assert.match(person.captured.stdout.join('\n'), /finalized 0001 at [0-9a-f]{7}/);
  const session = testCtx({ cwd: w.worktree, env: { ...w.repo.env, EGON_SESSION: 'review' } });
  assert.equal(await main(['finalize', '0001'], session), EXIT.refused);
});
