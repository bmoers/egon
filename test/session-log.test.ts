import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeEvent, lastSteps, oneLine, runningSession, stepLine, type StepOptions } from '../core/session-log.ts';
import type { FrState } from '../core/state.ts';
import { tempDir } from './helpers/ctx.ts';

const line = (o: unknown) => JSON.stringify(o);
const assistant = (...content: unknown[]) => line({ type: 'assistant', message: { content } });
/** The lines `egon watch` prints of one event, without a terminal. */
const shown = (raw: string, options?: StepOptions) => describeEvent(raw, options).map(stepLine);
/** The step of one tool call. */
const call = (name: string, input: Record<string, unknown>, options?: StepOptions) => shown(assistant({ type: 'tool_use', name, input }), options)[0] ?? '';
const bash = (command: string, description?: string) => call('Bash', { command, ...(description === undefined ? {} : { description }) });

test('describeEvent: start, text, tool calls, a failed tool, the end; nothing for the rest', () => {
  assert.deepEqual(shown(line({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', claude_code_version: '2.1.334' })), ['started: claude-opus-5-5, Claude Code 2.1.334']);
  assert.deepEqual(shown(assistant({ type: 'text', text: 'First the tests.\nThen the code.' })), ['First the tests. Then the code.']);
  assert.deepEqual(shown(assistant({ type: 'tool_use', name: 'Bash', input: { command: 'npm test', description: 'run tests' } })), ['→ run tests']);
  assert.deepEqual(shown(assistant({ type: 'tool_use', name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'x' } })), ['→ Edit src/a.ts']);
  assert.deepEqual(shown(line({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'boom' }] } })), ['  ✗ the tool reported an error']);
  assert.deepEqual(shown(line({ type: 'result', subtype: 'success', is_error: false, duration_ms: 17_172 })), ['ended after 17 s: success']);
  assert.deepEqual(shown(line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } })), []);
  assert.deepEqual(shown('not json'), []);
});

test('no escape sequence from a session reaches the terminal or the page', () => {
  const evil = assistant({ type: 'text', text: 'hi \u001b]0;owned\u0007 \u001b[31mred\u001b[0m' });
  const [out] = shown(evil);
  assert.ok(out && !/[\u0000-\u001f\u007f-\u009f]/.test(out), `control characters stripped: ${JSON.stringify(out)}`);
  assert.equal(oneLine('x'.repeat(200)).length, 160);
});

test('lastSteps: the last 8 texts and tool calls, oldest first; runningSession: the started session without an end (FR 0008)', (t) => {
  const log = join(tempDir(t), 'session.jsonl');
  const events = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? assistant({ type: 'text', text: `step ${i}` }) : assistant({ type: 'tool_use', name: 'Bash', input: { command: `cmd ${i}` } })));
  writeFileSync(log, [...events, ''].join('\n'));
  assert.deepEqual(lastSteps(log), ['step 4', 'Run: cmd 5', 'step 6', 'Run: cmd 7', 'step 8', 'Run: cmd 9', 'step 10', 'Run: cmd 11']);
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
  assert.deepEqual(lastSteps(log), ['I run the tests.', 'Run: npm test', 'the tool reported an error']);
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
  assert.ok(lastSteps(log, { count: 100 }).every((l) => /^(old…|new [0-7])$/.test(l)), 'whole lines only');
});

test('FR 0055 R1.1: a description stands for its command', () => {
  assert.equal(bash('npm test', 'Run the tests of the parser'), '→ Run the tests of the parser');
  assert.equal(bash('npm test', ' \n\t'), '→ Run: npm test', 'an empty one counts as none');
});

test("FR 0055 R1.2: a command of egon's without a description", () => {
  assert.equal(bash('/path/to/bin/egon exec verify 2>&1 | tail -40'), '→ Run all checks of the project (verify)');
  // Neither a quoted << nor a here-string is a here-document.
  for (const before of ['grep -n "<<<<<<<" a.ts', 'cat <<< "a"', 'echo "${x}"']) assert.equal(bash(`${before}; egon exec verify`), '→ Run all checks of the project (verify)', before);
  for (const [command, word] of [['egon brief 0044', 'brief'], ['egon exec setup', 'setup'], ['egon exec uat', 'uat'], ['egon scope 0044', 'scope'], ['egon weakening 0044', 'weakening'], ['egon validate', 'validate'], ['"/a b/egon" scope 1; \'/p/egon\' brief 0044', 'brief']] as const) {
    const step = bash(command);
    assert.ok(step.includes(word) && !step.includes('egon ') && !step.startsWith('→ Run:'), `${command}: ${step}`);
  }
});

test('FR 0055 R1.3: two of them, in the order they run', () => {
  const step = bash('egon scope 0044; egon weakening 0044');
  assert.ok(step.indexOf('(scope)') > 0 && step.indexOf('(weakening)') > step.indexOf('(scope)'), step);
});

