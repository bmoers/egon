import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { follow, followAll } from '../core/commands/watch.ts';
import { locateRepo } from '../core/repo.ts';
import { setWatch } from '../core/runstate.ts';
import { initialFrState, logDir, readFrState, writeFrState, type FrState } from '../core/state.ts';
import { testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';

const line = (o: unknown) => `${JSON.stringify(o)}\n`;

test('watch follows a session as its log grows, then the FR to its end', async (t) => {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const dir = logDir(r, '0001');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, 'session-build-abc.jsonl');
  writeFileSync(log, line({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', claude_code_version: '2.1.334' }));
  const base: FrState = initialFrState({ id: '0001', base: 'main', baseSha: 'abc', worktree: '/w', startedAt: '2026-12-02T00:00:00Z' });
  writeFrState(r, { ...base, sessions: [{ kind: 'build', id: 'abcdef1234', round: 0, startedAt: '2026-12-02T00:00:01Z', log }] } as FrState);

  let looks = 0;
  await follow(ctx, r, '0001', {
    sleep: async () => {
      looks += 1;
      // The session writes a tool call; on the next look it ends with a partial line flushed.
      if (looks === 1) appendFileSync(log, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } })}\n{"type":"res`);
      if (looks === 2) {
        appendFileSync(log, `ult","subtype":"success","is_error":false,"duration_ms":4000}\n`);
        const s = readFrState(r, '0001') as FrState;
        writeFrState(r, { ...s, status: 'complete', stage: 'deploy', sessions: s.sessions.map((x) => ({ ...x, endedAt: '2026-12-02T00:00:05Z' })) } as FrState);
      }
    },
    stop: () => looks > 5,
  });
  assert.deepEqual(ctx.captured.stdout, [
    'FR 0001: build session abcdef12, round 0',
    '  started: claude-opus-5-5, Claude Code 2.1.334',
    '  → Bash: npm test',
    '  ended after 4 s: success',
    '  — session ended',
    'FR 0001: deploy / complete',
  ]);
});

test('watch without an ID stays open: it says what the run waits for, follows the FR that starts, then waits for the next', async (t) => {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const dir = logDir(r, '0001');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, 'session-build-abc.jsonl');
  const base: FrState = initialFrState({ id: '0001', base: 'main', baseSha: 'abc', worktree: '/w', startedAt: '2026-12-02T00:00:00Z' });

  let looks = 0;
  await followAll(ctx, r, {
    sleep: async () => {
      looks += 1;
      // A run starts and watches with nothing to take.
      if (looks === 1) {
        writeFileSync(join(r.stateDir, 'lock'), JSON.stringify({ pid: process.pid, host: 'test', command: 'run', since: '2026-12-02T00:00:00Z' }));
        setWatch(r, { since: '2026-12-02T00:00:00Z', next: '2026-12-02T00:02:00Z', end: 'idle', message: 'nothing to take' });
      }
      // It takes an FR, whose session then ends, and the FR with it.
      if (looks === 3) {
        writeFileSync(log, line({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', claude_code_version: '2.1.334' }));
        writeFrState(r, { ...base, sessions: [{ kind: 'build', id: 'abcdef1234', round: 0, startedAt: '2026-12-02T00:00:01Z', log }] } as FrState);
      }
      if (looks === 4) {
        appendFileSync(log, line({ type: 'result', subtype: 'success', is_error: false, duration_ms: 4000 }));
        const s = readFrState(r, '0001') as FrState;
        writeFrState(r, { ...s, status: 'complete', stage: 'deploy', sessions: s.sessions.map((x) => ({ ...x, endedAt: '2026-12-02T00:00:05Z' })) } as FrState);
      }
    },
    stop: () => looks > 6,
  });
  assert.deepEqual(ctx.captured.stdout, [
    'no run is active; waiting for one',
    // Said once while it lasts, and again after the FR.
    'waiting for the next FR; the run says: nothing to take',
    'FR 0001: build session abcdef12, round 0',
    '  started: claude-opus-5-5, Claude Code 2.1.334',
    '  ended after 4 s: success',
    '  — session ended',
    'FR 0001: deploy / complete',
    'waiting for the next FR; the run says: nothing to take',
  ]);
});
