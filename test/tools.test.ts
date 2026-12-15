// The tools of an autonomous Mac (ADR-010 §2.10): the nightly job's report read strictly, what
// of it is news, what stands until a person acts, and what of it reaches Telegram.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MESSAGES } from '../core/i18n.ts';
import { parseToolsStatus, toldMajors, toolsAttention, toolsLayout, toolsLine, toolsNews, type ToolsStatus } from '../core/tools.ts';

const REPORT = {
  format: 1,
  at: '2026-12-08T02:30:11.000Z',
  owner: 'mini',
  tools: { claude: { before: '2.1.332', after: '2.1.339' }, git: { before: '2.56.0', after: '2.56.0' }, node: { before: '26.14.0', after: '26.14.0' } },
  failed: [],
  held: [],
  major: {},
};

const parsed = (raw: unknown): ToolsStatus => {
  const s = parseToolsStatus(raw);
  assert.ok(s);
  return s;
};

test('a report is read strictly: a format, a version or a tool egon does not know is no report', () => {
  assert.deepEqual(parsed(REPORT).tools.claude, { before: '2.1.332', after: '2.1.339' });
  // Homebrew's revision of a keg is a version too.
  assert.ok(parseToolsStatus({ ...REPORT, major: { node: { version: '27.0.0', running: '26.14.0_2' } } }));
  assert.ok(parseToolsStatus({ ...REPORT, tools: { ...REPORT.tools, git: { before: null, after: '2.56.0' } } }), 'a tool that was missing');
  // A job before egon-tools 2 names no bun (FR 0022): no version, never no report.
  assert.deepEqual(parsed(REPORT).tools.bun, { before: null, after: null });
  assert.deepEqual(parsed({ ...REPORT, tools: { ...REPORT.tools, bun: { before: '1.4.4', after: '1.4.5' } } }).tools.bun, { before: '1.4.4', after: '1.4.5' });
  assert.ok(parseToolsStatus({ ...REPORT, failed: [{ tool: 'bun', step: 'upgrade' }], held: ['bun'], major: { bun: { version: '2.0.0', running: '1.4.5' } } }));
  // `later`: bun's failures and holds, where a release before egon-tools 2 does not look; a tool
  // this reader does not know there is skipped, never the whole report.
  const later = parsed({ ...REPORT, failed: [{ tool: 'git', step: 'upgrade' }], later: { failed: [{ tool: 'bun', step: 'upgrade' }, { tool: 'deno', step: 'upgrade' }], held: ['bun', 'deno'] } });
  assert.deepEqual([later.failed, later.held], [[{ tool: 'git', step: 'upgrade' }, { tool: 'bun', step: 'upgrade' }], ['bun']]);
  for (const bad of [
    { ...REPORT, format: 2 },
    { ...REPORT, at: 'yesterday' },
    { ...REPORT, owner: 'mini; rm -rf /' },
    { ...REPORT, tools: { ...REPORT.tools, claude: { before: '2.1.332', after: '2.1.339 <b>now</b>' } } },
    { ...REPORT, tools: { claude: REPORT.tools.claude, git: REPORT.tools.git } },
    { ...REPORT, failed: [{ tool: 'claude', step: 'install everything' }] },
    { ...REPORT, failed: [{ tool: 'python', step: 'upgrade' }] },
    { ...REPORT, held: ['python'] },
    { ...REPORT, major: { node: { version: 'latest', running: '26.14.0' } } },
    { ...REPORT, major: { bun: { version: '2.0.0', running: 'canary' } } },
    { ...REPORT, later: { failed: [{ tool: 'bun', step: 'install everything' }], held: [] } },
    { ...REPORT, later: 'none' },
    { ...REPORT, tools: { ...REPORT.tools, bun: { before: 'canary', after: '1.4.5' } } },
    [],
    'report',
  ]) {
    assert.equal(parseToolsStatus(bad), undefined, JSON.stringify(bad));
  }
});

