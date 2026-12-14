// The final status of a session (ADR-008 §2.1): done, question or stop, with what each kind
// of session reports when it is done. Claude Code validates against the JSON Schema
// (`--json-schema`); the core checks again what a schema cannot say, and anything that does
// not hold is Failed, never a guess.
import { IMAGE_FILE } from './design.ts';
import { FR_ID } from './fr.ts';
import type { SessionKind } from './state.ts';
import { stopTitle } from './stops.ts';

export interface QuestionReport {
  readonly text: string;
  readonly context: string;
  readonly options: readonly string[];
}

export interface StopReport {
  /** `1` to `11`, or `fr-<n>` for the FR's own condition n. */
  readonly condition: string;
  readonly evidence: string;
  /** What a person has to do or decide to continue. */
  readonly needed: string;
}

export interface PickDone {
  readonly id: string;
  /** Why this FR, for the PR description. */
  readonly reason: string;
}

export interface BuildDone {
  /** What was built, in a few lines; for the log and the next session's brief. */
  readonly summary: string;
}

/**
 * fix: can be fixed within the FR, so a fix round; polish: form only (whitespace, alignment, a
 * typo), never a fix round on its own, but fixed along when one comes (Boris, 2026-12-03);
 * note: a hint in the PR. What cannot be fixed within the FR is a stop with its number, never
 * a level (Boris, 01.12.2026).
 */
export const FINDING_LEVELS = ['fix', 'polish', 'note'] as const;

/** A requirement of the FR: `R1` (ADR-011 §2.2), or `1` in the earlier form. */
export const REQUIREMENT_ID = /^R?[1-9][0-9]*$/;
/** A test the FR asks for: its scenario `R1.1`, or `T1` in the earlier form. */
export const TEST_ID = /^(?:R[1-9][0-9]*\.[1-9][0-9]*|T[1-9][0-9]*)$/;
export type FindingLevel = (typeof FINDING_LEVELS)[number];

export interface Finding {
  readonly level: FindingLevel;
  /** code-review, security-review, acceptance, tests, weakening, dependencies, … */
  readonly source: string;
  readonly where: string;
  readonly text: string;
}

export interface ReviewDone {
  /** No finding that needs a fix round, and every weakening hit justified. */
  readonly clean: boolean;
  /** The PR title, Conventional Commits; the core checks its form. */
  readonly title: string;
  /** Each requirement (R1..Rn; 1..N in the earlier form) and its evidence. */
  readonly evidence: readonly { readonly requirement: string; readonly evidence: string }[];
  /** Each scenario (R1.1..; T1..Tn in the earlier form) and where its test is. */
  readonly tests: readonly { readonly id: string; readonly where: string }[];
  readonly findings: readonly Finding[];
  /** Findings the FR asks for, so not findings (ADR-004 §2.6): what, where in the FR, why. */
  readonly triaged: readonly { readonly finding: string; readonly frReference: string; readonly reason: string }[];
  /** Every hit of `egon weakening`, judged. */
  readonly weakening: readonly { readonly hit: string; readonly justified: boolean; readonly reason: string }[];
  /** With a design: every pair of the brief, by the image's name, judged (ADR-007 §2.5). */
  readonly screens?: readonly ScreenVerdict[];
}

export const SCREEN_VERDICTS = ['matches', 'deviates'] as const;

export interface ScreenVerdict {
  readonly image: string;
  readonly verdict: (typeof SCREEN_VERDICTS)[number];
}

export type SessionStatus<D> =
  | { readonly status: 'done'; readonly done: D }
  | { readonly status: 'question'; readonly question: QuestionReport }
  | { readonly status: 'stop'; readonly stop: StopReport };

export type DoneOf<K extends SessionKind> = K extends 'pick' ? PickDone : K extends 'build' ? BuildDone : ReviewDone;

// --- JSON Schemas for --json-schema -------------------------------------------------------

const text = { type: 'string', minLength: 1 };

const QUESTION = {
  type: 'object',
  properties: { text, context: { type: 'string' }, options: { type: 'array', items: text } },
  required: ['text', 'context', 'options'],
  additionalProperties: false,
};

const STOP = {
  type: 'object',
  properties: { condition: { type: 'string', pattern: '^([1-9]|1[01]|fr-[1-9][0-9]*)$' }, evidence: text, needed: text },
  required: ['condition', 'evidence', 'needed'],
  additionalProperties: false,
};

