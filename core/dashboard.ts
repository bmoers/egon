// The pages of the channel `local` in the markup of the design system (docs/design, the
// `preview.html` of each component): dashboard, hint page and 404. Pure functions from the run
// state to HTML; the server, the key and the checks stay in local-channel.ts.
//
// Every value is escaped. Text comes from the catalog (core/i18n.ts) or from the run state;
// nothing is shown that the run state does not hold (Boris, 01.12.2026): the FR title only
// when reserve kept it, no run phase beyond halted, no option hints. Status always with label and icon, never colour
// alone; no inline style, no inline script, no data URI (CSP `default-src 'self'`).
import { activityWords } from './activity.ts';
import type { BaseVerify } from './base-verify.ts';
import { labelOf, SAID_AGAIN, type AskedQuestion, type ChannelAnswer, type Notice, type NoticeEvent } from './channels.ts';
import type { Messages, PageStatus } from './i18n.ts';
import type { Activity, Elsewhere, Halt, Watch } from './runstate.ts';
import { metricsOf } from './steps/finalize.ts';
import { activeSeconds, type FrState, type Stage } from './state.ts';

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
}

const e = escapeHtml;

/**
 * Escaped, with a break opportunity after every `/` in a long word: URLs and paths in text from
 * the core (a next step with a PR link) would push the page wider than a phone otherwise, and
 * the stylesheet stays as the design system ships it.
 */
