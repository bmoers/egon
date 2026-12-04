// The review result (ADR-004 §2.4 no. 5): the session delivers it as structured output, the
// core writes it into a file of its own and takes everything from there: the PR comment, the
// PR description, the findings of the next fix round. Never from the PR.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acceptanceItems, ownerChecklist, type Fr } from './fr.ts';
import type { ReviewDone } from './schemas.ts';
import { frStateDir, stateModes, updateFrState, writeAtomic, type FrState } from './state.ts';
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
  return (JSON.parse(readFileSync(file, 'utf8')) as { review: ReviewDone }).review;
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
    lines.push('### Test requirements', '', ...review.tests.map((t) => `- ${t.id}: ${t.where}`), '');
  }
  return lines.join('\n');
}

/** The PR description: why this FR, each acceptance requirement with its evidence, Q&A. */
export function prBody(fr: Fr, state: FrState, review: ReviewDone): string {
  const evidence = new Map(review.evidence.map((e) => [e.requirement, e.evidence]));
  const lines = [
    `Feature request ${fr.meta.id}: ${fr.meta.title} (\`${fr.path}\`).`,
    '',
    '## Why this FR',
    '',
    state.pick?.reason ?? 'It was the only FR that could be taken.',
    '',
    '## Acceptance requirements and evidence',
    '',
    ...acceptanceItems(fr).map((a) => `${a.n}. ${a.text}\n   Evidence: ${(evidence.get(a.n) ?? 'none given').replace(/\n+/g, ' ')}`),
    '',
  ];
  const answered = state.questions.filter((q) => q.answer);
  if (answered.length > 0) {
    lines.push('## Questions and answers', '');
    for (const q of answered) lines.push(quote(q.text), '', `Answer (${q.answer?.channel}):`, '', quote(q.answer?.text ?? ''), '');
  }
  // Seen before the merge, not only after it: some steps must come first (ADR-003 §2.3 no. 9).
  const checklist = ownerChecklist(fr);
  if (checklist) {
    lines.push('## Owner checklist', '', 'For a person, from the FR: what it names for before the merge comes before approving or merging.', '', checklist, '');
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
