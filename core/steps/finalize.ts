// finalize (ADR-004 §2.4 no. 4): the FR moves from ready/ to done/ under the same name, with
// `## Implementation notes` appended, in one commit. The notes begin with a fenced `metrics`
// block (ADR-003 §2.3 no. 11) and record questions and answers (ADR-008).
// Again after a fix round: the notes are rewritten from the base file, never edited.
import type { Ctx } from '../context.ts';
import { Failure, Refused, runIt } from '../errors.ts';
import type { FrContext } from '../frctx.ts';
import { SECTION } from '../fr.ts';
import { changedPaths, existsAt, head, mergeBase, uncommitted } from '../checks/range.ts';
import { donePath, scopeViolations } from '../checks/scope.ts';
import { appendEvent } from '../runstate.ts';
import { activeSeconds, readFrState, updateFrState, type FrState, type QuestionRecord } from '../state.ts';
import { appendSection, moveFile, quote, stageExact } from './files.ts';
import { specsAfter, writeSpecs } from './specs.ts';

export interface Metrics {
  /** Since the start, without pauses (Failed, a question, an approval; state.ts). */
  readonly durationMinutes: number;
  readonly fixRounds: number;
  /** Absent until a session has reported tokens. */
  readonly tokens?: number;
  /** List price of all sessions of the FR, pick included; a guide (ADR-003 §2.3 no. 11). */
  readonly costUsd?: number;
  /** The sessions' own time (sum of duration_ms), without waiting for answers. */
  readonly sessionSeconds?: number;
  /** Time from sending a question to its answer, summed; a measure of its own. */
  readonly answerWaitMinutes?: number;
  readonly stopped: number;
}

export function metricsOf(state: FrState, now: Date): Metrics {
  const minutes = Math.round(activeSeconds(state, now) / 60);
  const counted = state.sessions.filter((s) => s.tokens !== undefined);
  const priced = state.sessions.filter((s) => s.costUsd !== undefined);
  const timed = state.sessions.filter((s) => s.durationMs !== undefined);
  const answered = state.questions.filter((q) => q.answer !== undefined);
  return {
    durationMinutes: Math.max(0, minutes),
    fixRounds: state.fixRound,
    ...(counted.length === 0 ? {} : { tokens: counted.reduce((sum, s) => sum + (s.tokens ?? 0), 0) }),
    ...(priced.length === 0 ? {} : { costUsd: Math.round(priced.reduce((sum, s) => sum + (s.costUsd ?? 0), 0) * 100) / 100 }),
    ...(timed.length === 0 ? {} : { sessionSeconds: Math.round(timed.reduce((sum, s) => sum + (s.durationMs ?? 0), 0) / 1000) }),
    ...(answered.length === 0 ? {} : { answerWaitMinutes: Math.round(answered.reduce((sum, q) => sum + Math.max(0, Date.parse(q.answer?.at ?? '') - Date.parse(q.sentAt ?? q.askedAt)), 0) / 60_000) }),
    // A stop moves the FR to blocked/ and a returned FR starts at zero (ADR-005 §2.2), so an
    // FR that reaches finalize has hit none.
    stopped: 0,
  };
}

