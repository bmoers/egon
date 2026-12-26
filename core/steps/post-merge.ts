// After the merge (ADR-006 §2.5): wait until every check of the merge commit on the base has
// finished (post_merge_minutes), fetch the base, run `post_merge` with EGON_MERGE_SHA.
// Red on the base, or a red post_merge, is stop condition 9: the queue halts until a person
// runs `egon resume`. A check without a result is Failed (ADR-005 §2.3). A halt from red checks
// names the commands that re-run the failed jobs, and resume looks at the checks again first.
import type { Ctx } from '../context.ts';
import { Failure, Refused, step } from '../errors.ts';
import { execProfileCommand, tail } from '../exec.ts';
import type { FrContext } from '../frctx.ts';
import { baseProtection, checksOf, requiredChecksOf, rerunCommands, verdictOf, waitForChecks, type WaitOptions } from '../github/ci.ts';
import type { GitHub } from '../github/client.ts';
import { fetchOrigin } from '../repo.ts';
import { appendEvent, setHalt, type Halt } from '../runstate.ts';
import { updateFrState } from '../state.ts';

export type PostMergeResult = { readonly ok: true } | { readonly ok: false; readonly halt: Halt };

export async function postMerge(
  ctx: Ctx,
  frc: FrContext,
  gh: GitHub,
  mergeSha: string,
  options: Pick<WaitOptions, 'sleep' | 'pollSeconds'> = {},
): Promise<PostMergeResult> {
  // The protection's required checks and the profile's (ADR-006 §2.1): on a base without
  // protection, the named checks of main are what finds a red base (stop 9).
  const requiredChecks = requiredChecksOf(await baseProtection(gh, frc.profile.base), frc.profile);
  const waited = await waitForChecks(ctx, gh, mergeSha, {
    ...options,
    minutes: frc.profile.limits.postMergeMinutes,
    expected: requiredChecks,
    expectChecks: requiredChecks.length > 0,
    doing: { fr: frc.id, what: `wait for the checks on ${frc.profile.base} at ${mergeSha.slice(0, 7)} after the merge` },
  });
  const halt = (reason: string, cause: Halt['cause'], rerun: readonly string[] = []): PostMergeResult => {
    const now = ctx.now();
    const h: Halt = { fr: frc.id, reason, at: now.toISOString(), mergeSha, cause, ...(rerun.length > 0 ? { rerun } : {}) };
    setHalt(frc.repo, h);
    updateFrState(frc.repo, frc.id, (s) => ({ ...s, stage: 'deploy', status: 'failed', failure: { at: h.at, message: reason } }), now);
    appendEvent(frc.repo, now, { event: 'halted', fr: frc.id, detail: reason });
    return { ok: false, halt: h };
  };
  if (waited.verdict === 'red') {
    const red = waited.checks.filter((c) => c.result === 'red').map((c) => `${c.name} (${c.url})`);
    return halt(`stop condition 9: red on ${frc.profile.base} after the merge: ${red.join(', ')}`, 'checks', rerunCommands(waited.checks, gh.repo));
  }
  if (waited.verdict === 'no_result' || waited.verdict === 'timeout') {
    const message = `checks of the merge commit ${mergeSha.slice(0, 7)} ended without a result (${waited.verdict}); a person needs to restart them`;
    const now = ctx.now();
    updateFrState(frc.repo, frc.id, (s) => ({ ...s, stage: 'deploy', status: 'failed', failure: { at: now.toISOString(), message } }), now);
    throw new Failure(message);
  }

  await fetchOrigin(ctx, frc.repo, await gh.gitEnv());
  const result = await execProfileCommand(ctx, frc, 'post_merge', { EGON_MERGE_SHA: mergeSha });
  if (!result.ok) {
    return halt(`stop condition 9: post_merge failed (${result.ended}); log: ${result.log}\n${tail(result.output, 50)}`, 'post_merge');
  }
  appendEvent(frc.repo, ctx.now(), { event: 'post_merge_ok', fr: frc.id, detail: mergeSha });
  return { ok: true };
}

/**
 * Why a halt from red checks still holds, with the person's steps, or undefined when the merge
 * commit is green now (ADR-005 §2.2): a person re-ran the failed jobs after fixing the cause. A
 * halt from the post_merge command has nothing on GitHub to look at; the person's word counts.
 */
export async function haltStillRed(gh: GitHub, halt: Halt, base: string): Promise<Refused | undefined> {
  if (halt.cause !== 'checks' || !halt.mergeSha) return undefined;
  const checks = await checksOf(gh, halt.mergeSha);
  const sha = halt.mergeSha.slice(0, 7);
  const verdict = verdictOf(checks, []);
  if (verdict === 'red' || verdict === 'no_result') {
    const failed = checks.filter((c) => c.result === 'red' || c.result === 'no_result').map((c) => `${c.name} (${c.url})`);
    const rerun = rerunCommands(checks, gh.repo);
    return new Refused(`${base} is still red at ${sha}: ${failed.join(', ')}`, {
      steps: [
        rerun.length > 0 ? step('Fix the cause, then re-run the failed jobs:', ...rerun) : step('Fix the cause, then run the failed checks again.'),
        step('Then lift the halt:', 'egon resume'),
        step('Or lift it while it is red:', 'egon resume --accept-red'),
      ],
    });
  }
  if (verdict === 'pending') {
    const running = checks.filter((c) => c.result === 'pending').map((c) => c.name);
    return new Refused(`the checks of ${sha} are still running: ${running.join(', ')}`, { steps: [step('Once they are green, lift the halt:', 'egon resume')] });
  }
  return undefined;
}