test('news: once per report; a major once per version; a quiet night is none', () => {
  const report = parsed(REPORT);
  assert.deepEqual(toolsNews(report, {}), { updated: [{ tool: 'claude', from: '2.1.332', to: '2.1.339' }], failed: [] });
  assert.equal(toolsNews(report, { report: REPORT.at }), undefined, 'told already');

  const quiet = parsed({ ...REPORT, tools: { ...REPORT.tools, claude: { before: '2.1.339', after: '2.1.339' } } });
  assert.equal(toolsNews(quiet, {}), undefined);

  const major = parsed({ ...REPORT, at: '2026-12-09T02:30:00.000Z', tools: quiet.tools, major: { node: { version: '27.0.0', running: '26.14.0' } } });
  assert.deepEqual(toolsNews(major, {})?.majors, [{ tool: 'node', version: '27.0.0', running: '26.14.0' }]);
  assert.equal(toolsNews(major, { majors: { node: '27.0.0' } }), undefined, 'the same major the night after');
  assert.equal(toolsNews(major, { major: '27.0.0' }), undefined, 'as a run before FR 0022 recorded it');
  assert.ok(toolsNews(parsed({ ...REPORT, at: major.at, tools: quiet.tools, major: { node: { version: '27.1.0', running: '26.14.0' } } }), { majors: { node: '27.0.0' } })?.majors);
  // bun's major too (FR 0022), each told once by itself.
  const both = parsed({ ...REPORT, at: major.at, tools: quiet.tools, major: { node: { version: '27.0.0', running: '26.14.0' }, bun: { version: '2.0.0', running: '1.4.5' } } });
  assert.deepEqual(toolsNews(both, { majors: { node: '27.0.0' } })?.majors, [{ tool: 'bun', version: '2.0.0', running: '1.4.5' }]);
  assert.equal(toolsNews(both, { majors: { node: '27.0.0', bun: '2.0.0' } }), undefined);
  // A night that names no major forgets none told (code review of FR 0022): told on night 1,
  // a failed brew update on night 2, the same major again on night 3 is no news.
  const night1 = toldMajors({}, major);
  const night2 = toldMajors({ majors: night1 }, parsed({ ...REPORT, at: '2026-12-10T02:30:00.000Z', failed: [{ tool: 'brew', step: 'update' }] }));
  assert.deepEqual(night2, { node: '27.0.0' });
  assert.equal(toolsNews(parsed({ ...REPORT, at: '2026-12-11T02:30:00.000Z', tools: quiet.tools, major: { node: { version: '27.0.0', running: '26.14.0' } } }), { majors: night2 }), undefined);
  // As a run before FR 0022 recorded it.
  assert.deepEqual(toldMajors({ major: '27.0.0' }), { node: '27.0.0' });

  const failed = parsed({ ...REPORT, tools: quiet.tools, failed: [{ tool: 'claude', step: 'upgrade' }] });
  assert.deepEqual(toolsNews(failed, {})?.failed, [{ tool: 'claude', step: 'upgrade' }], 'a failure is news every night it happens');
});

test('the line for the terminal names the log; Telegram gets tool names and versions only (ADR-008)', () => {
  const layout = toolsLayout('/var/egon');
  const report = parsed({ ...REPORT, failed: [{ tool: 'git', step: 'upgrade' }], major: { node: { version: '27.0.0', running: '26.14.0' } } });
  const news = toolsNews(report, {});
  assert.ok(news);
  assert.equal(
    toolsLine(MESSAGES.en, news, report, layout),
    "egon's tools on this Mac were updated: claude 2.1.332 → 2.1.339; the nightly update of egon's tools failed: git (brew upgrade); brew's output is in /var/egon/_tools/state/update.log; node 27.0.0 is available; egon's tools stay on node 26.14.0 until a person upgrades them. Once every project on this Mac supports it (engines in package.json, for example), run as mini: brew upgrade node",
  );
  assert.equal(
    MESSAGES.en.tg.tools(news),
    "egon's tools on this Mac were updated: claude 2.1.332 → 2.1.339. The nightly update of egon's tools failed: git. node 27.0.0 is available; egon stays on node 26.14.0 until a person upgrades it on this Mac. Details on the machine: egon host list",
  );
  const sent = MESSAGES.de.tg.tools(news) ?? '';
  assert.match(sent, /^egons Werkzeuge auf diesem Mac sind aktualisiert: claude 2\.1\.332 → 2\.1\.339\./);
  for (const text of [MESSAGES.en.tg.tools(news) ?? '', sent]) assert.doesNotMatch(text, /mini|update\.log|\/var\/egon/, 'no account, no path');
  assert.equal(MESSAGES.en.tg.tools({ updated: [{ tool: 'git', from: '2.56.0', to: '2.56.1' }], failed: [] }), "egon's tools on this Mac were updated: git 2.56.0 → 2.56.1.", 'nothing to look at: no pointer');
  assert.equal(MESSAGES.en.tg.tools({ updated: [], failed: [], check: { version: '2.1.339' } }), "claude 2.1.339 failed egon's check for new Claude Code versions; no FR continues until it passes. Details on the machine: egon host list");
});

test('what stands until a person acts: a waiting major and a failed last night, said at every start', () => {
  const layout = toolsLayout('/var/egon');
  assert.deepEqual(toolsAttention(MESSAGES.en, undefined, layout), []);
  assert.deepEqual(toolsAttention(MESSAGES.en, parsed(REPORT), layout), [], 'an update is told once, it does not stand');
  const standing = parsed({ ...REPORT, failed: [{ tool: 'brew', step: 'update' }], major: { node: { version: '27.0.0', running: '26.14.0' } } });
  assert.deepEqual(toolsAttention(MESSAGES.en, standing, layout), [
    "node 27.0.0 is available; egon's tools stay on node 26.14.0 until a person upgrades them. Once every project on this Mac supports it (engines in package.json, for example), run as mini: brew upgrade node",
    "the nightly update of egon's tools failed (2026-12-08 02:30 UTC): brew update; brew's output is in /var/egon/_tools/state/update.log, and it tries again the next night",
  ]);
});
