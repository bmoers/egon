// What a person does by hand, set apart from the rest (Boris, 2026-12-05): one block, "Your
// turn", in every output that leaves a step to a person. Always English, the last thing printed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { oneLine, shellWord, TURN_WIDTH, wrap, yourTurn } from '../core/text.ts';

const TOP = `── Your turn ${'─'.repeat(TURN_WIDTH - 13)}`;
const BOTTOM = '─'.repeat(TURN_WIDTH);

test('yourTurn: where, numbered steps with what to copy, what comes after, between two rules', () => {
  assert.deepEqual(
    yourTurn({
      where: 'In your own terminal, in /Users/me/repo, one command at a time:',
      steps: [
        { say: 'Put the secrets in place for the daemon:', copy: ['egon host secret claude-token < /a', 'egon host secret telegram-token < /b'] },
        { say: 'Then load the daemon:', copy: ['egon host install --yes'], then: 'sudo may ask for your password.' },
      ],
      after: 'After that, egon host do status shows the run.',
    }),
    [
      '',
      TOP,
      '',
      'In your own terminal, in /Users/me/repo, one command at a time:',
      '',
      '  1  Put the secrets in place for the daemon:',
      '',
      '       egon host secret claude-token < /a',
      '       egon host secret telegram-token < /b',
      '',
      '  2  Then load the daemon:',
      '',
      '       egon host install --yes',
      '',
      '     sudo may ask for your password.',
      '',
      'After that, egon host do status shows the run.',
      '',
      BOTTOM,
    ],
  );
});

test('yourTurn: one step has no number; without where and after, nothing stands in for them', () => {
  assert.deepEqual(yourTurn({ steps: [{ say: 'Merge the pin PR on GitHub, then install it here:', copy: ['egon update'] }] }), [
    '',
    TOP,
    '',
    '  Merge the pin PR on GitHub, then install it here:',
    '',
    '      egon update',
    '',
    BOTTOM,
  ]);
  assert.deepEqual(yourTurn({ steps: [{ say: 'Open https://t.me/bot in Telegram and send /start.' }] }), ['', TOP, '', '  Open https://t.me/bot in Telegram and send /start.', '', BOTTOM]);
});

test('yourTurn: text wraps at the width under its own indent; what to copy is never wrapped', () => {
  const long = `security find-generic-password -s egon-claude-token -a "someone" -w | egon host secret claude-token`;
  const lines = yourTurn({
    where: 'In your own terminal, in /Users/someone/Apps/a-project-with-a-long-name, one command at a time:',
    steps: [
      { say: 'Put the secrets in place for the daemon. Each command takes its value from your Keychain and shows nothing; sudo may ask for your password.', copy: [long] },
      { say: 'Then load the daemon.', copy: ['egon host install --yes'] },
    ],
  });
  assert.ok(lines.includes(`       ${long}`), lines.join('\n'));
  for (const line of lines.filter((l) => !l.includes(long))) assert.ok(line.length <= TURN_WIDTH, `${line.length}: ${line}`);
  const first = lines.findIndex((l) => l.startsWith('  1  '));
  assert.match(lines[first + 1] ?? '', /^ {5}\S/, 'the step goes on under its own text');
  assert.equal(lines[3], 'In your own terminal, in /Users/someone/Apps/a-project-with-a-long-name,');
});

test('the setup skill shows its blocks in the same form: its example is a block of yourTurn', () => {
  // In Claude Code's terminal a command in a Markdown list loses its indent and reads as text
  // (second Mac, 2026-12-05); the skill writes the block as the core prints it, in a code block.
  const skill = readFileSync(new URL('../skills/setup/SKILL.md', import.meta.url), 'utf8');
  const section = skill.slice(skill.indexOf('## What the person does by hand'), skill.indexOf('## Attended or autonomous'));
  const example = /\n {2}````text\n([\s\S]*?)\n {2}````\n/.exec(section)?.[1];
  assert.ok(example, 'the section has an example in a code block tagged text');
  const lines = example.split('\n').map((line) => line.replace(/^ {2}/, ''));
  assert.deepEqual(
    lines,
    yourTurn({
      where: 'In your own terminal, in /Users/me/Apps/project; not with ! in Claude Code, where a hidden prompt stores nothing:',
      steps: [
        { say: 'Make a Claude token. It opens the browser; at the end the terminal shows the token, which begins with sk-ant-. Copy it.', copy: ['claude setup-token'] },
        { say: 'Store it. It asks once and hidden: paste, press Enter; nothing shows while you paste.', copy: ['egon secret claude-token'] },
      ],
      after: 'Then say "done" here, and I check it with egon doctor.',
    }).slice(1),
  );
});

test('wrap: words to the width, the first line with an indent of its own', () => {
  assert.deepEqual(wrap('one two three four', '  ', 10), ['  one two', '  three', '  four']);
  assert.deepEqual(wrap('one two three four', '     ', 14, '  1  '), ['  1  one two', '     three', '     four']);
  assert.deepEqual(wrap('', '  ', 10), []);
});

test('shellWord: a plain path as it is; anything else in single quotes', () => {
  assert.equal(shellWord('/Users/me/Apps/egon-sandbox'), '/Users/me/Apps/egon-sandbox');
  assert.equal(shellWord('/Users/me/My Projects/a'), "'/Users/me/My Projects/a'");
  assert.equal(shellWord("/tmp/it's"), "'/tmp/it'\\''s'");
});

test('oneLine: control characters and white space become one space; long text ends in an ellipsis', () => {
  assert.equal(oneLine('  The pages\n\tdescribe  specs  '), 'The pages describe specs');
  // An escape sequence never reaches a terminal's notification (OSC 9).
  assert.equal(oneLine('a\u001b]9;b\u0007c\u009bd'), 'a ]9;b c d');
  assert.equal(oneLine('x'.repeat(130)), `${'x'.repeat(119)}…`);
  assert.equal(oneLine('abc def', 5), 'abc…');
  assert.equal(oneLine(''), '');
});