function wrapping(text: string): string {
  return e(text).replace(/\S{25,}/g, (word) => word.replace(/\//g, '/<wbr>'));
}

export interface PageQuestion {
  readonly question: AskedQuestion;
  /** The title of the FR, when its run state has one. */
  readonly title?: string;
  /** The FR file on GitHub at the base it started from, when the run state has its path. */
  readonly frUrl?: string;
  readonly answer?: ChannelAnswer;
  /** The channel that took the answer, when it was not this page. */
  readonly answeredIn?: string;
}

export interface PageFr {
  readonly state: FrState;
  /** limits.fix_rounds of the profile the FR started with, when it can be read. */
  readonly fixRounds?: number;
  /** The FR file on GitHub at the base it started from, when the run state has its path. */
  readonly frUrl?: string;
  /** The session that runs now, with model and effort from the FR's frozen profile. */
  readonly session?: PageSession;
}

export interface PageSession {
  readonly kind: string;
  readonly model?: string;
  readonly effort?: string;
  readonly startedAt: string;
  /** Its last texts and tool calls, oldest first (lastSteps in core/session-log.ts, FR 0008). */
  readonly steps?: readonly string[];
}

/** The FR file at the commit the FR started from: what egon builds, as the person wrote it. */
export function frFileUrl(repoUrl: string | undefined, state: Pick<FrState, 'path' | 'baseSha'>): string | undefined {
  return repoUrl && state.path && state.baseSha ? `${repoUrl}/blob/${state.baseSha}/${state.path}` : undefined;
}

/**
 * href and target of a link to GitHub: every one opens in the same named tab, so the page stays
 * and the clicks do not pile up tabs (Boris, 2026-12-02). No rel="noopener": it would put the
 * tab into a browsing context group of its own, and the next click would not find it by name.
 * The page sends `Referrer-Policy: no-referrer`, so GitHub learns nothing of its address.
 * Only github.com gets that opener; any other address, should one come along, opens without
 * it (reverse tabnabbing).
 */
function external(url: string): string {
  return url.startsWith('https://github.com/') ? `href="${e(url)}" target="egon-github"` : `href="${e(url)}" target="_blank" rel="noopener noreferrer"`;
}

/** The FR ID: a link to its file when there is one, else text. */
function frId(id: string, url: string | undefined, m: Messages, elementId?: string): string {
  const attr = elementId ? ` id="${e(elementId)}"` : '';
  return url ? `<a class="id"${attr} ${external(url)} title="${e(m.page.frFile)}">FR ${e(id)}</a>` : `<span class="id"${attr}>FR ${e(id)}</span>`;
}

export interface PageNotice {
  readonly notice: Notice;
  /** When the notice reached this channel; Notice has no time of its own. */
  readonly at: string;
}

export interface DashboardData {
  /** owner/name of origin, else the directory name. */
  readonly repo: string;
  /** https://github.com/owner/name, when origin is on GitHub. */
  readonly repoUrl?: string;
  readonly halt?: Halt;
  /** While run watches for the next thing to do (ADR-002 §2.3). */
  readonly watch?: Watch;
  /** What the run is doing now (FR 0054); shown neither while it watches nor while it is halted. */
  readonly activity?: Activity;
  /** The run watches, and "Look again now" can end its pause (FR 0007). */
  readonly look?: boolean;
  readonly base?: BaseVerify;
  readonly questions: readonly PageQuestion[];
  readonly frs: readonly PageFr[];
  /** FRs reserved on origin without run state here, as the run last saw them (ADR-013 §2.5). */
  readonly elsewhere?: Elsewhere;
  readonly notices: readonly PageNotice[];
  readonly formKey: string;
  readonly version: string;
  /** 127.0.0.1:<port> */
  readonly host: string;
  readonly startedAt: string;
  readonly now: Date;
  /** The head of the robot as inline SVG (assets/dashboard/mark.svg). */
  readonly mark: string;
}

/** Tone, icon and extra class per status (docs/design/README.md, StatusBadge). */
const BADGES: Readonly<Record<PageStatus, { readonly tone: string; readonly icon: string; readonly extra?: string }>> = {
  running: { tone: 'running', icon: 'running', extra: 'is-running' },
  waiting_input: { tone: 'waiting-input', icon: 'waiting-input', extra: 'badge--solid' },
  waiting_approval: { tone: 'waiting-approval', icon: 'waiting-approval', extra: 'badge--solid' },
  waiting_merge: { tone: 'waiting-approval', icon: 'waiting-approval', extra: 'badge--solid' },
  blocked: { tone: 'blocked', icon: 'blocked' },
  halted: { tone: 'blocked', icon: 'halted' },
  idle: { tone: 'neutral', icon: 'idle' },
  failed: { tone: 'failed', icon: 'failed' },
  failing: { tone: 'failed', icon: 'failed' },
  expired: { tone: 'failed', icon: 'clock' },
  complete: { tone: 'complete', icon: 'complete' },
  answered: { tone: 'complete', icon: 'complete' },
  passing: { tone: 'complete', icon: 'check' },
};

/** Tone and icon per notice (NoticeItem); `loud` only for the two that wait for a person. */
const NOTICES: Readonly<Record<NoticeEvent, { readonly tone: string; readonly icon: string; readonly loud?: true }>> = {
  question: { tone: 'waiting-input', icon: 'waiting-input', loud: true },
  started: { tone: 'running', icon: 'running' },
  waiting_approval: { tone: 'waiting-approval', icon: 'waiting-approval', loud: true },
  // Nothing starts until something changes, as with a halted queue; the clock says it waits.
  waiting: { tone: 'blocked', icon: 'clock' },
  failed: { tone: 'failed', icon: 'failed' },
  merged: { tone: 'complete', icon: 'merged' },
  halted: { tone: 'blocked', icon: 'halted' },
  stopped: { tone: 'neutral', icon: 'stopped' },
  report: { tone: 'neutral', icon: 'report' },
  info: { tone: 'neutral', icon: 'info' },
  updated: { tone: 'neutral', icon: 'info' },
  tools: { tone: 'neutral', icon: 'info' },
};

const STAGES: readonly Stage[] = ['build', 'review', 'deploy'];

/** A context longer than this starts closed (ContextBlock). */
const CONTEXT_OPEN_LINES = 12;

/** An icon from the sprite; presentation attributes are on its symbols. */
function icon(name: string): string {
  return `<svg class="icon" width="16" height="16" aria-hidden="true"><use href="/icons.svg#i-${name}"></use></svg>`;
}

function badge(status: PageStatus, m: Messages): string {
  const b = BADGES[status];
  return `<span class="badge tone-${b.tone}${b.extra ? ` ${b.extra}` : ''}">${icon(b.icon)}${e(m.page.status[status])}</span>`;
}

/** Local time of day; with the date when it is not today. */
function clock(iso: string, m: Messages, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return e(iso);
  const sameDay = at.toDateString() === now.toDateString();
  const text = new Intl.DateTimeFormat(m.page.locale, {
    ...(sameDay ? {} : { weekday: 'short', day: 'numeric', month: 'short' }),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  return `<time datetime="${e(at.toISOString())}">${e(text)}</time>`;
}

/**
 * The stages of an FR. During a fix round the run state is back in `build`, but the FR has been
 * through its review: Build stays done and Review is current, its label naming the fix round, so
 * the stepper never goes back (FR 0006). The sprite has no loop icon; the label carries it.
 */
function stepper(stage: Stage, status: FrState['status'], m: Messages, fix?: { readonly round: number; readonly of: number | undefined }): string {
  const inFixRound = fix !== undefined && fix.round > 0 && (stage === 'build' || stage === 'review');
  const current = STAGES.indexOf(inFixRound ? 'review' : stage);
  const steps = STAGES.map((s, i) => {
    const label = e(inFixRound && s === 'review' && fix ? m.page.reviewInFixRound(fix.round, fix.of) : m.page.stage[s]);
    if (i < current || (i === current && status === 'complete')) {
      return `<li class="stepper__step is-done"><span class="stepper__dot">${icon('check')}</span>${label}<span class="sr-only">${e(m.page.stepDone)}</span></li>`;
    }
    if (i === current && status === 'failed') {
      return `<li class="stepper__step is-failed" aria-current="step"><span class="stepper__dot">${icon('failed')}</span>${label}<span class="sr-only">${e(m.page.stepFailed)}</span></li>`;
    }
    if (i === current) {
      return `<li class="stepper__step is-current" aria-current="step"><span class="stepper__dot">${i + 1}</span>${label}<span class="sr-only">${e(m.page.stepCurrent)}</span></li>`;
    }
    return `<li class="stepper__step"><span class="stepper__dot">${i + 1}</span>${label}</li>`;
  });
  return `<ol class="stepper" aria-label="${e(m.page.stageLabel)}">${steps.join('')}</ol>`;
}

/** While the run pauses between two looks, and nothing halted it (FR 0007). */
function canLook(data: DashboardData): boolean {
  return data.look === true && data.watch !== undefined && data.halt === undefined;
}

/** What the run is doing now: nothing while it pauses, and nothing beside a halt (FR 0054). */
function activityOf(data: DashboardData): Activity | undefined {
  return data.halt || data.watch ? undefined : data.activity;
}

/** "Look again now": a form like the answer's, guarded the same way; it ends the pause only. */
function lookForm(data: DashboardData, m: Messages): string {
  return `<form method="post" action="/look"><input type="hidden" name="key" value="${e(data.formKey)}"><button class="btn btn--sm" type="submit">${e(m.page.lookAgain)}</button></form>`;
}

function next(text: string, m: Messages): string {
  return `<p class="next"><span class="next__label">${e(m.page.nextStep)}</span><span>${wrapping(text)}</span></p>`;
}

function prLink(pr: { readonly number: number; readonly url: string }, m: Messages): string {
  return `<a class="link--ext" ${external(pr.url)}>${icon('pr')}${e(m.page.pr(pr.number))}</a>`;
}

function empty(title: string, text: string, tone: string | undefined, iconName: string): string {
  return `<div class="empty${tone ? ` tone-${tone}` : ''}">${icon(iconName)}<p class="empty__title">${e(title)}</p><p>${e(text)}</p></div>`;
}

function questionCard(p: PageQuestion, data: DashboardData, m: Messages): string {
  const q = p.question;
  const qid = `q-${q.id}`;
  const ref = `<span class="question__ref">${frId(q.fr, p.frUrl, m)}${p.title ? ` ${e(p.title)}` : ''}</span>`;
  const text = `<h3 class="question__text" id="${e(qid)}-text">${e(q.text)}</h3>`;
  const answered = p.answer !== undefined || p.answeredIn !== undefined;
  if (answered) {
    const what = p.answer
      ? `<span class="outcome__answer">${e(p.answer.text)}</span> <span class="muted">${e(m.page.answeredAt)} ${clock(p.answer.at, m, data.now)}</span>`
      : `<span class="muted">${e(m.page.answeredIn(p.answeredIn ?? ''))}</span>`;
    return [
      `<article class="card question question--closed tone-complete" aria-labelledby="${e(qid)}-text">`,
      `<header class="card__head">${badge('answered', m)}${ref}</header>`,
      text,
      `<p class="outcome">${icon('complete')}<span>${what}</span></p>`,
      '</article>',
    ].join('\n');
  }
  if (Date.parse(q.deadline) <= data.now.getTime()) {
    return [
      `<article class="card question question--closed tone-failed" aria-labelledby="${e(qid)}-text">`,
      `<header class="card__head">${badge('expired', m)}${ref}</header>`,
      text,
      `<p class="outcome">${icon('clock')}<span><span class="outcome__answer">${e(m.page.noAnswerBy)} ${clock(q.deadline, m, data.now)}.</span> <span class="muted">${e(m.page.expiredWhat)}</span></span></p>`,
      next(m.page.expiredNext, m),
      '</article>',
    ].join('\n');
  }
  const minutes = Math.ceil((Date.parse(q.deadline) - data.now.getTime()) / 60_000);
  const lines = q.context === '' ? 0 : q.context.replace(/\n+$/, '').split('\n').length;
  const options = q.options.map(
    (opt, i) =>
      `<label class="choice"><input type="radio" name="option" value="${e(opt)}" id="${e(qid)}-opt-${i}"><span class="choice__body"><span class="choice__label">${e(opt)}</span></span></label>`,
  );
  const withOptions = q.options.length > 0;
  return [
    `<article class="card question question--open tone-waiting-input" aria-labelledby="${e(qid)}-text">`,
    '<header class="card__head">',
    badge('waiting_input', m),
    ref,
    stepper(q.stage, 'waiting_input', m),
    // One span after the icon: with a date the parts would otherwise become columns of the flex row.
    `<span class="deadline card__end">${icon('clock')}<span>${e(m.page.answerBefore)} ${clock(q.deadline, m, data.now)} (${e(m.page.inTime(minutes))})</span></span>`,
    '</header>',
    text,
    ...(lines > 0
      ? [
          `<details class="context"${lines <= CONTEXT_OPEN_LINES ? ' open' : ''}>`,
          `<summary>${icon('chevron')}${e(m.page.context)}<span class="context__meta">${e(m.page.lines(lines))}</span></summary>`,
          `<pre tabindex="0">${e(q.context)}</pre>`,
          '</details>',
        ]
      : []),
    '<form class="question__form" method="post" action="/answer">',
    `<input type="hidden" name="fr" value="${e(q.fr)}"><input type="hidden" name="asked" value="${e(q.askedAt)}"><input type="hidden" name="key" value="${e(data.formKey)}">`,
    ...(withOptions ? [`<fieldset class="choices">`, `<legend>${e(m.page.chooseOne)}</legend>`, options.join(''), '</fieldset>'] : []),
    '<div class="field">',
    `<label class="field__label" for="${e(qid)}-free">${e(withOptions ? m.page.ownWords : m.page.yourAnswer)}</label>`,
    `<textarea class="input" id="${e(qid)}-free" name="text" rows="3"${withOptions ? ` aria-describedby="${e(qid)}-free-hint"` : ''}></textarea>`,
    ...(withOptions ? [`<p class="field__hint" id="${e(qid)}-free-hint">${e(m.page.freeTextWins)}</p>`] : []),
    '</div>',
    '<div class="actions">',
    `<button class="btn btn--primary" type="submit">${e(m.page.sendAnswer)}</button>`,
    `<span class="actions__note">${e(m.page.continuesWhenAnswered(q.fr))}</span>`,
    '</div>',
    '</form>',
    '</article>',
  ].join('\n');
}

/**
 * The tokens of the FR's sessions without cache reads, and the cache reads apart. Each call of
 * a session reads its whole context from the cache again, so cache reads are most of the sum
 * (FR 0002 on egon.works: 93 %) and cost a fraction of the rest. A session from before `usage`
 * counts with all its tokens. The implementation notes keep the sum (ADR-003 §2.3 no. 11).
 */
function tokenSplit(s: FrState): { readonly fresh?: number; readonly cacheReads?: number } {
  let fresh: number | undefined;
  let cacheReads: number | undefined;
  for (const x of s.sessions) {
    if (x.usage) {
      fresh = (fresh ?? 0) + x.usage.input + x.usage.cacheWrite + x.usage.output;
      cacheReads = (cacheReads ?? 0) + x.usage.cacheRead;
    } else if (x.tokens !== undefined) {
      fresh = (fresh ?? 0) + x.tokens;
    }
  }
  return { ...(fresh === undefined ? {} : { fresh }), ...(cacheReads === undefined ? {} : { cacheReads }) };
}

function frCard(p: PageFr, data: DashboardData, m: Messages): string {
  const s = p.state;
  const id = `fr-${s.id}`;
  const metrics = metricsOf(s, data.now);
  const tokens = tokenSplit(s);
  const seconds = activeSeconds(s, data.now);
  const activity = p.session ? undefined : activityOf(data);
  const fmt = new Intl.NumberFormat(m.page.locale === 'de-CH' ? 'de-CH' : 'en-US');
  return [
    `<article class="card fr" id="${e(id)}" aria-labelledby="${e(id)}-${s.title ? 't' : 'id'}">`,
    `<header class="card__head">${frId(s.id, p.frUrl, m, `${id}-id`)}${s.area ? `<code><span class="sr-only">${e(m.page.area)}: </span>${e(s.area)}</code>` : ''}${badge(labelOf(s.status, s.needs), m)}${s.title ? `<h3 class="card__title" id="${e(id)}-t">${e(s.title)}</h3>` : ''}</header>`,
    '<div class="card__meta">',
    stepper(s.stage, s.status, m, { round: s.fixRound, of: p.fixRounds }),
    `<span>${e(s.fixRound > 0 ? m.page.fixRound(s.fixRound, p.fixRounds) : m.page.noFixRound)}</span>`,
    s.pr ? prLink(s.pr, m) : `<span>${e(m.page.noPr)}</span>`,
    '</div>',
    ...(s.status === 'waiting_approval' && canLook(data) ? [lookForm(data, m)] : []),
    ...(p.session ? sessionLines(s.id, p.session, data, m) : []),
    ...(activity?.fr === s.id ? [activityLine(activity, data, m)] : []),
    ...(s.status === 'failed' && s.failure
      ? [
          `<div class="alert tone-failed" role="group" aria-label="${e(m.page.status.failed)}">`,
          `<p class="alert__title">${icon('failed')}${e(m.page.failedSince)} ${clock(s.failure.at, m, data.now)}</p>`,
          `<pre class="pre" tabindex="0">${e(s.failure.message)}</pre>`,
          next(s.failure.lost ? m.letGoHere(s.id, s.conversation !== undefined) : m.fixThenResume(s.id), m),
          '</div>',
        ]
      : []),
    // A blocked FR keeps what the notice `stopped` said, while its blocking PR waits (FR 0001).
    ...(s.status === 'blocked' && s.stop
      ? [
          `<div class="alert tone-blocked" role="group" aria-label="${e(m.page.status.blocked)}">`,
          `<p class="alert__title">${icon('blocked')}${e(m.page.stoppedBy(s.stop.condition))}</p>`,
          next(s.stop.needed, m),
          `<p class="next"><span class="next__label">${e(m.page.blockingPr)}</span><span>${prLink(s.stop.pr, m)}</span></p>`,
          '</div>',
        ]
      : []),
    '<dl class="metrics">',
    ...(tokens.fresh === undefined ? [] : [`<div><dt>${e(m.page.tokens)}</dt><dd>${e(fmt.format(tokens.fresh))}</dd></div>`]),
    ...(tokens.cacheReads === undefined ? [] : [`<div><dt>${e(m.page.cacheReads)}</dt><dd>${e(fmt.format(tokens.cacheReads))}</dd></div>`]),
    ...(metrics.costUsd === undefined ? [] : [`<div><dt>${e(m.page.cost)}</dt><dd>${e(m.page.costValue(metrics.costUsd.toFixed(2)))}</dd></div>`]),
    `<div><dt>${e(m.page.duration)}</dt><dd>${e(m.page.durationValue(seconds))}</dd></div>`,
    '</dl>',
    '</article>',
  ].join('\n');
}

/** What the run does for this FR where no session of it runs: a row as the session's. */
function activityLine({ fr: _here, ...activity }: Activity, data: DashboardData, m: Messages): string {
  // One span after the icon, for the text and its breaks: each would be an item of the flex row.
  return `<div class="card__meta"><span>${icon('running')}<span>${wrapping(activityWords(activity))}</span></span><span>${e(m.page.since)} ${clock(activity.since, m, data.now)}</span></div>`;
}

/**
 * The session that runs now: kind, model, effort, since when, its last steps, how to follow it.
 * Both lines with an icon are `card__meta` rows, so icon, size and centre match. The last steps
 * are what `egon watch` prints, its last 8 steps in the same words (FR 0008, FR 0055): a `pre`
 * of the design system that wraps (FR 0004, egon.css), so a phone does not scroll sideways.
 */
function sessionLines(id: string, s: PageSession, data: DashboardData, m: Messages): string[] {
  const parts = [`${icon('running')}${e(m.page.session(s.kind))}`, ...(s.model ? [`<code>${e(s.model)}</code>`] : []), ...(s.effort ? [`${e(m.page.effort)} ${e(s.effort)}`] : []), `${e(m.page.since)} ${clock(s.startedAt, m, data.now)}`];
  return [
    `<div class="card__meta">${parts.map((x) => `<span>${x}</span>`).join('')}</div>`,
    ...(s.steps && s.steps.length > 0 ? [`<pre class="pre" tabindex="0" role="group" aria-label="${e(m.page.lastSteps)}">${s.steps.map(e).join('\n')}</pre>`] : []),
    `<div class="card__meta"><span>${icon('terminal')}${e(m.page.follow)}</span><code>egon watch ${e(id)}</code></div>`,
  ];
}

/**
 * A link by a short name, never by its address: a long address does not break, and pushed the
 * notice's text under its time (Boris, 2026-12-16). A pull request by its number, the file of
 * the notice's FR as that, anything else by its host.
 */
function noticeLink(url: string, m: Messages, fr?: string): string {
  const pr = /\/pull\/([0-9]+)$/.exec(url)?.[1];
  const name = pr ? m.page.pr(Number(pr)) : fr && url.includes('/blob/') ? m.page.frOnGitHub(fr) : hostOf(url);
  return `<a class="link--ext" ${external(url)}>${icon(pr ? 'pr' : 'external')}${e(name)}</a>`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

/** An address on GitHub, up to a mark that ends the sentence around it. */
const GITHUB_URL = /https:\/\/github\.com\/[^\s<>"']*[^\s<>"'.,;:!?)]/g;

/**
 * Text of a notice: an address on GitHub in it becomes a link by its short name; any other
 * address stays text, since the text may come from a session or a check (data, not ours to link).
 */
function noticeText(text: string, m: Messages): string {
  const parts: string[] = [];
  let from = 0;
  for (const found of text.matchAll(GITHUB_URL)) {
    parts.push(wrapping(text.slice(from, found.index)), noticeLink(found[0], m));
    from = found.index + found[0].length;
  }
  return [...parts, wrapping(text.slice(from))].join('');
}

/**
 * A state said several times is one notice (ADR-008 §2.3): a repeat takes the place of what it
 * repeats, the notices of its kind and FR from its `since` on. A notice from before is another
 * state and stays. `notices` are newest first.
 */
export function foldRepeats(notices: readonly PageNotice[]): PageNotice[] {
  const since = new Map<string, number>();
  return notices.filter(({ notice: n, at }) => {
    if (!SAID_AGAIN.has(n.event)) return true;
    const key = `${n.event}|${n.fr ?? ''}`;
    const from = since.get(key);
    // A time that cannot be read replaces nothing.
    if (from !== undefined && Date.parse(at) >= from) return false;
    if (n.since) since.set(key, Date.parse(n.since));
    return true;
  });
}

/**
 * The notices as they stand (FR 0009): a notice is settled once a newer one exists for the same
 * FR, or, without an FR, once a newer one without an FR exists. The current ones show as before;
 * the settled ones fold into "Earlier (n)", closed, never loud. `notices` are newest first.
 */
export function settleNotices(notices: readonly PageNotice[]): { readonly current: PageNotice[]; readonly settled: PageNotice[] } {
  const seen = new Set<string>();
  const current: PageNotice[] = [];
  const settled: PageNotice[] = [];
  for (const n of notices) {
    const key = n.notice.fr ?? '';
    (seen.has(key) ? settled : current).push(n);
    seen.add(key);
  }
  return { current, settled };
}

function noticeLists(data: DashboardData, m: Messages): string[] {
  const { current, settled } = settleNotices(data.notices);
  return [
    '<ul class="notices">',
    ...current.map((n) => noticeItem(n, data, m)),
    '</ul>',
    ...(settled.length > 0
      ? [
          '<details class="context">',
          `<summary>${icon('chevron')}${e(m.page.earlier(settled.length))}</summary>`,
          '<ul class="notices">',
          ...settled.map((n) => noticeItem(n, data, m, false)),
          '</ul>',
          '</details>',
        ]
      : []),
  ];
}

function noticeItem(p: PageNotice, data: DashboardData, m: Messages, loud = true): string {
  const n = p.notice;
  const look = NOTICES[n.event] ?? NOTICES.info;
  return [
    `<li class="notice tone-${look.tone}${look.loud && loud ? ' notice--loud' : ''}">`,
    `<span class="notice__icon">${icon(look.icon)}</span>`,
    '<div class="notice__body">',
    `<span><span class="notice__kind">${e(m.page.kind[labelOf(n.event, n.needs)] ?? n.event)}</span>${n.fr ? ` <span class="id">FR ${e(n.fr)}</span>` : ''} ${noticeText(n.line, m)}</span>`,
    // Label and text are rows of the body's grid, not a `.next` (a flex row): the label would take
    // a third of a notice's width beside the text.
    ...(n.next.trim() !== '' ? [`<span class="next__label">${e(m.page.nextStep)}</span>`, `<span>${noticeText(n.next, m)}</span>`] : []),
    ...(n.link ? [`<span>${noticeLink(n.link, m, n.fr)}</span>`] : []),
    '</div>',
    `<span class="notice__time">${clock(p.at, m, data.now)}</span>`,
    '</li>',
  ].join('\n');
}

function head(m: Messages, title: string, notify: boolean, script: boolean): string {
  const fav = notify ? 'favicon-notify' : 'favicon';
  return [
    '<!doctype html>',
    `<html lang="${m.lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="dark light">',
    `<title>${e(title)}</title>`,
    '<link rel="stylesheet" href="/egon.css">',
    `<link rel="icon" href="/${fav}.svg" type="image/svg+xml">`,
    `<link rel="icon" href="/${fav}-32.png" sizes="32x32" type="image/png">`,
    ...(script ? ['<script src="/app.js" defer></script>'] : []),
    '</head>',
    '<body>',
  ].join('\n');
}

function wordmark(mark: string): string {
  return `<a class="wordmark" href="/">${mark}egon</a>`;
}

/** Open questions by deadline, soonest first; closed ones below in the order they came. */
export function openQuestions(questions: readonly PageQuestion[], now: Date): PageQuestion[] {
  return questions.filter((q) => !q.answer && !q.answeredIn && Date.parse(q.question.deadline) > now.getTime());
}

/**
 * FRs another instance builds: who, and since when. Only when there is one; the name and the date
 * come from a commit on origin and are data, escaped like everything else on the page.
 */
function elsewhereSection(data: DashboardData, m: Messages): string[] {
  const seen = data.elsewhere;
  if (!seen || seen.frs.length === 0) return [];
  return [
    '<section class="section" id="elsewhere" aria-labelledby="elsewhere-t">',
    `<div class="section__head"><h2 class="section__title" id="elsewhere-t">${e(m.page.elsewhere)}</h2><span class="section__count">${e(m.page.frCount(seen.frs.length))}</span></div>`,
    ...seen.frs.map((f) => {
      const id = `elsewhere-${f.id}`;
      return [
        `<article class="card fr" id="${e(id)}" aria-labelledby="${e(id)}-t">`,
        `<header class="card__head">${frId(f.id, undefined, m, `${id}-id`)}<h3 class="card__title" id="${e(id)}-t">${e(f.mine ? m.page.elsewhereLost : m.page.elsewhereBy(f.instance))}</h3></header>`,
        `<div class="card__meta">${f.since ? `<span>${e(m.page.elsewhereSince)} ${clock(f.since, m, data.now)}</span>` : ''}<span>${e(m.page.elsewhereSeen)} ${clock(seen.lookedAt, m, data.now)}</span></div>`,
        '</article>',
      ].join('\n');
    }),
    '</section>',
  ];
}

export function dashboardPage(data: DashboardData, m: Messages): string {
  const open = openQuestions(data.questions, data.now).sort((a, b) => Date.parse(a.question.deadline) - Date.parse(b.question.deadline));
  const closed = data.questions.filter((q) => !open.includes(q));
  const base = data.base;
  const activity = activityOf(data);
  const sha = base ? base.sha.slice(0, 7) : '';
  const verify = base
    ? `${icon('commit')}${base.base ? `${e(m.page.verifyOn)} <code>${e(base.base)}</code>` : e(m.page.verifyOnBase)} ${data.repoUrl ? `<a class="sha" ${external(`${data.repoUrl}/commit/${base.sha}`)}>${e(sha)}</a>` : `<span class="sha">${e(sha)}</span>`} ${badge(base.ok ? 'passing' : 'failing', m)}`
    : `${icon('commit')}${e(m.page.verifyOnBase)}: ${e(m.page.notRunYet)}`;
  const counter =
    open.length > 0
      ? `<a class="counter counter--open" href="#questions"><span class="counter__n">${open.length}</span>${e(m.page.counter(open.length))}</a>`
      : `<span class="counter"><span class="counter__n">0</span>${e(m.page.counter(0))}</span>`;
  return [
    head(m, m.page.title(open.length, data.repo), open.length > 0, true),
    '<header class="header">',
    '<div class="header__in">',
    wordmark(data.mark),
    `<span class="repo mono">${e(data.repo)}</span>`,
    '<ul class="header__state">',
    // The page is served only while `run` holds the lock: running, unless the queue is halted.
    `<li>${badge(data.halt ? 'halted' : data.watch ? 'idle' : 'running', m)}</li>`,
    `<li class="verify">${verify}</li>`,
    `<li>${counter}</li>`,
    '</ul>',
    '</div>',
    '</header>',
    '<main class="page">',
    ...(data.halt
      ? [
          `<div class="banner tone-blocked" role="status">${icon('halted')}<div class="banner__body"><p class="banner__title">${e(m.page.haltedSince)} ${clock(data.halt.at, m, data.now)}</p><p>${wrapping(data.halt.reason)}</p>${(data.halt.rerun ?? []).map((c) => `<pre class="pre" tabindex="0">${e(c)}</pre>`).join('')}<p>${e(data.halt.rerun?.length ? m.page.haltNextRerun : m.page.haltNext)}</p></div></div>`,
        ]
      : data.watch
        ? [
            `<div class="banner tone-neutral" role="status">${icon('idle')}<div class="banner__body"><p class="banner__title">${e(m.page.watchingSince)} ${clock(data.watch.since, m, data.now)}</p><p>${wrapping(data.watch.message)}</p><p>${e(m.page.nextLook)} ${clock(data.watch.next, m, data.now)}</p>${canLook(data) ? lookForm(data, m) : ''}</div></div>`,
          ]
        : activity
          ? [
              `<div class="banner tone-running" role="status">${icon('running')}<div class="banner__body"><p class="banner__title">${e(m.page.workingSince)} ${clock(activity.since, m, data.now)}</p><p>${wrapping(activityWords(activity))}</p></div></div>`,
            ]
          : []),
    '<div class="layout">',
    '<div class="stack">',
    '<section class="section" id="questions" aria-labelledby="questions-t">',
    `<div class="section__head"><h2 class="section__title" id="questions-t">${e(m.page.openQuestions)}</h2>${open.length > 0 ? `<span class="section__count">${e(m.page.openCount(open.length))}</span>` : ''}</div>`,
    ...(open.length === 0 ? [empty(m.page.noQuestions, m.page.noQuestionsText, 'complete', 'complete')] : []),
    ...open.map((q) => questionCard(q, data, m)),
    ...closed.map((q) => questionCard(q, data, m)),
    '</section>',
    '<section class="section" id="frs" aria-labelledby="frs-t">',
    `<div class="section__head"><h2 class="section__title" id="frs-t">${e(m.page.inProgress)}</h2>${data.frs.length > 0 ? `<span class="section__count">${e(m.page.frCount(data.frs.length))}</span>` : ''}</div>`,
    ...(data.frs.length === 0 ? [empty(m.page.nothingInProgress, m.page.nothingInProgressText, undefined, 'idle')] : []),
    ...data.frs.map((f) => frCard(f, data, m)),
    '</section>',
    ...elsewhereSection(data, m),
    '</div>',
    '<section class="section" id="notices" aria-labelledby="notices-t">',
    `<div class="section__head"><h2 class="section__title" id="notices-t">${e(m.page.notices)}</h2>${data.notices.length > 0 ? `<span class="section__count">${e(m.page.newestFirst)}</span>` : ''}</div>`,
    ...(data.notices.length === 0 ? [empty(m.page.noNotices, m.page.noNoticesText, undefined, 'info')] : noticeLists(data, m)),
    '</section>',
    '</div>',
    '</main>',
    `<footer class="footer"><span>egon ${e(data.version)}</span><span>${e(m.page.servedOn(data.host))}</span><span>${e(m.page.runStarted)} ${clock(data.startedAt, m, data.now)}</span></footer>`,
    '</body>',
    '</html>',
  ].join('\n');
}

/** Without the cookie: where the key is. Loads nothing but egon.css and the favicon. */
export function hintPage(m: Messages, host: string, mark: string): string {
  return [
    head(m, 'egon', false, false),
    '<main class="hint"><div class="hint__panel">',
    wordmark(mark),
    `<h1 class="hint__title">${e(m.page.hintTitle)}</h1>`,
    `<p>${e(m.page.hintWhy)}</p>`,
    `<ol class="steps"><li>${e(m.page.hintStep1)}</li><li>${e(m.page.hintStep2)}</li></ol>`,
    `<pre class="pre" tabindex="0">${e(`${m.localPage}: http://${host}/t/…`)}</pre>`,
    `<p class="muted">${e(m.page.hintNote)}</p>`,
    '</div></main>',
    '</body>',
    '</html>',
  ].join('\n');
}

export function notFoundPage(m: Messages, mark: string): string {
  return [
    head(m, 'egon', false, false),
    '<main class="hint"><div class="hint__panel">',
    wordmark(mark),
    '<p class="hint__code">404</p>',
    `<h1 class="hint__title">${e(m.page.notFoundTitle)}</h1>`,
    `<p>${e(m.page.notFoundText)}</p>`,
    `<div class="actions"><a class="btn btn--primary" href="/">${e(m.page.backToDashboard)}</a></div>`,
    '</div></main>',
    '</body>',
    '</html>',
  ].join('\n');
}
