// The form of what egon prints for a person at a terminal (core/form.ts, spec terminal/form):
// blocks, marks, headings and steps that show as they run. The clock is a mock: a step "takes"
// the seconds the test ticks.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { duration, header, heading, look, marked, outcome, planned, runSteps, Stays, type Step } from '../core/form.ts';
import { screen, testCtx } from './helpers/ctx.ts';

/** A ctx whose whole output is one stream, as a terminal of `columns` or a file gets it. */
function output(columns?: number, env: Record<string, string> = {}) {
  const ctx = testCtx({ env });
  const written: string[] = [];
  Object.assign(ctx, { out: { print: (t: string) => written.push(`${t}\n`), error: () => {}, raw: (t: string) => written.push(t), ...(columns === undefined ? {} : { columns }) } });
  return { ctx, text: () => written.join('') };
}

function clock(t: TestContext): (seconds: number) => void {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  return (seconds) => t.mock.timers.tick(seconds * 1000);
}

/** `n` steps, of which the one at `at` (from 1) runs `apply`. */
const steps = (n: number, at: number, apply: () => Promise<void> | void, title = 'the slow one'): Step[] =>
  Array.from({ length: n }, (_, i) => ({ title: i + 1 === at ? title : `thing ${i + 1}`, about: `about ${i + 1}`, state: 'make' as const, apply: async () => (i + 1 === at ? apply() : undefined) }));

const LONG = 'words that go on for longer than one line of a narrow terminal has room for, so that they have to go on below it';

test('R1.3: a long description wraps to the width and starts where the title starts; a path and a command are never broken', () => {
  const narrow = look(output(72).ctx);
  const command = 'brew as-brew-user install --yes --cask a-formula-with-a-name-that-is-long-enough-to-pass-the-width';
  const path = '/Users/some one/with a space/and a path that is longer than seventy-two columns are/file';
  const lines = planned([{ title: 'a thing', path, about: `${LONG} ${command} ${LONG}`, verbatim: [command] }], narrow);
  assert.equal(lines[0], '[1/1] a thing');
  assert.equal(lines[1], `      ${path}`);
  assert.ok(lines.length > 5);
  for (const l of lines.slice(1)) assert.match(l, /^ {6}\S/);
  for (const l of lines.slice(2)) assert.ok(l.length <= 72 || l.trim() === command, l);
  assert.ok(lines.some((l) => l.includes(command)), 'the command in one piece');
});

test('R1.3: a step of a run on 72 columns: its description under the title, behind the mark', async () => {
  const { ctx, text } = output(72);
  await runSteps(ctx, [{ title: 'a thing', about: LONG, state: 'make' }]);
  const [first, ...rest] = screen(text());
  assert.equal(first, '[1/1] ✓ a thing');
  const about = rest.filter((l) => l !== '');
  assert.ok(about.length > 1);
  for (const l of about) assert.ok(/^ {8}\S/.test(l) && l.length <= 72, l);
});

test('the width is the terminal\'s, at most 100, and 100 without one', () => {
  assert.deepEqual([look(output(72).ctx).width, look(output(300).ctx).width, look(output().ctx).width], [72, 100, 100]);
});

test('R2: marks and headings in colour on a terminal without NO_COLOR only', () => {
  const on = look(output(80).ctx);
  assert.equal(heading('Kept', on), '\x1b[1mKept\x1b[0m');
  assert.deepEqual([marked('ok', 'a', on)[0], marked('wait', 'b', on)[0], marked('fail', 'c', on)[0]], ['  \x1b[32m✓\x1b[0m a', '  \x1b[33m!\x1b[0m b', '  \x1b[31m✗\x1b[0m c']);
  for (const off of [look(output().ctx), look(output(80, { NO_COLOR: '1' }).ctx)]) {
    assert.equal(heading('Kept', off), 'Kept');
    assert.deepEqual(marked('ok', 'a', off), ['  ✓ a']);
  }
});