export function implementationNotes(metrics: Metrics, questions: readonly QuestionRecord[], conversation = false): string {
  const lines = [
    `## ${SECTION.implementationNotes}`,
    '',
    '```metrics',
    // Built in a person's conversation: tokens and cost are the core's sessions' alone (ADR-012 §2.4).
    ...(conversation ? ['build: conversation'] : []),
    `duration_minutes: ${metrics.durationMinutes}`,
    `fix_rounds: ${metrics.fixRounds}`,
    ...(metrics.tokens === undefined ? [] : [`tokens: ${metrics.tokens}`]),
    ...(metrics.costUsd === undefined ? [] : [`cost_usd: ${metrics.costUsd.toFixed(2)}`]),
    ...(metrics.sessionSeconds === undefined ? [] : [`session_seconds: ${metrics.sessionSeconds}`]),
    ...(metrics.answerWaitMinutes === undefined ? [] : [`answer_wait_minutes: ${metrics.answerWaitMinutes}`]),
    `stopped: ${metrics.stopped}`,
    '```',
  ];
  for (const q of questions) {
    lines.push('', `Question (${q.stage}, ${q.askedAt}):`, '', quote(q.text));
    if (q.answer) {
      lines.push('', `Answer (${q.answer.channel}${q.answer.by ? `, ${q.answer.by}` : ''}, ${q.answer.at}):`, '', quote(q.answer.text));
    } else {
      lines.push('', 'Answer: none');
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The base file, one blank line, the notes. */
export function withNotes(base: Buffer, notes: string): Buffer {
  return appendSection(base, notes);
}

export interface FinalizeResult {
  readonly sha: string;
  /** False when the notes were already exactly so; then nothing was committed. */
  readonly committed: boolean;
}

export async function finalize(ctx: Ctx, frc: FrContext): Promise<FinalizeResult> {
  const state = readFrState(frc.repo, frc.id);
  if (!state) throw new Refused(`FR ${frc.id} has no run state; finalize belongs to a run`);
  const { worktree } = frc;
  const sha = await head(ctx, worktree);
  if (state.verified?.sha !== sha) {
    throw new Refused(`HEAD ${sha.slice(0, 7)} is not the verified commit (${state.verified?.sha.slice(0, 7) ?? 'none'})`, runIt('Verify it first:', `egon verify ${frc.id}`));
  }
  if ((await uncommitted(ctx, worktree)).length > 0) throw new Refused('the worktree has uncommitted changes');

  // The specs after the FR, from the base: a requirement that does not fit stops here, before
  // anything changes (ADR-011 §2.5).
  const base = await mergeBase(ctx, worktree, frc.baseRef);
  const specs = await specsAfter(ctx, worktree, base, frc.profile, frc.fr);

  // In ready/, or for an FR built in conversation in draft/ or ready/ (ADR-012 §2.2).
  const ready = frc.fr.path;
  const done = donePath(frc.fr, frc.profile);
  const inHead = async (path: string) => ctx.git.ok(['cat-file', '-e', `HEAD:${path}`], { cwd: worktree });
  const moved = await inHead(ready);
  let first = moved;
  if (moved) {
    await moveFile(ctx, worktree, ready, done);
  } else if (!(await inHead(done))) {
    // A draft written in the person's checkout alone is on no branch: it comes to done/ new.
    if (!state.conversation) throw new Failure(`FR ${frc.id} is neither in ready/ nor in done/ at ${sha.slice(0, 7)}`);
    first = true;
  }

  const now = ctx.now();
  const content = withNotes(frc.fr.bytes, implementationNotes(metricsOf(state, now), state.questions, state.conversation !== undefined));
  await stageExact(ctx, worktree, done, content);
  // The specs follow the FR in the same commit.
  await writeSpecs(ctx, worktree, specs);

  const staged = !(await ctx.git.ok(['diff', '--cached', '--quiet'], { cwd: worktree }));
  let result: FinalizeResult = { sha, committed: false };
  if (staged) {
    const message = first ? `chore(fr): finalize ${frc.id}` : `chore(fr): update notes of ${frc.id}`;
    await ctx.git.out(['commit', '--quiet', '--no-verify', '-m', message], { cwd: worktree });
    result = { sha: await head(ctx, worktree), committed: true };
  }

  // The commit the core just made must pass its own scope check; anything else is a bug.
  const changes = await changedPaths(ctx, worktree, base, 'HEAD');
  const doneBytes = await ctx.git.bytes(['show', `HEAD:${done}`], { cwd: worktree });
  const violations = scopeViolations(changes, frc.fr, frc.profile, doneBytes, await existsAt(ctx, worktree, base, ready)).filter(
    (v) => v.path === done || v.path === ready,
  );
  if (violations.length > 0) {
    throw new Failure(`finalize produced an FR file the scope check refuses: ${violations.map((v) => v.reason).join('; ')}`);
  }

  updateFrState(frc.repo, frc.id, (s) => ({
    ...s,
    stage: 'review',
    finalized: { sha: result.sha, at: now.toISOString() },
  }));
  appendEvent(frc.repo, now, { event: 'finalized', fr: frc.id, detail: result.sha });
  return result;
}
