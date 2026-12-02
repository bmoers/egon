// After the merge (ADR-006 §2.5): wait until every check of the merge commit on the base has
// finished (post_merge_minutes), fetch the base, run `post_merge` with EGON_MERGE_SHA.
// Red on the base, or a red post_merge, is stop condition 9: the queue halts until a person
// runs `egon resume`. A check without a result is Failed (ADR-005 §2.3).
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import { execProfileCommand, tail } from '../exec.ts';
import type { FrContext } from '../frctx.ts';
import { baseProtection, waitForChecks, type WaitOptions } from '../github/ci.ts';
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
  const { requiredChecks } = await baseProtection(gh, frc.profile.base);
  const waited = await waitForChecks(ctx, gh, mergeSha, {
    ...options,
    minutes: frc.profile.limits.postMergeMinutes,
    expected: requiredChecks,
    expectChecks: requiredChecks.length > 0,
  });
  const halt = (reason: string): PostMergeResult => {
    const now = ctx.now();
    const h: Halt = { fr: frc.id, reason, at: now.toISOString(), mergeSha };
    setHalt(frc.repo, h);
    updateFrState(frc.repo, frc.id, (s) => ({ ...s, stage: 'deploy', status: 'failed', failure: { at: h.at, message: reason } }), now);
    appendEvent(frc.repo, now, { event: 'halted', fr: frc.id, detail: reason });
    return { ok: false, halt: h };
  };
  if (waited.verdict === 'red') {
    const red = waited.checks.filter((c) => c.result === 'red').map((c) => `${c.name} (${c.url})`);
    return halt(`stop condition 9: red on ${frc.profile.base} after the merge: ${red.join(', ')}`);
  }
  if (waited.verdict === 'no_result' || waited.verdict === 'timeout') {
    const message = `checks of the merge commit ${mergeSha.slice(0, 7)} ended without a result (${waited.verdict}); a person restarts them`;
    const now = ctx.now();
    updateFrState(frc.repo, frc.id, (s) => ({ ...s, stage: 'deploy', status: 'failed', failure: { at: now.toISOString(), message } }), now);
    throw new Failure(message);
  }

  await fetchOrigin(ctx, frc.repo, await gh.gitEnv());
  const result = await execProfileCommand(ctx, frc, 'post_merge', { EGON_MERGE_SHA: mergeSha });
  if (!result.ok) {
    return halt(`stop condition 9: post_merge failed (${result.ended}); log: ${result.log}\n${tail(result.output, 50)}`);
  }
  appendEvent(frc.repo, ctx.now(), { event: 'post_merge_ok', fr: frc.id, detail: mergeSha });
  return { ok: true };
}