test('R3: the first line, and a duration as a person reads it', () => {
  assert.equal(header('egon host install', 'o-r', { make: 3, keep: 2 }), 'egon host install · o-r · 3 to make, 2 kept');
  assert.equal(header('egon host absent', 'o-r', { remove: 4 }), 'egon host absent · o-r · 4 to remove');
  assert.deepEqual([42, 60, 72, 3600].map(duration), ['42 s', '1 min', '1 min 12 s', '60 min']);
});

test('R3.2: a step of 12 seconds says so on the title\'s line; one below a second says nothing', async (t) => {
  const tick = clock(t);
  const { ctx, text } = output();
  await runSteps(ctx, steps(3, 2, () => tick(12)));
  assert.deepEqual(text().split('\n').filter((l) => l.startsWith('[')), ['[1/3] ✓ thing 1', '[2/3] ✓ the slow one (12 s)', '[3/3] ✓ thing 3']);
});

test('R3.4: the counter keeps its width; what is kept is applied and not counted', async () => {
  const { ctx, text } = output();
  let kept = 0;
  await runSteps(ctx, [{ title: 'a kept one', state: 'keep', apply: async () => void kept++ }, ...steps(12, 0, () => {})]);
  const lines = text().split('\n').filter((l) => l.startsWith('['));
  assert.equal(lines[0], '[ 1/12] ✓ thing 1');
  assert.equal(lines.at(-1), '[12/12] ✓ thing 12');
  assert.equal(kept, 1);
  assert.doesNotMatch(text(), /a kept one/);
});

test('R4.1: a step of 72 seconds says so every 30 seconds, then done, then its details', async (t) => {
  const tick = clock(t);
  const { ctx, text } = output();
  let meanwhile = '';
  await runSteps(ctx, steps(5, 1, () => {
    tick(31);
    meanwhile = text();
    tick(41);
  }));
  assert.equal(meanwhile, '[1/5] the slow one\n      running, 30 s\n', 'said while it runs');
  assert.deepEqual(text().split('\n').slice(0, 6), ['[1/5] the slow one', '      running, 30 s', '      running, 1 min', '      ✓ done, 1 min 12 s', '      about 1', '[2/5] ✓ thing 2']);
});

test('R4.2: a step of 29 seconds has no line running', async (t) => {
  const tick = clock(t);
  const { ctx, text } = output();
  await runSteps(ctx, steps(5, 1, () => tick(29)));
  assert.match(text(), /^\[1\/5\] ✓ the slow one \(29 s\)\n/);
  assert.doesNotMatch(text(), /running/);
});

test('R5.1, R5.2: the indicator ends the title\'s line, moves at least twice a second, then goes down to the newest line running', async (t) => {
  const tick = clock(t);
  const { ctx, text } = output(80);
  await runSteps(ctx, steps(5, 1, () => {
    const first = text();
    assert.match(first, /\[1\/5\] the slow one \S$/, 'at once');
    const seen = new Set([first.at(-1)]);
    for (let i = 0; i < 2; i++) {
      tick(0.5);
      seen.add(text().at(-1));
    }
    assert.equal(seen.size, 3, 'another character every half second');
    tick(30);
    const lines = screen(text());
    assert.equal(lines[0], '[1/5] the slow one');
    assert.match(lines[1] ?? '', /^ {6}running, 30 s \S$/);
    assert.equal(lines.length, 2);
    tick(30);
    assert.deepEqual(screen(text()).slice(0, 2), ['[1/5] the slow one', '      running, 30 s']);
    assert.match(screen(text())[2] ?? '', /^ {6}running, 1 min \S$/);
  }));
});

