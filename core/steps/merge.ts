// merge (ADR-006 §2.1): only after the gate, squash, bound to the checked head with
// --match-head-commit, subject and body set by the core. Never --admin, never a bypass, never
// an approve. merge: auto needs a protected base with at least one required check; otherwise,
// and with merge: manual, the PR waits for a person (Waiting for Approval).
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import { baseProtection } from '../github/ci.ts';
import type { GitHub } from '../github/client.ts';
import type { Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { mergeGate, type GateInput, type GateResult } from './gate.ts';

export type MergeOutcome =
  | { readonly merged: true; readonly sha: string; readonly gate: GateResult }
  | { readonly merged: false; readonly waitingApproval: true; readonly reason: string; readonly gate?: GateResult }
  | { readonly merged: false; readonly waitingApproval: false; readonly gate: GateResult };

/** Why the core may not merge by itself, or undefined when it may. */
export async function selfMergeRefusal(gh: GitHub, input: Pick<GateInput, 'profile'>): Promise<string | undefined> {
  if (input.profile.merge === 'manual') return 'merge: manual in the profile; a person merges';
  const protection = await baseProtection(gh, input.profile.base);
  if (!protection.protected || protection.requiredChecks.length === 0) {
    return `${input.profile.base} is not protected with at least one required check; a person merges (ADR-006 §2.1)`;
  }
  if (protection.codeOwnerReview && protection.dismissStale !== true) {
    return `${input.profile.base} requires a code owner's review but keeps approvals after a push (dismiss_stale_reviews_on_push is off): egon's own pushes would slip changes past an approval; a person merges (ADR-006 §2.2)`;
  }
  return undefined;
}

export async function merge(
  ctx: Ctx,
  repo: Repo,
  gh: GitHub,
  input: Omit<GateInput, 'requiredChecks'>,
  body: string,
): Promise<MergeOutcome> {
  const refusal = await selfMergeRefusal(gh, input);
  const { requiredChecks } = await baseProtection(gh, input.profile.base);
  const gate = await mergeGate(ctx, repo, gh, { ...input, requiredChecks });
  if (gate.verdict !== 'ok') return { merged: false, waitingApproval: false, gate };
  if (refusal) return { merged: false, waitingApproval: true, reason: refusal, gate };

  await gh.squashMerge(input.number, input.head, `${gate.pr.title} (#${input.number})`, body);
  const after = await gh.pr(input.number);
  if (after.state !== 'MERGED' || !after.mergeCommit) {
    throw new Failure(`PR #${input.number} is ${after.state} after the merge command`);
  }
  appendEvent(repo, ctx.now(), { event: 'merged', fr: input.fr.id, detail: `#${input.number} as ${after.mergeCommit.oid}` });
  return { merged: true, sha: after.mergeCommit.oid, gate };
}
