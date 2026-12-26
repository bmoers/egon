// The review result (ADR-004 §2.4 no. 5): the session delivers it as structured output, the
// core writes it into a file of its own and takes everything from there: the PR comment, the
// PR description, the findings of the next fix round. Never from the PR.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evidenceItems, ownerChecklist, requirementsOf, SECTION, type Fr } from './fr.ts';
import type { ReviewDone } from './schemas.ts';
import { frStateDir, stateModes, updateFrState, writeAtomic, type FindingsQuestion, type FrState, type NextRound } from './state.ts';
import type { Repo } from './repo.ts';
import { quote } from './steps/files.ts';

export function saveReview(repo: Repo, id: string, sha: string, review: ReviewDone, at: string): string {
  const file = join(frStateDir(repo, id), `review-${sha.slice(0, 12)}.json`);
  writeAtomic(file, `${JSON.stringify({ sha, at, review }, null, 2)}\n`, stateModes(repo).file);
  // A follow-up review comes only after a fix round since this review (ADR-004 §2.7).
  updateFrState(repo, id, ({ lastRound: _round, ...s }) => ({ ...s, reviewed: { sha, at, file, clean: review.clean, title: review.title } }));
  return file;
}

export function readReview(file: string): ReviewDone {
  const review = (JSON.parse(readFileSync(file, 'utf8')) as { review: ReviewDone }).review;
  // Before ADR-011 a requirement was a number; a review saved then reads as its id.
  return { ...review, evidence: review.evidence.map((e) => ({ ...e, requirement: String(e.requirement) })) };
}

/** The review result as a PR comment. */
export function reviewComment(review: ReviewDone, sha: string): string {
  const lines = [`## Review of ${sha.slice(0, 7)}`, '', review.clean ? 'No finding needs a fix.' : 'Findings that need a fix round.', ''];
  if (review.findings.length > 0) {
    lines.push('### Findings', '');
    for (const f of review.findings) lines.push(`- **${f.level}** (${f.source}, ${f.where}): ${f.text.replace(/\n+/g, ' ')}`);
    lines.push('');
  }
  if (review.triaged.length > 0) {
    lines.push('### Asked for by the FR', '');
    for (const t of review.triaged) lines.push(`- ${t.finding}: ${t.frReference}. ${t.reason}`);
    lines.push('');
  }
  if (review.weakening.length > 0) {
    lines.push('### Weakening', '');
    for (const w of review.weakening) lines.push(`- ${w.justified ? 'justified' : '**not justified**'}: ${w.hit.replace(/\n+/g, ' ')}. ${w.reason}`);
    lines.push('');
  }
  if (review.tests.length > 0) {
    lines.push('### Tests', '', ...review.tests.map((t) => `- ${t.id}: ${t.where}`), '');
  }
  if (review.screens && review.screens.length > 0) {
    lines.push('### Screens', '', ...review.screens.map((x) => `- ${x.image}: ${x.verdict}`), '');
  }
  return lines.join('\n');
}

/** What a review that is not clean sends back: its `fix` findings and the weakened tests it does not justify, then the `polish` ones. */
export function roundFindings(review: ReviewDone): NextRound['findings'] {
  const weak = review.weakening.filter((w) => !w.justified).map((w) => ({ level: 'fix' as const, source: 'weakening', where: w.hit, text: w.reason }));
  // polish never sends the FR back on its own, but rides along when a round comes anyway (ADR-004 §2.6).
  return [...review.findings.filter((f) => f.level === 'fix'), ...weak, ...review.findings.filter((f) => f.level === 'polish')];
}

/** Those that need a fix: what egon counts, and what a block names. */
export function openFindings(findings: NextRound['findings']): NextRound['findings'] {
  return findings.filter((f) => f.level !== 'polish');
}

/** The open findings for a block's evidence, one per line, each with its source and place. */
export function findingLines(findings: NextRound['findings']): string[] {
  return openFindings(findings).map((f) => `${f.source}, ${f.where}: ${f.text}`);
}

/** What a block after the core's question about findings names. */
export function findingsEvidence(q: FindingsQuestion): string {
  return [`After ${q.round} fix round(s):`, ...findingLines(q.findings)].join('\n');
}

/**
 * The comment on the PR when the core asks about findings of the review. They are in the comment
 * with the review, written before this one.
 */
export function findingsComment(q: FindingsQuestion): string {
  return [
    `## Findings of the review of ${q.sha}: egon asks`,
    '',
    `The fix rounds are used up (${q.round}), and the review above leaves ${openFindings(q.findings).length} finding(s) that need a fix.`,
    'The question went to the channels; this PR stays open until a person answers it. egon does not merge it while its review has open findings; a person who accepts them merges it themselves.',
  ].join('\n');
}

const oneLine = (text: string) => text.replace(/\n+/g, ' ');

/**
 * Each requirement with its evidence (ADR-011 §2.2): R1..Rn with where the test of each scenario
 * is, or in the earlier form the acceptance requirements 1..N.
 */
