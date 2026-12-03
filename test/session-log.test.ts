import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeEvent, lastSteps, oneLine, runningSession } from '../core/session-log.ts';
import type { FrState } from '../core/state.ts';
import { tempDir } from './helpers/ctx.ts';

const line = (o: unknown) => JSON.stringify(o);
const assistant = (...content: unknown[]) => line({ type: 'assistant', message: { content } });

test('describeEvent: start, text, tool calls, a failed tool, the end; nothing for the rest', () => {
  assert.deepEqual(describeEvent(line({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', claude_code_version: '2.1.334' })), ['started: claude-opus-5-5, Claude Code 2.1.334']);
  assert.deepEqual(describeEvent(assistant({ type: 'text', text: 'First the tests.\nThen the code.' })), ['First the tests. Then the code.']);
  assert.deepEqual(describeEvent(assistant({ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'run tests' } })), ['→ Bash: npm test']);
  assert.deepEqual(describeEvent(assistant({ type: 'tool_use', name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'x' } })), ['→ Edit: src/a.ts']);
  assert.deepEqual(describeEvent(line({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'boom' }] } })), ['  ✗ the tool reported an error']);
  assert.deepEqual(describeEvent(line({ type: 'result', subtype: 'success', is_error: false, duration_ms: 17_172 })), ['ended after 17 s: success']);
  assert.deepEqual(describeEvent(line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } })), []);
  assert.deepEqual(describeEvent('not json'), []);
});

test('no escape sequence from a session reaches the terminal or the page', () => {
  const evil = assistant({ type: 'text', text: 'hi \u001b]0;owned\u0007 \u001b[31mred\u001b[0m' });
  const [out] = describeEvent(evil);
  assert.ok(out && !/[\u0000-\u001f\u007f-\u009f]/.test(out), `control characters stripped: ${JSON.stringify(out)}`);
  assert.equal(oneLine('x'.repeat(200)).length, 160);
});

test('lastSteps: the last 8 texts and tool calls, oldest first; runningSession: the started session without an end (FR 0008)', (t) => {
  const log = join(tempDir(t), 'session.jsonl');
  const events = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? assistant({ type: 'text', text: `step ${i}` }) : assistant({ type: 'tool_use', name: 'Bash', input: { command: `cmd ${i}` } })));
  writeFileSync(log, [...events, ''].join('\n'));
  assert.deepEqual(lastSteps(log), ['step 4', 'Bash: cmd 5', 'step 6', 'Bash: cmd 7', 'step 8', 'Bash: cmd 9', 'step 10', 'Bash: cmd 11']);
  assert.deepEqual(lastSteps(join(tempDir(t), 'missing.jsonl')), []);
  const state = { sessions: [{ kind: 'build', id: 'a', round: 0, startedAt: 'x', endedAt: 'y' }, { kind: 'review', id: 'b', round: 0, startedAt: 'z' }] } as unknown as FrState;
  assert.equal(runningSession(state)?.id, 'b');
});

test('lastSteps: thinking and tool results add no line; a failed tool does, without the cross (FR 0008)', (t) => {
  const log = join(tempDir(t), 'session.jsonl');
  writeFileSync(
    log,
    [
      assistant({ type: 'thinking', thinking: '' }),
      assistant({ type: 'text', text: 'I run the tests.' }),
      assistant({ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'boom' }] } }),
      '',
    ].join('\n'),
  );
  assert.deepEqual(lastSteps(log), ['I run the tests.', 'Bash: npm test', 'the tool reported an error']);
});

test('lastSteps reads only the end of a large log, and leaves out a line cut at its start (FR 0008)', (t) => {
  const log = join(tempDir(t), 'session.jsonl');
  const filler = assistant({ type: 'text', text: `old ${'x'.repeat(1000)}` });
  const old = Array.from({ length: 200 }, () => filler);
  const recent = Array.from({ length: 8 }, (_, i) => assistant({ type: 'text', text: `new ${i}` }));
  writeFileSync(log, [...old, ...recent, ''].join('\n'));
  assert.ok(Buffer.byteLength(readFileSync(log)) > 200 * 1024);
  assert.deepEqual(lastSteps(log), recent.map((_, i) => `new ${i}`));
  // Only 64 KiB of the end: a log of old lines only gives old lines, none cut in the middle.
  assert.ok(lastSteps(log, 100).every((l) => /^(old x+…|new [0-7])$/.test(l)), 'whole lines only');
});
