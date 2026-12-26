import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MESSAGES } from '../core/i18n.ts';

// A command or a URL at the end of a line stands without a full stop or other mark after it: a
// person copies the command, a terminal or chat makes the URL a link, and a mark after either goes
// along (Boris, 2026-12-15).
const URL = 'https://github.com/o/r/pull/7';
const COMMAND_OR_URL_THEN_MARK =
  /(?:https?:\/\/\S+|\begon (?:host (?:do )?)?(?:run|resume|status|update|doctor|validate|watch|notify-test|list|install|env)(?: (?:--[a-z-]+|\d+))*|\bbrew upgrade(?: --cask)? [\w-]+)[.,;:!?]$/;

/** The names of a function's parameters, from its source: `(url, w) => …`, `(n) => …`, `d => …`. */
function params(fn: Function): string[] {
  const head = /^\s*(?:\(([^)]*)\)|(\w+))\s*=>/.exec(fn.toString());
  return (head?.[1] ?? head?.[2] ?? '').split(',').map((p) => p.replace(/=.*/s, '').trim()).filter((p) => p !== '');
}

/** Every text of a catalog by its path: a parameter named url gets a URL, every other one an FR's ID; a function that needs more than strings is left out. */
function texts(value: unknown, path: string, out: [string, string][]): [string, string][] {
  if (typeof value === 'string') out.push([path, value]);
  else if (typeof value === 'function') {
    try {
      const said: unknown = value(...params(value).map((p) => (/url/i.test(p) ? URL : '0001')));
      if (typeof said === 'string') out.push([path, said]);
    } catch {
      // It reads an object (the tools' news, a date): its own tests cover it.
    }
  } else if (typeof value === 'object' && value !== null) for (const [key, v] of Object.entries(value)) texts(v, `${path}.${key}`, out);
  return out;
}

test('catalogs: no mark after a command or a URL at the end of a line, in both languages', () => {
  for (const lang of ['en', 'de'] as const) {
    const m = MESSAGES[lang];
    const all = texts(m, lang, []);
    assert.ok(all.length > 150, `${lang}: ${all.length} texts`);
    // The two that take an event or an object: every event, and news with every part.
    for (const event of ['question', 'stopped', 'waiting_approval', 'waiting_merge', 'failed', 'merged', 'halted', 'report']) all.push([`${lang}.tg.notice(${event})`, m.tg.notice(event as Parameters<typeof m.tg.notice>[0], '0001') ?? '']);
    const news = {
      updated: [{ tool: 'claude', from: '2.1.1', to: '2.1.2' }],
      failed: [{ tool: 'git', step: 'upgrade' }],
      majors: [{ tool: 'node', version: '27.0.0', running: '26.1.0' }],
      check: { version: '2.1.2' },
      host: { level: 1, need: 2 },
      vm: { failed: ['prune'], freePercent: 9 },
      waited: { tools: ['git'], minutes: 180, own: true, others: 1 },
    };
    all.push([`${lang}.tg.tools`, m.tg.tools(news as unknown as Parameters<typeof m.tg.tools>[0]) ?? '']);
    // What a run waits for: every case.
    const waits: Parameters<typeof m.tg.waiting>[0][] = [
      { for: 'base', base: 'main', tries: 1, then: 'again' },
      { for: 'base', base: 'main', tries: 1, then: 'run' },
      { for: 'base', base: 'main', tries: 3, then: 'commit' },
      { for: 'pin', base: 'main', pinned: 'v1.1.0', running: 'v1.0.0' },
      { for: 'install', pinned: 'v1.1.0', running: 'v1.0.0' },
      { for: 'local_env' },
      { for: 'ignore' },
      { for: 'failed_frs', frs: ['0001'] },
      { for: 'failed_frs', frs: ['0001', '0002'] },
    ];
    for (const w of waits) all.push([`${lang}.tg.waiting(${w.for})`, m.tg.waiting(w)]);
    const marked = all.flatMap(([path, text]) => text.split('\n').filter((line) => COMMAND_OR_URL_THEN_MARK.test(line.trimEnd())).map((line) => `${path}: ${line}`));
    assert.deepEqual(marked, []);
  }
  // The pattern itself finds what it is for.
  for (const line of ['Details on the machine: egon status.', `see ${URL}.`, 'run as bo: brew upgrade node.', 'then egon host do resume 0001 --block.']) {
    assert.ok(COMMAND_OR_URL_THEN_MARK.test(line), line);
  }
  assert.deepEqual(params((url: string, w: boolean) => `${url}${w}`), ['url', 'w']);
  assert.ok(!COMMAND_OR_URL_THEN_MARK.test('egon is watching and continues after the merge.'));
});

test('the line of a state said again: the line, then since when, with no mark after a command in it (FR 0034)', () => {
  const at = '2026-12-02T09:00:00.000Z';
  assert.equal(MESSAGES.en.unchangedSince('After fixing it, run egon resume', at), `After fixing it, run egon resume (unchanged since ${at})`);
  assert.equal(MESSAGES.de.unchangedSince('dann egon resume', at), `dann egon resume (unverändert seit ${at})`);
});

test("the core's question about a red uat: the URL, the commit and the rounds; the PR in its context; three answers (FR 0038)", () => {
  for (const lang of ['en', 'de'] as const) {
    const m = MESSAGES[lang].uat;
    const text = m.question('https://pr-1.test.example.com', 'abcdef0', 2);
    for (const part of ['https://pr-1.test.example.com', 'abcdef0', '2']) assert.ok(text.includes(part), text);
    assert.ok(m.context(URL).includes(URL));
    assert.equal(new Set([m.options.again, m.options.round, m.options.block]).size, 3);
  }
});

test("the core's question about findings of the review: how many, the rounds and the commit; the PR and what a person may do in its context; two answers (FR 0046)", () => {
  for (const lang of ['en', 'de'] as const) {
    const m = MESSAGES[lang].findings;
    const text = m.question(3, 'abcdef0', 2);
    for (const part of ['3', 'abcdef0', '2']) assert.ok(text.includes(part), text);
    const context = m.context(URL);
    assert.ok(context.includes(URL));
    // Open until the answer, no merge by egon, a merge by hand accepts, a reply is a hint.
    for (const part of lang === 'en' ? [/stays open until you answer/, /egon does not merge it/, /merge the PR yourself/, /hint for one more fix round/] : [/bleibt offen, bis du antwortest/, /egon merged ihn/, /merge den PR selbst/, /Hinweis für eine weitere Fix-Runde/]) assert.match(context, part);
    assert.deepEqual(Object.keys(m.options), ['round', 'block']);
    assert.notEqual(m.options.round, m.options.block);
  }
});