test('FR 0055 R1.4: a commit names its subject where -m gives it', () => {
  assert.equal(bash('git add a.ts && git commit -q -m "feat(run): say more"'), '→ Commit: feat(run): say more');
  assert.equal(bash("git -C /w commit -qam 'fix: it; egon scope 1' -m \"Co-Authored-By: x\""), '→ Commit: fix: it; egon scope 1');
  assert.equal(bash('git commit --message="docs: a \\"b\\"\n\nbody"'), '→ Commit: docs: a "b"');
  assert.equal(bash("git commit -m \"$(cat <<'EOF'\nfeat: x\n\nit's a body; egon scope 1\nEOF\n)\""), '→ Commit: feat: x');
  assert.equal(bash('git commit -m "$(printf "feat: x\n\nThe check:\negon exec verify passes")"'), '→ Commit the changes');
  assert.equal(bash('git commit -m "fix: a\n\n$(cat log)"; egon exec verify'), '→ Commit: fix: a');
  assert.equal(bash("git commit -m $'fix: don\\'t\\n\\nbody'"), "→ Commit: fix: don't");
  assert.equal(bash('git commit -m "fix: handle << in text"'), '→ Commit: fix: handle << in text');
  for (const without of ['git commit --amend --no-edit', 'git commit -qm "$T"', 'git commit -F msg.txt']) assert.equal(bash(without), '→ Commit the changes', without);
  assert.equal(bash('git add -A && git commit -qm "fix: a" && egon exec verify | tail'), '→ Commit: fix: a, then run all checks of the project (verify)');
});

test('FR 0055 R1.5: an unknown command', () => {
  assert.equal(bash('uptime'), '→ Run: uptime');
  assert.equal(bash('git commit-tree x'), '→ Run: git commit-tree x');
});

test('FR 0055 R1.6: a name inside a text is no command', () => {
  for (const command of [
    'grep -rn "egon exec verify" docs',
    "echo 'a; egon exec verify'",
    'echo "a\\"; egon exec verify"',
    "ls # don't; egon exec verify",
    "cat > a.sh <<'EOF'\negon exec verify\nEOF",
    'echo egon exec verify',
    'grep a\\; egon exec verify',
    'echo "open; egon exec verify',
    // Quotes nested in a substitution or an expansion, and an escaped one in $'…'.
    'echo "$(printf "a\n\negon exec verify passes")"',
    'echo "`printf "a\n\negon exec verify passes"`"',
    'echo "${x:-"a; egon exec verify"}"',
    "echo $'don\\'t; egon exec verify'",
  ]) {
    assert.ok(bash(command).startsWith('→ Run: '), `${command}: ${bash(command)}`);
  }
});

test('FR 0055 R1.7: files, searches, skills, subagents and other tools', () => {
  const options = { root: '/private/var/w/0001' };
  assert.equal(call('Edit', { file_path: '/private/var/w/0001/src/a.ts' }, options), '→ Edit src/a.ts');
  assert.equal(call('Edit', { file_path: '/var/w/0001/src/a.ts' }, options), '→ Edit src/a.ts', "macOS's other name of /private/var");
  assert.equal(call('Read', { file_path: '/var/w/0001-old/a.ts' }, options), '→ Read /var/w/0001-old/a.ts', 'another folder');
  assert.equal(call('Bash', { command: 'cd /var/w/0001 && cat /var/w/0001/a.ts' }, options), '→ Run: cd . && cat a.ts');
  assert.equal(call('Write', { file_path: '/tmp/a.ts', content: 'x' }, options), '→ Write /tmp/a.ts');
  assert.equal(call('Grep', { pattern: 'foo.*', path: '/var/w/0001/core' }, options), '→ Search for foo.* in core');
  assert.equal(call('Glob', { pattern: '**/*.ts' }), '→ Look for files named **/*.ts');
  assert.equal(call('Skill', { skill: 'code-review', args: 'high a..b' }), '→ Use the skill code-review');
  assert.equal(call('Agent', { description: 'Security review', prompt: 'x' }), '→ Start a subagent: Security review');
  assert.equal(call('WebFetch', { url: 'https://example.invalid', prompt: 'x' }), '→ WebFetch: https://example.invalid');
  assert.equal(call('StructuredOutput', { status: 'done', summary: 'x' }), '→ StructuredOutput: status, summary');
  assert.equal(call('Read', {}), '→ Read:');
});

test('FR 0055 R1.8: one line of at most 160 characters without control characters', () => {
  assert.equal(bash('x', 'Run \u001b[31mthe\u001b[0m\ntests \u001b]0;owned\u0007now'), '→ Run the tests now');
  const long = bash('x', 'word '.repeat(100));
  assert.equal(long.length, 160);
  assert.ok(long.endsWith('…'));
});

test("FR 0055 R2.1: a session's text is whole up to 600 characters, then cut between two words", (t) => {
  const text = 'twenty characters ok '.repeat(15).trim();
  assert.ok(text.length > 300);
  const log = join(tempDir(t), 'session.jsonl');
  writeFileSync(log, `${assistant({ type: 'text', text })}\n`);
  assert.deepEqual(shown(assistant({ type: 'text', text })), [text]);
  assert.deepEqual(lastSteps(log), [text], 'the page');
  assert.equal(shown(assistant({ type: 'text', text: 'x'.repeat(600) }))[0]?.length, 600);
  const [cut = ''] = shown(assistant({ type: 'text', text: 'abcdefg '.repeat(100) }));
  assert.ok(cut.length <= 600 && cut.length > 590 && cut.endsWith('abcdefg…'), cut);
});

test('FR 0055 R3: raw shows the tool and its input as given', () => {
  const options = { raw: true, root: '/w' };
  assert.equal(call('Bash', { command: 'npm test', description: 'Run it' }, options), '→ Bash: npm test');
  assert.equal(call('Edit', { file_path: '/w/a.ts' }, options), '→ Edit: /w/a.ts');
  assert.deepEqual(shown(assistant({ type: 'text', text: 'y '.repeat(150) }), options), ['y '.repeat(150).trim()], 'the rest is the same');
});