function evidenceLines(fr: Fr, review: ReviewDone): string[] {
  const evidence = new Map(review.evidence.map((e) => [String(e.requirement), e.evidence]));
  const given = (id: string) => oneLine(evidence.get(id) ?? 'none given');
  if (!fr.sections.some((s) => s.title === SECTION.requirements)) {
    return ['## Acceptance requirements and evidence', '', ...evidenceItems(fr).map((a) => `${a.id}. ${a.text}\n   Evidence: ${given(a.id)}`), ''];
  }
  const where = new Map(review.tests.map((t) => [t.id, t.where]));
  return [
    '## Requirements and evidence',
    '',
    ...requirementsOf(fr).map((r) =>
      [`- **${r.id}: ${r.name}**`, `  Evidence: ${given(r.id)}`, ...r.scenarios.map((s) => `  - ${s.id} ${s.name}: ${oneLine(where.get(s.id) ?? 'no test named')}`)].join('\n'),
    ),
    '',
  ];
}

/** How the build sessions built it, round by round, in their own words (ADR-011 §2.4); binds no one. */
function builtLines(state: FrState): string[] {
  const built = state.built ?? [];
  if (built.length === 0) return [];
  // Quoted like the answers: a session's text never opens a fence or a section of the description.
  return ['## How it was built', '', ...built.flatMap((b) => [b.round === 0 ? '**Build**' : `**Fix round ${b.round}**`, '', quote(b.summary), ''])];
}

/**
 * The PR description: why this FR, each requirement with its evidence, how it was built, Q&A.
 * `unprotected`: the base has no protection with a required check and the profile lets the core
 * merge by its own gate alone (ADR-006 §2.1), which the description says; `rules` when the base
 * has rules or protection without such a check.
 */
export function prBody(fr: Fr, state: FrState, review: ReviewDone, unprotected?: { readonly base: string; readonly rules: boolean; readonly checks: readonly string[] }): string {
  const lines = [
    `Feature request ${fr.meta.id}: ${fr.meta.title} (\`${fr.path}\`).`,
    '',
    '## Why this FR',
    '',
    state.pick ? quote(state.pick.reason) : state.conversation ? `A person chose it and built it in their own conversation.` : 'It was the only FR that could be taken.',
    '',
    ...(state.conversation
      ? [
          '## Built in conversation',
          '',
          `${state.conversation.by} built this FR in their own Claude Code conversation with \`/egon:implement\` (ADR-012): egon checked, finalized and reviewed it as any other, with an independent review session.`,
          '',
        ]
      : []),
    ...evidenceLines(fr, review),
    ...builtLines(state),
  ];
  const answered = state.questions.filter((q) => q.answer);
  if (answered.length > 0) {
    lines.push('## Questions and answers', '');
    for (const q of answered) lines.push(quote(q.text), '', `Answer (${q.answer?.channel}${q.answer?.by ? `, ${q.answer.by}` : ''}):`, '', quote(q.answer?.text ?? ''), '');
  }
  // Seen before the merge, not only after it: some steps must come first (ADR-003 §2.3 no. 9).
  const checklist = ownerChecklist(fr);
  if (checklist) {
    lines.push('## Owner checklist', '', 'For a person, from the FR: what it names for before the merge comes before approving or merging.', '', checklist, '');
  }
  if (unprotected) {
    lines.push(
      '## Merge',
      '',
      `\`${unprotected.base}\` has no protection${unprotected.rules ? ' with a required check' : ''}: egon's own gate alone decides the merge, with the checks ${unprotected.checks.map((c) => `\`${c}\``).join(', ')} (ADR-006 §2.1).`,
      '',
    );
  }
  lines.push(`Fix rounds: ${state.fixRound}.`, '');
  lines.push(...sessionTable(state));
  return lines.join('\n');
}

/** Tokens and cost per session, by kind; the full record is in the run state. */
export function sessionTable(state: FrState): string[] {
  const counted = state.sessions.filter((s) => s.usage !== undefined || s.costUsd !== undefined);
  if (counted.length === 0) return [];
  const rows = [
    ['Session', 'Round', 'Seconds', 'Input', 'Cache read', 'Cache write', 'Output', 'USD'],
    ...counted.map((s) => [
      s.kind,
      String(s.round),
      s.durationMs === undefined ? '' : String(Math.round(s.durationMs / 1000)),
      String(s.usage?.input ?? 0),
      String(s.usage?.cacheRead ?? 0),
      String(s.usage?.cacheWrite ?? 0),
      String(s.usage?.output ?? 0),
      (s.costUsd ?? 0).toFixed(2),
    ]),
  ];
  const widths = rows[0]?.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length))) ?? [];
  const line = (r: string[]) => `| ${r.map((c, i) => c.padEnd(widths[i] ?? 0)).join(' | ')} |`;
  return ['## Sessions', '', line(rows[0] ?? []), line(widths.map((w) => '-'.repeat(w))), ...rows.slice(1).map(line), ''];
}
