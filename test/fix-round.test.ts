// A fix round continues the build session, and a session is counted once (ADR-004 §2.7, FR 0027).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLaunch } from '../core/run.ts';
import { counted, totalsOf } from '../core/session-run.ts';
import { claudeArgs } from '../core/sessions.ts';
import { readFrState, type SessionRecord, type TokenUsage } from '../core/state.ts';
import { readEvents } from './helpers/events.ts';
import { makeWorld, REVIEW_CLEAN, stream, type World } from './helpers/run-world.ts';

const FINDING = { ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [{ level: 'fix', source: 'tests', where: 'src/a.test.ts', text: 'T2 is missing' }] };
/** The claude calls of the build sessions, in order. */
const builds = (w: World) => w.calls.filter((c) => (c.args[1] ?? '').startsWith('/egon:build'));
const arg = (args: readonly string[], flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const usage = (n: number): TokenUsage => ({ input: n, cacheRead: 10 * n, cacheWrite: n, output: n });
/** modelUsage as Claude Code reports it: totals over the session's history. */
const models = (n: number, cost: number) => ({ modelUsage: { m: { inputTokens: n, cacheReadInputTokens: 10 * n, cacheCreationInputTokens: n, outputTokens: n, costUSD: cost } } });

/** A world whose review sends the FR back `rounds` times, then passes. */
async function sentBack(t: Parameters<typeof makeWorld>[0], rounds: number, build?: (w: World, n: number, sessionId: string) => unknown) {
  const w = await makeWorld(t);
  let reviews = 0;
  let built = 0;
  w.script = async (s) => {
    if (s.kind === 'review') {
      reviews += 1;
      return reviews <= rounds ? FINDING : REVIEW_CLEAN;
    }
    built += 1;
    const own = build?.(w, built, s.sessionId);
    if (own !== undefined) return own;
    await w.build(s.cwd, reviews === 0 ? undefined : { 'src/a.ts': `export const a = ${reviews + 1};\n` });
    return { status: 'done', summary: 'built a' };
  };
  return w;
}

test('R1.1, R1.3: round 1 forks round 0\'s build session under an ID of its own, with the flags of a new session', async (t) => {
  const w = await sentBack(t, 1);
  assert.equal((await w.run()).end, 'idle');
  const [first, second] = builds(w);
  assert.ok(first && second);
  assert.equal(builds(w).length, 2);
  const id0 = arg(first.args, '--session-id');
  const id1 = arg(second.args, '--session-id');
  assert.equal(first.args.includes('--resume'), false, 'the first build is a new session');
  assert.equal(arg(second.args, '--resume'), id0);
  assert.ok(second.args.includes('--fork-session'));
  assert.notEqual(id1, id0);
  assert.equal(second.args[1], '/egon:build 0001', 'the fixed slash command, as for a new session');
  // Everything else is a new session's: model, effort, permission mode, settings, plugin dir, isolation.
  const rest = (args: readonly string[]) => args.filter((a, i) => !['--session-id', '--resume', '--fork-session'].includes(a) && !['--session-id', '--resume'].includes(args[i - 1] ?? ''));
  assert.deepEqual(rest(second.args), rest(first.args));
  for (const flag of ['--model', '--effort', '--permission-mode', '--settings', '--plugin-dir', '--setting-sources', '--strict-mcp-config']) assert.ok(second.args.includes(flag), flag);
  assert.deepEqual(second.options.env, first.options.env);

  const sessions = (readFrState(w.r, '0001')?.sessions ?? []).filter((s) => s.kind === 'build');
  assert.deepEqual(sessions.map((s) => [s.round, s.id, s.continues, s.outcome]), [[0, id0, undefined, 'done'], [1, id1, id0, 'done']]);
  assert.notEqual(sessions[0]?.log, sessions[1]?.log, 'a log of its own');
  assert.ok(readEvents(w.r).some((e) => e.event === 'session-start' && e.detail?.includes(`build ${id1} (continues ${id0}, `)));
  // The review is a fresh session, both times.
  assert.equal(w.calls.filter((c) => (c.args[1] ?? '').startsWith('/egon:review')).every((c) => !c.args.includes('--resume')), true);
});

test('R1.2: round 2 continues round 1\'s session, not round 0\'s', async (t) => {
  const w = await makeWorld(t, { profile: `---\ncommands:\n  verify: "test ! -e src/a.test.ts || test -f src/a.ts"\nlimits:\n  fix_rounds: 3\n---\n\nProject instructions.\n` });
  let reviews = 0;
  w.script = async (s) => {
    if (s.kind === 'review') {
      reviews += 1;
      return reviews <= 2 ? FINDING : REVIEW_CLEAN;
    }
    await w.build(s.cwd, reviews === 0 ? undefined : { 'src/a.ts': `export const a = ${reviews + 1};\n` });
    return { status: 'done', summary: 'built a' };
  };
  assert.equal((await w.run()).end, 'idle');
  const ids = builds(w).map((c) => arg(c.args, '--session-id'));
  assert.equal(ids.length, 3);
  assert.deepEqual(builds(w).map((c) => arg(c.args, '--resume')), [undefined, ids[0], ids[1]]);
});

test('R2.1: a continued session that ends without a status: the event says so, and a new session builds the round', async (t) => {
  const w = await sentBack(t, 1, (_w, n, sessionId) => (n === 2 ? stream(sessionId, undefined) : undefined));
  assert.equal((await w.run()).end, 'idle');
  const calls = builds(w);
  assert.equal(calls.length, 3);
  assert.ok(calls[1]?.args.includes('--fork-session'));
  assert.equal(calls[2]?.args.includes('--resume'), false, 'the fallback is a new session');
  assert.equal(calls[2]?.args.includes('--fork-session'), false);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete');
  assert.deepEqual(state?.sessions.filter((s) => s.kind === 'build').map((s) => [s.round, s.outcome, s.continues !== undefined]), [[0, 'done', false], [1, 'failed', true], [1, 'done', false]]);
  const fell = readEvents(w.r).filter((e) => e.event === 'build-continue-failed');
  assert.equal(fell.length, 1);
  assert.match(fell[0]?.detail ?? '', /^round 1: .* continued .*; a new session builds the round$/);
});

test('R2: which session a round starts from: the last build that ended with done, and a new one where none can be continued', () => {
  const s = (over: Partial<SessionRecord>): SessionRecord => ({ kind: 'build', id: 'x', round: 0, startedAt: 't', ...over });
  // The first build, and a state without a build that ended with done.
  assert.deepEqual(buildLaunch({ sessions: [], fixRound: 0 }, 'n'), { kind: 'start', sessionId: 'n' });
  assert.deepEqual(buildLaunch({ sessions: [s({ id: 'r', kind: 'review', outcome: 'done' }), s({ id: 'a', outcome: 'failed' })], fixRound: 1 }, 'n'), { kind: 'start', sessionId: 'n' });
  // The last done build, whatever came after it in another kind.
  const done = [s({ id: 'a', outcome: 'done' }), s({ id: 'r', kind: 'review', outcome: 'done' }), s({ id: 'b', round: 1, outcome: 'done' }), s({ id: 'r2', kind: 'review', round: 1, outcome: 'done' })];
  assert.deepEqual(buildLaunch({ sessions: done, fixRound: 2 }, 'n'), { kind: 'continue', sessionId: 'n', from: 'b' });
  // A session of this round failed already: once per round, the next is new.
  assert.deepEqual(buildLaunch({ sessions: [...done, s({ id: 'c', round: 2, outcome: 'failed', continues: 'b' })], fixRound: 2 }, 'n'), { kind: 'start', sessionId: 'n' });
  // A failure of an earlier round does not keep this one from continuing.
  assert.deepEqual(buildLaunch({ sessions: [s({ id: 'a', outcome: 'done' }), s({ id: 'f', round: 1, outcome: 'failed' }), s({ id: 'b', round: 1, outcome: 'done' })], fixRound: 2 }, 'n'), { kind: 'continue', sessionId: 'n', from: 'b' });
});

test('the arguments of a fork: its own ID first, then the session it continues; a resume stays a resume', () => {
  const flags = { pluginDirs: ['/p'], settingsFile: '/s.json', permissionMode: 'auto' as const, model: 'sonnet', effort: 'medium' as const, schema: {} };
  assert.deepEqual(claudeArgs('/egon:build 0001', { kind: 'continue', sessionId: 'new', from: 'old' }, flags).slice(0, 7), ['-p', '/egon:build 0001', '--session-id', 'new', '--resume', 'old', '--fork-session']);
  assert.deepEqual(claudeArgs('x', { kind: 'resume', sessionId: 'old' }, flags).slice(0, 4), ['-p', 'x', '--resume', 'old']);
  assert.equal(claudeArgs('x', { kind: 'resume', sessionId: 'old' }, flags).includes('--fork-session'), false);
  assert.deepEqual(claudeArgs('x', { kind: 'start', sessionId: 'a' }, flags).slice(0, 4), ['-p', 'x', '--session-id', 'a']);
  // An ID from a run state someone edited never reads as a flag.
  assert.throws(() => claudeArgs('x', { kind: 'continue', sessionId: 'new', from: '--dangerously-skip-permissions' }, flags), /is not a session ID/);
  assert.throws(() => claudeArgs('x', { kind: 'resume', sessionId: '-p' }, flags), /is not a session ID/);
});

test('R3.1: a session resumed after a question is counted once: the second run\'s total holds the first', () => {
  const base: SessionRecord = { kind: 'build', id: 'a', round: 0, startedAt: 't', runs: 1 };
  const first = { ...base, ...counted(base, { tokens: 1300, usage: usage(100), costUsd: 0.1, cumulative: true }) };
  assert.equal(first.costUsd, 0.1);
  assert.equal(first.tokens, 1300);
  const second = { ...first, runs: 2, ...counted({ ...first, runs: 2 }, { tokens: 1820, usage: usage(140), costUsd: 0.14, cumulative: true }) };
  assert.equal(second.costUsd?.toFixed(2), '0.14', 'not 0.24');
  assert.equal(second.tokens, 1820);
  assert.deepEqual(second.usage, usage(140));
  assert.deepEqual(second.totals, { tokens: 1820, usage: usage(140), costUsd: 0.14 });
});

test('R3.2: a continued round counts what it used itself; its parent keeps its own, and the sum is what claude reported', () => {
  const parent: SessionRecord = { kind: 'build', id: 'a', round: 0, startedAt: 't', runs: 1, tokens: 3900, usage: usage(300), costUsd: 0.3, totals: { tokens: 3900, usage: usage(300), costUsd: 0.3 } };
  const fork: SessionRecord = { kind: 'build', id: 'b', round: 1, startedAt: 't', runs: 1, continues: 'a', inherited: totalsOf(parent) };
  const done = { ...fork, ...counted(fork, { tokens: 5460, usage: usage(420), costUsd: 0.42, cumulative: true }) };
  assert.equal(done.costUsd?.toFixed(2), '0.12');
  assert.equal(done.tokens, 1560);
  assert.deepEqual(done.usage, usage(120));
  assert.equal(((parent.costUsd ?? 0) + (done.costUsd ?? 0)).toFixed(2), '0.42');
  // Round 2 continues round 1: what it inherits is round 1's total, the whole history.
  assert.deepEqual(totalsOf(done), { tokens: 5460, usage: usage(420), costUsd: 0.42 });
});

test('R3.3: a record of an earlier release keeps its figures; figures that are no totals are added; never a negative number', () => {
  // Written before totals were kept: one run, 0.10. Its next run reports 0.14 over the history.
  const old: SessionRecord = { kind: 'build', id: 'a', round: 0, startedAt: 't', runs: 2, tokens: 1300, usage: usage(100), costUsd: 0.1 };
  const next = { ...old, ...counted(old, { tokens: 1820, usage: usage(140), costUsd: 0.14, cumulative: true }) };
  assert.equal(next.costUsd?.toFixed(2), '0.14');
  // A total below the last one known is the run's own (a Claude Code that starts over): added.
  const over = { ...next, ...counted(next, { tokens: 130, usage: usage(10), costUsd: 0.01, cumulative: true }) };
  assert.equal(over.costUsd?.toFixed(2), '0.15');
  assert.equal(over.tokens, 1950);
  // From `usage` alone the figures are the run's own.
  const plain = { ...old, ...counted(old, { tokens: 26, usage: usage(2), costUsd: 0.02, cumulative: false }) };
  assert.equal(plain.costUsd?.toFixed(2), '0.12');
  assert.equal(plain.totals, undefined);
  assert.deepEqual(counted(old, undefined), {});
  // Totals in a run state someone edited: not whole, so none; the session's end never throws on them.
  const broken = { ...old, totals: { tokens: 5 } } as unknown as SessionRecord;
  assert.equal({ ...broken, ...counted(broken, { tokens: 1820, usage: usage(140), costUsd: 0.14, cumulative: true }) }.costUsd?.toFixed(2), '0.14');
});

test('R3.2 in a run: the records of two rounds add up to the total the last session reported', async (t) => {
  const w = await sentBack(t, 1);
  let n = 0;
  const script = w.script;
  w.script = async (s) => {
    const out = await script(s);
    if (s.kind !== 'build') return out;
    n += 1;
    // Round 0 ends at 0.30 over its history; round 1, its fork, at 0.42.
    return stream(s.sessionId, out, n === 1 ? models(300, 0.3) : models(420, 0.42));
  };
  assert.equal((await w.run()).end, 'idle');
  const sessions = (readFrState(w.r, '0001')?.sessions ?? []).filter((s) => s.kind === 'build');
  assert.deepEqual(sessions.map((s) => s.costUsd?.toFixed(2)), ['0.30', '0.12']);
  assert.deepEqual(sessions.map((s) => s.tokens), [3900, 1560]);
  assert.deepEqual(sessions[1]?.inherited, { tokens: 3900, usage: usage(300), costUsd: 0.3 });
});

test('R1.4: a continued session that asks is resumed by its own ID with the answer, and stays what it continues', async (t) => {
  const w = await sentBack(t, 1);
  w.channel.answer = () => ({ text: '80 characters', sender: 'boris', at: '2026-12-01T09:30:00Z' });
  const script = w.script;
  let asked = false;
  w.script = async (s) => {
    // Round 1's build, the fork, asks once; its resume builds.
    if (s.kind === 'build' && builds(w).length === 2 && !asked) {
      asked = true;
      return stream(s.sessionId, { status: 'question', question: { text: 'Default length?', context: 'T3', options: ['40', '80'] } }, models(420, 0.42));
    }
    if (s.kind === 'resume') {
      await w.build(s.cwd, { 'src/a.ts': 'export const a = 2;\n' });
      return stream(s.sessionId, { status: 'done', summary: 'built a' }, models(500, 0.5));
    }
    const out = await script(s);
    return s.kind === 'build' ? stream(s.sessionId, out, models(300, 0.3)) : out;
  };
  assert.equal((await w.run()).end, 'idle');
  const fork = builds(w)[1];
  const forkId = arg(fork?.args ?? [], '--session-id');
  const resumed = w.calls.find((c) => c.args[2] === '--resume');
  assert.ok(resumed);
  assert.equal(resumed.args[3], forkId, 'by the fork\'s own ID');
  assert.equal(resumed.args.includes('--fork-session'), false);
  const sessions = (readFrState(w.r, '0001')?.sessions ?? []).filter((s) => s.kind === 'build');
  assert.equal(sessions.length, 2);
  assert.equal(sessions[1]?.continues, sessions[0]?.id);
  assert.equal(sessions[1]?.runs, 2);
  // 0.30 for round 0; the fork's history ends at 0.50, so its own two runs are 0.20.
  assert.deepEqual(sessions.map((s) => s.costUsd?.toFixed(2)), ['0.30', '0.20']);
  assert.deepEqual(sessions[1]?.inherited, { tokens: 3900, usage: usage(300), costUsd: 0.3 });
});

test('R3.3: figures that are the run\'s own move a kept total on; a fork that reports less than it inherited counts nothing for that run', () => {
  const kept: SessionRecord = { kind: 'build', id: 'a', round: 0, startedAt: 't', runs: 1, tokens: 1300, usage: usage(100), costUsd: 0.1, totals: { tokens: 1300, usage: usage(100), costUsd: 0.1 } };
  const plain = { ...kept, ...counted(kept, { tokens: 26, usage: usage(2), costUsd: 0.02, cumulative: false }) };
  assert.deepEqual({ ...plain.totals, costUsd: plain.totals?.costUsd?.toFixed(2) }, { tokens: 1326, usage: usage(102), costUsd: '0.12' });
  const next = { ...plain, ...counted(plain, { tokens: 1924, usage: usage(148), costUsd: 0.15, cumulative: true }) };
  assert.equal(next.tokens, 1924, 'the run without totals is not counted again');
  assert.equal(next.costUsd?.toFixed(2), '0.15');

  // The parent's record of an earlier release says 0.24 for a history of 0.14.
  const fork: SessionRecord = { kind: 'build', id: 'b', round: 1, startedAt: 't', runs: 1, continues: 'a', inherited: { tokens: 3120, usage: usage(240), costUsd: 0.24 } };
  const first = { ...fork, ...counted(fork, { tokens: 2600, usage: usage(200), costUsd: 0.2, cumulative: true }) };
  assert.equal(first.tokens, 0);
  assert.equal(first.costUsd, 0);
  assert.deepEqual(first.totals, { tokens: 2600, usage: usage(200), costUsd: 0.2 });
  // From then on its runs are told by the total it kept.
  const second = { ...first, runs: 2, ...counted({ ...first, runs: 2 }, { tokens: 2990, usage: usage(230), costUsd: 0.23, cumulative: true }) };
  assert.equal(second.costUsd?.toFixed(2), '0.03');
});