test('R5.3, R5.5: after the run the terminal shows the lines of a run without one; no sequence but colour and ESC[K', async (t) => {
  const tick = clock(t);
  const run = async (columns?: number) => {
    const { ctx, text } = output(columns);
    await runSteps(ctx, [...steps(2, 1, () => tick(72)), ...steps(2, 1, () => tick(5), 'another')]);
    return text();
  };
  const [on, off] = [await run(120), await run()];
  assert.match(on, /\r\x1b\[K/);
  assert.doesNotMatch(off, /[\x1b\r]/);
  assert.deepEqual(screen(on), screen(off));
  assert.equal(on.replace(/\x1b\[(?:[0-9;]*m|K)/g, '').includes('\x1b'), false);
});

test('R5.4: on 30 columns the line with the indicator is cut, its title ends with …', async (t) => {
  const tick = clock(t);
  const { ctx, text } = output(30);
  const title = 'x'.repeat(48);
  await runSteps(ctx, steps(5, 1, () => {
    tick(1);
    const line = screen(text()).at(-1) ?? '';
    assert.ok(line.length <= 30, line);
    assert.match(line, /^\[1\/5\] x+… \S$/);
  }, title));
  assert.equal(screen(text())[0], `[1/5] ✓ ${title} (1 s)`, 'whole once it ended');
});

test('R6: a step that fails has ✗, short or long, and ends the list; the error goes on', async (t) => {
  const tick = clock(t);
  for (const [seconds, columns] of [[2, undefined], [2, 80], [40, undefined], [40, 80]] as const) {
    const { ctx, text } = output(columns);
    await assert.rejects(runSteps(ctx, steps(5, 3, () => {
      tick(seconds);
      throw new Error('no');
    })), /^Error: no$/);
    const lines = screen(text());
    assert.ok(lines.includes('[2/5] ✓ thing 2'));
    if (seconds === 2) assert.ok(lines.includes('[3/5] ✗ the slow one (2 s)'), lines.join('\n'));
    else assert.ok(lines.includes('[3/5] the slow one') && lines.includes('      ✗ failed, 40 s'), lines.join('\n'));
    assert.ok(!lines.some((l) => /^\[[45]/.test(l)));
    const after = text();
    tick(60);
    assert.equal(text(), after, 'nothing is drawn after the end');
  }
});

test('FR 0042 R2: a result: its line with a mark in one piece, its details below, each on a line of its own, wrapped', () => {
  const narrow = look(output(40, { NO_COLOR: '1' }).ctx);
  const lines = outcome('wait', 'a thing', narrow, [LONG, '/a path/that is longer than/forty columns/are in all'], ['/a path/that is longer than/forty columns/are in all']);
  assert.equal(lines[0], '! a thing');
  assert.equal(lines.at(-1), '  /a path/that is longer than/forty columns/are in all');
  for (const l of lines.slice(1, -1)) assert.ok(/^ {2}\S/.test(l) && l.length <= 40, l);
  assert.deepEqual(outcome('ok', 'done', look(output(80).ctx)), ['\x1b[32m✓\x1b[0m done']);
});

test('FR 0042 R4, R5: a command that removes may count what it keeps; a step that stays says why and the list goes on', async (t) => {
  assert.equal(header('egon cleanup', undefined, { remove: 1, keep: 0 }), 'egon cleanup · 1 to remove, 0 kept');
  const tick = clock(t);
  for (const seconds of [0, 40]) {
    const { ctx, text } = output();
    await runSteps(ctx, steps(3, 2, () => {
      tick(seconds);
      throw new Stays('it holds a file now');
    }));
    const lines = text().split('\n');
    assert.ok(lines.includes(seconds === 0 ? '[2/3] ✗ the slow one' : '      ✗ failed, 40 s'), text());
    assert.ok(lines.some((l) => l.trim() === 'it holds a file now'));
    assert.doesNotMatch(text(), /about 2/, 'why, in place of what it is');
    assert.ok(lines.includes('[3/3] ✓ thing 3'));
  }
});

// FR 0047: what a run does for a kept thing is a check; it shows only from one second on, or when it fails.
const kept = (title: string, apply: () => Promise<void> | void, why = 'it answers'): Step => ({ title, about: 'what it is', why, state: 'keep', apply: async () => apply() });

test('FR 0047 R1.2, R1.4: the steps keep their counter, its width and their duration beside a check, which has none', async (t) => {
  const tick = clock(t);
  const { ctx, text } = output();
  await runSteps(ctx, [kept('a kept one', () => tick(3)), ...steps(12, 2, () => tick(12))]);
  const lines = text().split('\n');
  assert.deepEqual(lines.slice(0, 3), ['  ✓ a kept one (3 s)', '    it answers', '[ 1/12] ✓ thing 1']);
  assert.ok(lines.includes('[ 2/12] ✓ the slow one (12 s)'));
  assert.ok(lines.includes('[12/12] ✓ thing 12'));
});

test('FR 0047 R2.2: a check below a second shows nothing, with a terminal and without one, and no empty line comes of it', async (t) => {
  const tick = clock(t);
  for (const columns of [undefined, 80]) {
    const { ctx, text } = output(columns);
    await runSteps(ctx, [kept('a kept one', () => tick(0.9)), { title: 'without anything to do', state: 'keep' }]);
    assert.equal(text(), '');
  }
});

test('FR 0047 R2: a check of 72 seconds: its lines and why it is kept, all indented by two spaces, then one empty line', async (t) => {
  const tick = clock(t);
  for (const columns of [undefined, 120]) {
    const { ctx, text } = output(columns);
    await runSteps(ctx, [kept('a kept one', () => tick(72)), kept('a quick one', () => {})]);
    assert.deepEqual(screen(text()), ['  a kept one', '  running, 30 s', '  running, 1 min', '  ✓ done, 1 min 12 s', '  it answers', '']);
  }
});

test('FR 0047 R2.4: on a terminal a check\'s line appears one second after it began, with the indicator', async (t) => {
  const tick = clock(t);
  const { ctx, text } = output(80);
  await runSteps(ctx, [kept('a kept one', () => {
    tick(0.5);
    assert.equal(text(), '', 'nothing after half a second');
    tick(1.5);
    assert.match(text(), /\r\x1b\[K {2}a kept one [^\s\w]$/);
    tick(30);
    assert.match(screen(text()).at(-1) ?? '', /^ {2}running, 30 s \S$/);
  })]);
});

test('FR 0047 R2.5: on a terminal the lines of a run with checks are those of a run without one', async (t) => {
  const tick = clock(t);
  const run = async (columns?: number) => {
    const { ctx, text } = output(columns);
    await runSteps(ctx, [kept('a kept one', () => tick(12)), ...steps(2, 1, () => tick(5)), kept('a quick one', () => tick(0.5)), kept('a long one', () => tick(40))]);
    return text();
  };
  const [on, off] = [await run(120), await run()];
  assert.ok(off.includes('  ✓ a kept one (12 s)\n    it answers\n[1/2] ✓ the slow one (5 s)\n'), off);
  assert.doesNotMatch(off, /[\x1b\r]/);
  assert.deepEqual(screen(on), screen(off));
});

test('FR 0047 R3: a check that fails shows, however short; nothing after it, one empty line, and the error goes on', async (t) => {
  const tick = clock(t);
  for (const [seconds, columns] of [[0, undefined], [0, 80], [40, undefined], [40, 80]] as const) {
    const { ctx, text } = output(columns);
    await assert.rejects(runSteps(ctx, [kept('a kept one', () => {
      tick(seconds);
      throw new Error('no');
    }), ...steps(2, 0, () => {})]), /^Error: no$/);
    assert.deepEqual(screen(text()), seconds === 0 ? ['  ✗ a kept one', '    it answers', ''] : ['  a kept one', '  running, 30 s', '  ✗ failed, 40 s', '  it answers', '']);
    const after = text();
    tick(60);
    assert.equal(text(), after, 'nothing is drawn after the end');
  }
});
