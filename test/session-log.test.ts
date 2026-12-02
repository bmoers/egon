import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeEvent, lastAction, oneLine, runningSession } from '../core/session-log.ts';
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

test('lastAction: the last tool call of a log; runningSession: the started session without an end', (t) => {
  const log = join(tempDir(t), 'session.jsonl');
  writeFileSync(log, [assistant({ type: 'tool_use', name: 'Read', input: { file_path: 'a.md' } }), assistant({ type: 'tool_use', name: 'Bash', input: { command: 'npm run build' } }), ''].join('\n'));
  assert.equal(lastAction(log), 'Bash: npm run build');
  assert.equal(lastAction(join(tempDir(t), 'missing.jsonl')), undefined);
  const state = { sessions: [{ kind: 'build', id: 'a', round: 0, startedAt: 'x', endedAt: 'y' }, { kind: 'review', id: 'b', round: 0, startedAt: 'z' }] } as unknown as FrState;
  assert.equal(runningSession(state)?.id, 'b');
});
