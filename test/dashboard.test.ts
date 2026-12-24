import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Notice } from '../core/channels.ts';
import { dashboardPage, foldRepeats, frFileUrl, type DashboardData, type PageFr } from '../core/dashboard.ts';
import { MESSAGES } from '../core/i18n.ts';
import { initialFrState, type FrState } from '../core/state.ts';

const NOW = new Date('2026-12-02T10:00:00Z');
const SHA = 'abc1234def5678abc1234def5678abc1234def56';
const state: FrState = {
  ...initialFrState({ id: '0001', base: 'main', baseSha: SHA, worktree: '/w', startedAt: '2026-12-02T09:00:00Z' }),
  title: 'Check the pages',
  path: 'docs/features/ready/0001-check-the-pages.md',
};

function page(over: Partial<DashboardData> = {}, fr: Partial<PageFr> = {}): string {
  const data: DashboardData = {
    repo: 'o/r',
    repoUrl: 'https://github.com/o/r',
    questions: [],
    frs: [{ state, ...fr }],
    notices: [],
    formKey: 'k',
    version: '0.1.3',
    host: '127.0.0.1:4000',
    startedAt: '2026-12-02T09:00:00Z',
    now: NOW,
    mark: '<svg></svg>',
    ...over,
  };
  return dashboardPage(data, MESSAGES.en);
}

test('the FR ID links its file on GitHub at the base it started from; without path or repoUrl it is text', () => {
  const url = frFileUrl('https://github.com/o/r', state);
  assert.equal(url, `https://github.com/o/r/blob/${SHA}/docs/features/ready/0001-check-the-pages.md`);
  assert.ok(page({}, { frUrl: url }).includes(`<a class="id" id="fr-0001-id" href="${url}" target="egon-github" title="the FR on GitHub">FR 0001</a>`));
  assert.equal(frFileUrl(undefined, state), undefined);
  assert.equal(frFileUrl('https://github.com/o/r', { ...state, path: undefined }), undefined);
  assert.ok(!page().includes('/blob/'), 'no link without a URL');
  assert.ok(page().includes('<span class="id" id="fr-0001-id">FR 0001</span>'));
});

