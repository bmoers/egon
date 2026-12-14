// Red CI on an FR's commit (ADR-004 §2.7, ADR-008 §2.1): the red checks with their logs for a fix
// round, and, where egon cannot explain or fix it alone, what goes into the core's question to a
// person, the comment on the PR and a block's evidence (Boris, 2026-12-14). Text only, and the
// reading of the logs; run.ts decides.
import type { Ctx } from '../context.ts';
import { failedJobLog, type CheckInfo } from '../github/ci.ts';
import type { GitHub } from '../github/client.ts';
import type { Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import type { CiQuestion, QuotedRecord } from '../state.ts';
import { quote } from './files.ts';

export interface RedChecks {
  /** Name, link and log lines of each red check, for a brief, the PR and a block. */
  readonly quoted: readonly QuotedRecord[];
  readonly names: readonly string[];
  /** Some red job's log could not be read. */
  readonly unread: boolean;
  /** Check run IDs of the red GitHub Actions jobs, which a person can re-run. */
  readonly runIds: readonly number[];
}

/** Lines of a log a block's evidence and a question's comment end with. */
const EVIDENCE_LINES = 20;
/** The logs' part of a comment; GitHub refuses one over 65,536 characters. */
const LOG_CHARS = 40_000;

/**
 * The red checks of `sha` with their logs. A log that could not be read is an event of its own
 * and says why; `greenHere`: verify was green on exactly this commit, which the brief says.
 */
export async function redChecks(ctx: Ctx, repo: Repo, gh: GitHub, id: string, checks: readonly CheckInfo[], greenHere: boolean): Promise<RedChecks> {
  const quoted: QuotedRecord[] = [];
  const runIds: number[] = [];
  let unread = false;
  for (const check of checks) {
    const log = await failedJobLog(gh, check);
    if (log.kind === 'unreadable') {
      unread = true;
      appendEvent(repo, ctx.now(), { event: 'ci-log-unreadable', fr: id, detail: `${check.name}: ${log.reason}` });
    }
    const notes = [
      ...(greenHere ? ["egon's own verify was green on the code of this commit."] : []),
      ...(log.kind === 'none' ? ['Not a GitHub Actions job: the core reads no log of it; the link leads to it.'] : []),
    ];
    quoted.push({
      title: `CI check ${check.name}: ${check.detail}`,
      ...(check.url ? { link: check.url } : {}),
      text: log.kind === 'log' ? log.text : '',
      ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
      ...(log.kind === 'unreadable' ? { unread: log.reason } : {}),
    });
    if (log.kind !== 'none' && check.id !== undefined && /\/actions\/runs\/[0-9]+/.test(check.url)) runIds.push(check.id);
  }
  return { quoted, names: checks.map((c) => c.name), unread, runIds };
}

/** One quoted text for a block's evidence: its title, link and last lines, or why there are none. */
export function quotedEvidence(q: QuotedRecord): string {
  const lines = q.text.replace(/\n+$/, '').split('\n');
  const end = lines.length > EVIDENCE_LINES ? [`[… ${lines.length - EVIDENCE_LINES} earlier lines]`, ...lines.slice(-EVIDENCE_LINES)] : lines;
  return [q.title, ...(q.link ? [q.link] : []), ...(q.unread !== undefined ? [`The log could not be read: ${q.unread}`] : q.text === '' ? [] : end)].join('\n');
}

/** What a block after a question about a red check names: every check with its link and lines. */
export function ciEvidence(ci: CiQuestion): string {
  const session = ci.session?.stop
    ? [`The build session of fix round ${ci.round} changed nothing and reported stop condition ${ci.session.stop.condition}:\n${ci.session.stop.evidence}`]
    : ci.session?.summary
      ? [`The build session of fix round ${ci.round} changed nothing:\n${ci.session.summary}`]
      : [];
  return [`Red on ${ci.sha.slice(0, 7)} after ${ci.round} fix round(s):`, ...ci.checks.map(quotedEvidence), ...session].join('\n\n');
}

/**
 * The comment on the PR when the core asks about a red check: what the question leaves out, since
 * no log leaves the machine over a channel (ADR-008 §2.2). The lines are quoted.
 */
export function ciComment(ci: CiQuestion): string {
  const why =
    ci.why === 'unread'
      ? 'egon could not read the log of a red job, so a fix round would work blind.'
      : ci.why === 'rounds'
        ? `The fix rounds are used up (${ci.round}), and red CI is what is left.`
        : `The build session of fix round ${ci.round} changed nothing.`;
  const lines = [`## Red CI on ${ci.sha}: egon asks`, '', why, 'The question went to the channels; this PR stays open until a person answers it.', ''];
  if (ci.session?.stop) lines.push(`The build session reported stop condition ${ci.session.stop.condition}, quoted:`, '', quote(`${ci.session.stop.evidence}\n\n${ci.session.stop.needed}`), '');
  else if (ci.session?.summary) lines.push('What the build session said, quoted:', '', quote(ci.session.summary), '');
  // GitHub refuses a comment over 65,536 characters: each log gets its share, from its end.
  const share = Math.floor(LOG_CHARS / Math.max(1, ci.checks.length));
  for (const q of ci.checks) {
    lines.push(`### ${q.title}`, '');
    if (q.link) lines.push(`- Run: ${q.link}`, '');
    if (q.note) lines.push(q.note, '');
    if (q.unread !== undefined) lines.push('The log could not be read:', '', ...fenced(q.unread), '');
    else if (q.text !== '') lines.push('The log, at most 200 lines with the places that look like the failure first:', '', ...fenced(lastChars(q.text, share)), '');
  }
  return lines.join('\n');
}

/** The end of `text` within `max` characters, from a line's start. */
function lastChars(text: string, max: number): string {
  if (text.length <= max) return text;
  return `[… earlier lines cut]\n${text.slice(text.indexOf('\n', text.length - max) + 1)}`;
}

/**
 * A log as a code block: in a blockquote, `@name` and `#123` of a log would mention people and link
 * issues on GitHub (code review). The fence is longer than any run of backticks in the text.
 */
function fenced(text: string): string[] {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`${fence}text`, text.replace(/\n+$/, ''), fence];
}