const DONE_PROPERTIES: Record<SessionKind, Record<string, object>> = {
  pick: { id: { type: 'string', pattern: '^[0-9]{4}$' }, reason: text },
  build: { summary: text },
  review: {
    clean: { type: 'boolean' },
    title: text,
    evidence: {
      type: 'array',
      items: {
        type: 'object',
        properties: { requirement: { type: 'string', pattern: REQUIREMENT_ID.source }, evidence: text },
        required: ['requirement', 'evidence'],
        additionalProperties: false,
      },
    },
    tests: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string', pattern: TEST_ID.source }, where: text },
        required: ['id', 'where'],
        additionalProperties: false,
      },
    },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: { level: { enum: [...FINDING_LEVELS] }, source: text, where: text, text },
        required: ['level', 'source', 'where', 'text'],
        additionalProperties: false,
      },
    },
    triaged: {
      type: 'array',
      items: {
        type: 'object',
        properties: { finding: text, fr_reference: text, reason: text },
        required: ['finding', 'fr_reference', 'reason'],
        additionalProperties: false,
      },
    },
    weakening: {
      type: 'array',
      items: {
        type: 'object',
        properties: { hit: text, justified: { type: 'boolean' }, reason: text },
        required: ['hit', 'justified', 'reason'],
        additionalProperties: false,
      },
    },
    screens: {
      type: 'array',
      items: {
        type: 'object',
        properties: { image: { type: 'string', pattern: IMAGE_FILE.source }, verdict: { enum: [...SCREEN_VERDICTS] } },
        required: ['image', 'verdict'],
        additionalProperties: false,
      },
    },
  },
};

/** The JSON Schema of the final status of a kind of session. */
export function statusSchema(kind: SessionKind): object {
  return {
    type: 'object',
    properties: {
      status: { enum: ['done', 'question', 'stop'] },
      question: QUESTION,
      stop: STOP,
      ...DONE_PROPERTIES[kind],
    },
    required: ['status'],
    additionalProperties: false,
  };
}

// --- the core's own check ------------------------------------------------------------------

/** What the core knows about the FR to check a review against. */
export interface ReviewExpectation {
  /** The requirements, R1..Rn (1..N in the earlier form). */
  readonly requirements: readonly string[];
  /** The scenarios, R1.1.. (T1..Tn in the earlier form). */
  readonly tests: readonly string[];
  /** The images of the pairs in the brief (ADR-007 §2.5): each needs a verdict, clean or not. */
  readonly screens?: readonly string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/**
 * The status as the core reads it, or the problems that make it Failed. Stops 7, 9 and 11 are
 * the core's to find (fix rounds, after the merge, answer time), never a session's.
 */
export function readStatus<K extends SessionKind>(
  kind: K,
  value: unknown,
  expect?: ReviewExpectation,
): { ok: true; status: SessionStatus<DoneOf<K>> } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  if (!isObj(value)) return { ok: false, problems: ['the session ended without a status'] };
  const status = value['status'];
  if (status !== 'done' && status !== 'question' && status !== 'stop') {
    return { ok: false, problems: [`status must be done, question or stop, not ${JSON.stringify(status)}`] };
  }
  if ((value['question'] !== undefined) !== (status === 'question')) problems.push('question goes with status question, and only there');
  if ((value['stop'] !== undefined) !== (status === 'stop')) problems.push('stop goes with status stop, and only there');

  if (status === 'question') {
    const q = value['question'];
    if (!isObj(q) || !nonEmpty(q['text']) || typeof q['context'] !== 'string' || !Array.isArray(q['options']) || !q['options'].every(nonEmpty)) {
      problems.push('question needs text, context and options');
    }
    if (problems.length > 0) return { ok: false, problems };
    const qq = q as Obj;
    return { ok: true, status: { status, question: { text: qq['text'] as string, context: qq['context'] as string, options: qq['options'] as string[] } } };
  }

  if (status === 'stop') {
    const s = value['stop'];
    if (!isObj(s) || !nonEmpty(s['condition']) || !nonEmpty(s['evidence']) || !nonEmpty(s['needed'])) {
      problems.push('stop needs condition, evidence and needed');
    } else {
      const condition = s['condition'];
      try {
        stopTitle(condition);
        if (['7', '9', '11', '12'].includes(condition)) problems.push(`stop condition ${condition} is found by the core, not reported by a session`);
      } catch (error) {
        problems.push((error as Error).message);
      }
    }
    if (problems.length > 0) return { ok: false, problems };
    const ss = s as Obj;
    return { ok: true, status: { status, stop: { condition: ss['condition'] as string, evidence: ss['evidence'] as string, needed: ss['needed'] as string } } };
  }

  const done = readDone(kind, value, expect, problems);
  if (problems.length > 0 || done === undefined) return { ok: false, problems: problems.length > 0 ? problems : ['done without a result'] };
  return { ok: true, status: { status: 'done', done: done as DoneOf<K> } };
}