test('links to GitHub open in one named tab, the same for every link; links within the page stay', () => {
  const html = page(
    {
      base: { base: 'main', sha: SHA, ok: true, at: '2026-12-02T09:00:00Z', ended: 'verify: exit code 0', log: '/l' },
      notices: [{ at: '2026-12-02T09:30:00Z', notice: { event: 'waiting_approval', fr: '0001', line: 'x', next: 'y', link: 'https://github.com/o/r/pull/9' } }],
    },
    { frUrl: 'https://github.com/o/r/blob/x/y.md', state: { ...state, pr: { number: 9, url: 'https://github.com/o/r/pull/9' } } },
  );
  const anchors = [...html.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
  const external = anchors.filter((a) => /href="https:/.test(a));
  assert.ok(external.length >= 4, `FR file, PR, notice and commit: ${external.length}`);
  for (const a of external) assert.match(a, / target="egon-github"/, a);
  for (const a of anchors.filter((x) => !/href="https:/.test(x))) assert.doesNotMatch(a, /target=/, a);
  // Only github.com keeps the opener that the named tab needs.
  const elsewhere = page({ notices: [{ at: '2026-12-02T09:30:00Z', notice: { event: 'info', line: 'x', next: 'y', link: 'https://example.test/run/1' } }] });
  assert.match(elsewhere, /<a class="link--ext" href="https:\/\/example\.test\/run\/1" target="_blank" rel="noopener noreferrer">/);
});

// FR 0001: the card of a blocked FR keeps what the notice said, while its blocking PR waits.
const STOP = { condition: '6', needed: 'A person splits the FR.', pr: { number: 12, url: 'https://github.com/o/r/pull/12' } };
const blocked = (stop?: FrState['stop']) => ({ state: { ...state, status: 'blocked' as const, ...(stop ? { stop } : {}) } });
const alerts = (html: string) => html.match(/<div class="alert tone-[a-z-]+"[^>]*>[\s\S]*?<\/div>/g) ?? [];

// R2.1
test('a blocked FR with its stop: an alert with the condition, the next step and the blocking PR', () => {
  const html = page({}, blocked(STOP));
  const [alert, ...more] = alerts(html);
  assert.equal(more.length, 0);
  assert.match(alert ?? '', /^<div class="alert tone-blocked" role="group" aria-label="Blocked">/);
  assert.match(alert ?? '', /<p class="alert__title">.*Stopped by condition 6<\/p>/);
  assert.match(alert ?? '', /<span class="next__label">Next step<\/span><span>A person splits the FR\.<\/span>/);
  assert.match(alert ?? '', /<span class="next__label">Blocking PR<\/span><span><a class="link--ext" href="https:\/\/github\.com\/o\/r\/pull\/12" target="egon-github">.*Pull request #12<\/a><\/span>/);
});

// R2.2, R2.3
test('a blocked FR without a stop has no alert; in German the title comes from the German catalog', () => {
  assert.deepEqual(alerts(page({}, blocked())), []);
  const de = dashboardPage({ repo: 'o/r', questions: [], frs: [blocked(STOP)], notices: [], formKey: 'k', version: '0.1.3', host: 'h', startedAt: '2026-12-02T09:00:00Z', now: NOW, mark: '' }, MESSAGES.de);
  assert.match(alerts(de)[0] ?? '', /Gestoppt durch Bedingung 6<\/p>/);
  assert.match(alerts(de)[0] ?? '', /<span class="next__label">Blockierender PR<\/span>/);
});

// R3.1
test('a stop with markup in needed and in the condition: only escaped on the page', () => {
  const html = page({}, blocked({ ...STOP, condition: 'fr-<b>1</b>', needed: 'Read <script>alert("x")</script> and docs/features/ready/0042-a-long-name.md' }));
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\//);
  assert.match(html, /Stopped by condition fr-&lt;b&gt;1&lt;\/b&gt;/);
  // A long word with / wraps as in the other texts (wrapping(), 25 characters and more).
  assert.match(html, /docs\/<wbr>features\/<wbr>ready\/<wbr>0042-a-long-name\.md/);
});

test('the area of an FR next to its ID; none without one', () => {
  assert.match(page({}, { state: { ...state, area: 'web' } }), /FR 0001<\/span><code><span class="sr-only">Area: <\/span>web<\/code>/);
  assert.doesNotMatch(page(), /Area: /);
});

test('tokens without cache reads, and the cache reads apart; a session from before usage counts as tokens', () => {
  const usage = { input: 1_000, cacheRead: 19_000_000, cacheWrite: 400_000, output: 100_000 };
  const sessions = [
    { kind: 'review' as const, id: 'a', round: 0, startedAt: '', tokens: 19_501_000, usage },
    { kind: 'build' as const, id: 'b', round: 0, startedAt: '', tokens: 2_000 },
  ];
  const html = page({}, { state: { ...state, sessions } });
  assert.match(html, /<div><dt>Tokens<\/dt><dd>503,000<\/dd><\/div>\n<div><dt>Cache reads<\/dt><dd>19,000,000<\/dd><\/div>/);
  const older = page({}, { state: { ...state, sessions: [sessions[1] as FrState['sessions'][number]] } });
  assert.match(older, /<div><dt>Tokens<\/dt><dd>2,000<\/dd><\/div>/);
  assert.doesNotMatch(older, /Cache reads/, 'nothing to split without usage');
});

test('the running session: kind, model, effort, since when, its last steps and how to follow it', () => {
  const html = page({}, { session: { kind: 'build', model: 'claude-opus-5-5', effort: 'high', startedAt: '2026-12-02T09:55:00Z', steps: ['I check <b>it</b>.', 'Bash: npm test <x>'] } });
  assert.match(html, /build session/);
  assert.match(html, /<code>claude-opus-5-5<\/code>/);
  assert.match(html, /effort high/);
  assert.match(html, /<pre class="pre" tabindex="0" role="group" aria-label="Last steps">I check &lt;b&gt;it&lt;\/b&gt;\.\nBash: npm test &lt;x&gt;<\/pre>/, 'a block of its own, one step a line, escaped');
  assert.ok(!page({}, { session: { kind: 'build', startedAt: '2026-12-02T09:55:00Z' } }).includes('Last steps'), 'no steps, no block');
  assert.match(html, /<div class="card__meta"><span><svg[^]*?<\/svg>Follow it in a terminal:<\/span><code>egon watch 0001<\/code><\/div>/, 'a meta row like the session line');
  assert.ok(!page().includes('egon watch'), 'nothing without a running session');
});

test('long lines (context, last action, a halt\'s command) sit in pre blocks the wrap rule of egon.css matches', () => {
  // FR 0004: egon.css wraps `.context>pre` and `.pre`; every such block must be one of them.
  const long = 'x'.repeat(400);
  const question = { id: 'q1', refs: {}, fr: '0001', stage: 'build' as const, text: 'Which?', context: long, options: [], askedAt: '2026-12-02T09:50:00Z', deadline: '2026-12-02T11:00:00Z' };
  const html = page(
    { questions: [{ question }], halt: { fr: '0001', reason: 'red', at: '2026-12-02T09:59:00Z', rerun: [`gh run rerun 1 --failed -R o/r ${'y'.repeat(160)}`] } },
    { session: { kind: 'build', startedAt: '2026-12-02T09:55:00Z', steps: [`Bash: ${'z'.repeat(160)}`] } },
  );
  assert.match(html, new RegExp(`<details class="context"[^>]*>[^]*?<pre tabindex="0">${long}</pre>`), 'the context: .context>pre');
  assert.match(html, new RegExp(`<pre class="pre"[^>]*>Bash: ${'z'.repeat(160)}</pre>`), 'the last action: .pre');
  assert.match(html, new RegExp(`<pre class="pre"[^>]*>gh run rerun 1 --failed -R o/r ${'y'.repeat(160)}</pre>`), 'the halt\'s command: .pre');
  // No other kind of pre on the page.
  for (const pre of html.match(/<pre[^>]*>/g) ?? []) assert.match(pre, /^<pre (class="pre" |tabindex="0">)/, pre);
});

/** The stepper's steps as "label|state", state done, current, failed or open. */
function steps(html: string): string[] {
  const ol = /<ol class="stepper"[^>]*>([^]*?)<\/ol>/.exec(html)?.[1] ?? '';
  return [...ol.matchAll(/<li class="stepper__step( is-done| is-current| is-failed)?"[^>]*><span class="stepper__dot">[^]*?<\/span>([^<]*)/g)].map(
    (x) => `${x[2]}|${(x[1] ?? '').trim().replace('is-', '') || 'open'}`,
  );
}

test('a fix round: Build done, Review current and naming the round, in stage build and in stage review (FR 0006)', () => {
  const inBuild = page({}, { state: { ...state, stage: 'build', status: 'running', fixRound: 1 }, fixRounds: 2 });
  assert.deepEqual(steps(inBuild), ['Build|done', 'Review, fix round 1 of 2|current', 'Deploy|open']);
  const inReview = page({}, { state: { ...state, stage: 'review', status: 'running', fixRound: 1 }, fixRounds: 2 });
  assert.deepEqual(steps(inReview), steps(inBuild));
  assert.match(inBuild, /Review, fix round 1 of 2<span class="sr-only"> \(current\)<\/span>/, 'the screen reader hears it too');
});

test('a fix round that fails shows Review as the failed step; without a fix round the stepper is as before (FR 0006)', () => {
  const failed = page({}, { state: { ...state, stage: 'build', status: 'failed', fixRound: 1 }, fixRounds: 2 });
  assert.deepEqual(steps(failed), ['Build|done', 'Review, fix round 1 of 2|failed', 'Deploy|open']);
  assert.deepEqual(steps(page({}, { state: { ...state, stage: 'build', status: 'running' } })), ['Build|current', 'Review|open', 'Deploy|open']);
  assert.deepEqual(steps(page({}, { state: { ...state, stage: 'review', status: 'running' } })), ['Build|done', 'Review|current', 'Deploy|open']);
});

test('Look again now: in the watch banner and on a card waiting for approval, nowhere else (FR 0007)', () => {
  const watch = { since: '2026-12-02T09:58:00Z', next: '2026-12-02T10:00:00Z', end: 'waiting_approval', message: 'merge: manual' };
  const waiting = { state: { ...state, status: 'waiting_approval' as const } };
  const count = (html: string) => html.match(/<form method="post" action="\/look">/g)?.length ?? 0;
  assert.equal(count(page({ watch, look: true }, waiting)), 2, 'banner and card');
  assert.match(page({ watch, look: true }, waiting), /<button class="btn btn--sm" type="submit">Look again now<\/button>/);
  assert.equal(count(page({ watch, look: true })), 1, 'a running FR: only the banner');
  assert.equal(count(page({ look: true }, waiting)), 0, 'no pause: the run works');
  assert.equal(count(page({ watch }, waiting)), 0, 'not watching');
  assert.equal(count(page({ watch, look: true, halt: { fr: '0001', reason: 'red', at: '2026-12-02T09:59:00Z' } }, waiting)), 0, 'halted');
});

const note = (at: string, event: Notice['event'], fr?: string, line: string = event) => ({ at, notice: { event, ...(fr ? { fr } : {}), line, next: '' } });
/** The notices outside "Earlier" and inside it, by their line, in page order. */
function folded(html: string): { current: string[]; earlier: string[] } {
  const section = /<section class="section" id="notices"[^]*?<\/section>/.exec(html)?.[0] ?? '';
  const [outside = '', inside = ''] = section.split('<details class="context">');
  const lines = (part: string) => [...part.matchAll(/<\/span>(?: <span class="id">FR [0-9]+<\/span>)? ([^<]+)<\/span>/g)].map((x) => x[1] ?? '');
  return { current: lines(outside), earlier: lines(inside) };
}

test('settled notices fold into Earlier: a newer one for the same FR settles the older (FR 0009)', () => {
  const html = page({ notices: [note('2026-12-02T09:50:00Z', 'merged', '0004', 'merged'), note('2026-12-02T09:40:00Z', 'waiting_approval', '0004', 'needs approval')] });
  assert.deepEqual(folded(html), { current: ['merged'], earlier: ['needs approval'] });
  const earlier = html.slice(html.indexOf('<details class="context">'));
  assert.ok(!earlier.includes('notice--loud'), 'never loud when settled');
  assert.match(earlier, /^<details class="context">\n<summary><svg[^]*?<\/svg>Earlier \(1\)<\/summary>/, 'closed, with the number');
});

test('Earlier: the newest of each FR stays out, and of the notices without an FR the newest; none settled, no Earlier (FR 0009)', () => {
  const two = page({ notices: [note('2026-12-02T09:50:00Z', 'merged', '0002', 'b2'), note('2026-12-02T09:45:00Z', 'waiting_approval', '0004', 'a2'), note('2026-12-02T09:40:00Z', 'info', '0002', 'b1')] });
  assert.deepEqual(folded(two), { current: ['b2', 'a2'], earlier: ['b1'] });
  const loose = page({ notices: [note('2026-12-02T09:50:00Z', 'info', undefined, 'newer'), note('2026-12-02T09:40:00Z', 'failed', undefined, 'older')] });
  assert.deepEqual(folded(loose), { current: ['newer'], earlier: ['older'] });
  const none = page({ notices: [note('2026-12-02T09:50:00Z', 'merged', '0002', 'only')] });
  assert.ok(!none.includes('<details class="context">'));
  assert.ok(!none.includes('Earlier'));
});

test('watching: the header says so, with why and the next look; halted wins', () => {
  const watch = { since: '2026-12-02T09:58:00Z', next: '2026-12-02T10:00:00Z', end: 'idle', message: 'nothing to take' };
  const html = page({ watch });
  assert.match(html, /Watching/);
  assert.match(html, /Watching since/);
  assert.match(html, /nothing to take/);
  assert.match(html, /next check of GitHub/);
  const halted = page({ watch, halt: { fr: '0001', reason: 'post_merge red', at: '2026-12-02T09:59:00Z' } });
  assert.match(halted, /Halted since/);
  assert.ok(!halted.includes('Watching since'));
});

test('a repeat takes the place of its own state only: another reason before it, another kind, FR or run stays (FR 0034 R5)', () => {
  const again = (at: string, line: string, since: string, event: Notice['event'] = 'waiting_approval') => {
    const n = note(at, event, '0004', line);
    return { ...n, notice: { ...n.notice, since } };
  };
  const lines = (notices: Parameters<typeof foldRepeats>[0]) => foldRepeats(notices).map((n) => n.notice.line);
  assert.deepEqual(
    lines([
      again('2026-12-02T09:50:00Z', 'b again', '2026-12-02T08:50:00Z'),
      note('2026-12-02T09:00:00Z', 'waiting_approval', '0005', 'another FR'),
      note('2026-12-02T08:55:00Z', 'info', '0004', 'another kind'),
      note('2026-12-02T08:50:00Z', 'waiting_approval', '0004', 'b'),
      again('2026-12-02T08:40:00Z', 'a again', '2026-12-02T07:40:00Z'),
      note('2026-12-02T07:40:00Z', 'waiting_approval', '0004', 'a'),
      note('2026-12-02T07:00:00Z', 'waiting_approval', '0004', 'an earlier run'),
    ]),
    ['b again', 'another FR', 'another kind', 'a again', 'an earlier run'],
  );
  // The daily reminder of an unexpected end keeps its rule: each one stays a notice.
  assert.equal(lines([again('2026-12-02T09:50:00Z', 'still', '2026-12-01T09:50:00Z', 'failed'), note('2026-12-01T09:50:00Z', 'failed', '0004', 'ended')]).length, 2);
});

/** The banner sits in the page's content, so it has its width, margins and gap (FR 0057). */
const banners = (html: string) => html.match(/<div class="banner /g)?.length ?? 0;
const first = (tone: string) => new RegExp(`</header>\\s*<main class="page">\\s*<div class="banner ${tone}" role="status">`);

test('R1.1: the watch banner directly follows <main class="page">, and it is the only banner (FR 0057)', () => {
  const html = page({ watch: { since: '2026-12-02T09:58:00Z', next: '2026-12-02T10:00:00Z', end: 'waiting_approval', message: 'merge: manual' } });
  assert.match(html, first('tone-neutral'));
  assert.equal(banners(html), 1);
});

test('R1.2: the halt banner directly follows <main class="page">, and it is the only banner (FR 0057)', () => {
  const html = page({ halt: { fr: '0001', reason: 'red', at: '2026-12-02T09:59:00Z' } });
  assert.match(html, first('tone-blocked'));
  assert.equal(banners(html), 1);
});

test('R1.3: without watch and halt, the layout directly follows <main class="page"> (FR 0057)', () => {
  const html = page();
  assert.match(html, /<\/header>\s*<main class="page">\s*<div class="layout">/);
  assert.equal(banners(html), 0);
});