function readDone(kind: SessionKind, v: Obj, expect: ReviewExpectation | undefined, problems: string[]): PickDone | BuildDone | ReviewDone | undefined {
  if (kind === 'pick') {
    if (typeof v['id'] !== 'string' || !FR_ID.test(v['id'])) problems.push('pick: id must be an FR ID such as "0001"');
    if (!nonEmpty(v['reason'])) problems.push('pick: reason is missing');
    return problems.length > 0 ? undefined : { id: v['id'] as string, reason: v['reason'] as string };
  }
  if (kind === 'build') {
    if (!nonEmpty(v['summary'])) problems.push('build: summary is missing');
    return problems.length > 0 ? undefined : { summary: v['summary'] as string };
  }

  const list = (key: string): Obj[] => {
    const raw = v[key];
    if (!Array.isArray(raw) || !raw.every(isObj)) {
      problems.push(`review: ${key} must be a list`);
      return [];
    }
    return raw as Obj[];
  };
  if (typeof v['clean'] !== 'boolean') problems.push('review: clean must be true or false');
  if (!nonEmpty(v['title'])) problems.push('review: title is missing');
  const evidence = list('evidence').map((e) => ({ requirement: e['requirement'] as string, evidence: e['evidence'] as string }));
  const tests = list('tests').map((t) => ({ id: t['id'] as string, where: t['where'] as string }));
  const findings = list('findings').map((f) => ({ level: f['level'] as FindingLevel, source: f['source'] as string, where: f['where'] as string, text: f['text'] as string }));
  const triaged = list('triaged').map((t) => ({ finding: t['finding'] as string, frReference: t['fr_reference'] as string, reason: t['reason'] as string }));
  const weakening = list('weakening').map((w) => ({ hit: w['hit'] as string, justified: w['justified'] as boolean, reason: w['reason'] as string }));
  // Only an FR with design has pairs; without a list, a review judged none.
  const screens = v['screens'] === undefined ? [] : list('screens').map((x) => ({ image: x['image'] as string, verdict: x['verdict'] as ScreenVerdict['verdict'] }));

  if (evidence.some((e) => typeof e.requirement !== 'string' || !REQUIREMENT_ID.test(e.requirement) || !nonEmpty(e.evidence))) problems.push('review: every evidence names a requirement (R1, or 1 in the earlier form) and its evidence');
  if (tests.some((t) => typeof t.id !== 'string' || !TEST_ID.test(t.id) || !nonEmpty(t.where))) problems.push('review: every test names its scenario (R1.1, or T1 in the earlier form) and where it is');
  // The schema allows no other level; one that comes anyway is a broken status: Failed.
  if (findings.some((f) => !(FINDING_LEVELS as readonly string[]).includes(f.level) || !nonEmpty(f.text) || !nonEmpty(f.where) || !nonEmpty(f.source))) {
    problems.push(`review: every finding has a level (${FINDING_LEVELS.join(', ')}), source, where and text`);
  }
  if (triaged.some((t) => !nonEmpty(t.finding) || !nonEmpty(t.frReference) || !nonEmpty(t.reason))) problems.push('review: every triaged finding names the FR text and why');
  if (weakening.some((w) => typeof w.justified !== 'boolean' || !nonEmpty(w.hit) || !nonEmpty(w.reason))) problems.push('review: every weakening hit is judged with a reason');
  if (screens.some((x) => typeof x.image !== 'string' || !IMAGE_FILE.test(x.image) || !(SCREEN_VERDICTS as readonly string[]).includes(x.verdict))) {
    problems.push(`review: every screen names an image and its verdict (${SCREEN_VERDICTS.join(', ')})`);
  }
  // A pair passed over would go unseen: a review of an FR with design judges every one (ADR-007 §2.5).
  const unjudged = (expect?.screens ?? []).filter((image) => !screens.some((x) => x.image === image));
  if (unjudged.length > 0) problems.push(`review: no verdict for the screen image(s) ${unjudged.join(', ')}`);
  const twice = [...new Set(screens.map((x) => x.image).filter((image, i, all) => all.indexOf(image) !== i))];
  if (twice.length > 0) problems.push(`review: more than one verdict for the screen image(s) ${twice.join(', ')}`);
  // A deviation the review saw goes somewhere: into a finding that names the image, with its
  // level, or into the triage when the FR allows it; never into a clean review on its own.
  const unexplained = screens
    .filter((x) => x.verdict === 'deviates')
    .map((x) => x.image)
    .filter((image) => !findings.some((f) => typeof f.where === 'string' && f.where.includes(image)) && !triaged.some((t) => typeof t.finding === 'string' && t.finding.includes(image)));
  if (unexplained.length > 0) problems.push(`review: ${unexplained.join(', ')} deviates, yet no finding names it in where, and no triaged finding`);

  const clean = v['clean'] === true;
  const open = findings.filter((f) => f.level === 'fix').length + weakening.filter((w) => w.justified === false).length;
  if (clean && open > 0) problems.push('review: clean, yet a finding needs a fix, or a weakening hit is not justified');
  if (!clean && open === 0) problems.push('review: not clean, yet no finding needs a fix');
  if (clean && expect) {
    const missing = [
      ...expect.requirements.filter((id) => !evidence.some((e) => e.requirement === id)).map((id) => `requirement ${id}`),
      ...expect.tests.filter((id) => !tests.some((t) => t.id === id)),
    ];
    if (missing.length > 0) problems.push(`review: clean, yet without evidence for ${missing.join(', ')}`);
  }
  if (problems.length > 0) return undefined;
  return { clean, title: v['title'] as string, evidence, tests, findings, triaged, weakening, ...(screens.length > 0 ? { screens } : {}) };
}
