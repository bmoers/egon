// merge (ADR-006 §2.1): only after the gate, squash, bound to the checked head with
// --match-head-commit, subject and body set by the core. Never --admin, never a bypass, never
// an approve. merge: auto needs a protected base with at least one required check; otherwise,
// with merge: manual, and for an FR with an owner checklist, the PR waits for a person
// (Waiting for Approval). Whether it needs an approval or the merge is decided here (needOf).
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import { ownerChecklist } from '../fr.ts';
import { isUnprotectedMerge } from '../profile.ts';
import { ownersOf, readCodeowners, waitsForPerson } from '../codeowners.ts';
import { baseProtection, isProtectedForMerge, requiredChecksOf } from '../github/ci.ts';
import type { GitHub } from '../github/client.ts';
import type { Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { readFrState, updateFrState, type Need } from '../state.ts';
import { mergeGate, type GateInput, type GateResult, type GateVerdict } from './gate.ts';

export type MergeOutcome =
  /**
   * `unprotected`: the base had no protection with a required check, so the core's own gate
   * alone decided (ADR-006 §2.1); `rules` when it had rules or protection without one.
   */
  | { readonly merged: true; readonly sha: string; readonly gate: GateResult; readonly unprotected?: { readonly rules: boolean } }
  | { readonly merged: false; readonly waitingApproval: true; readonly reason: string; readonly gate: GateResult; readonly need: PersonNeed }
  | { readonly merged: false; readonly waitingApproval: false; readonly gate: GateResult; readonly need?: PersonNeed };

/** What a PR egon did not merge needs from a person, where it is left to one (FR 0053). */
export interface PersonNeed {
  readonly needs: Need;
  /** A review is pending: with `merge`, the person approves first. */
  readonly review: boolean;
  /** Why, in one line. */
  readonly line: string;
}

/** Verdicts about checks: the next look decides, and nothing is needed from a person yet. */
const LOOK_AGAIN: ReadonlySet<GateVerdict> = new Set(['wait_checks', 'red', 'no_result']);

/**
 * An approval is enough only where a pending review is all that keeps egon from merging; with a
 * refusal of selfMergeRefusal, or a gate that refuses, it would change nothing. Not asked
 * while the gate only speaks of checks (LOOK_AGAIN).
 */
function needOf(gate: GateResult, refusal: string | undefined): PersonNeed {
  const enough = gate.verdict === 'wait_approval' && refusal === undefined;
  return {
    needs: enough ? 'approval' : 'merge',
    review: gate.reasons.some((r) => r.verdict === 'wait_approval'),
    line: [...gate.reasons.map((r) => r.message), ...(refusal ? [refusal] : [])].join('; '),
  };
}

/** The paths a PR changes against the base; a rename by its old and its new path. */
export async function prPaths(ctx: Ctx, cwd: string, baseRef: string, head: string): Promise<string[]> {
  const out = await ctx.git.out(['diff', '--name-only', '--no-renames', '-z', `${baseRef}...${head}`], { cwd });
  return out.split('\0').filter((path) => path !== '');
}

/** Why the core may not merge by itself, or undefined when it may. */
export async function selfMergeRefusal(ctx: Ctx, repo: Repo, gh: GitHub, input: Pick<GateInput, 'profile' | 'kind' | 'fr' | 'head'>): Promise<string | undefined> {
  const { profile } = input;
  if (profile.merge === 'manual') return 'merge: manual in the profile; a person merges';
  // What the checklist names for before the merge would be skipped if egon merged by itself;
  // the core cannot tell before from after in free text, so any checklist waits (Boris,
  // 2026-12-02, option A).
  if (input.kind === 'code' && ownerChecklist(input.fr)) {
    return 'the FR has an owner checklist: a person does what it lists for before the merge, then merges (ADR-006 §2.1)';
  }
  const protection = await baseProtection(gh, profile.base);
  const keepsApprovals = `${profile.base} requires a code owner's review but keeps approvals after a push (dismiss_stale_reviews_on_push is off): egon's own pushes would slip changes past an approval; a person merges (ADR-006 §2.2)`;
  if (!isProtectedForMerge(protection)) {
    if (!isUnprotectedMerge(profile.merge)) {
      return `${profile.base} is not protected with at least one required check; a person merges (ADR-006 §2.1)`;
    }
    // Rules without a required check that keep approvals: the values never weaken a protection
    // that is there (ADR-006 §2.1), so the refusal of §2.2 holds here too.
    if (protection.codeOwnerReview && protection.dismissStale !== true) return keepsApprovals;
    // Without protection the core holds what the rules of the base would (ADR-006 §2.1): the
    // agent configuration and the CI always wait, a path of CODEOWNERS with auto-unprotected.
    const baseRef = `origin/${profile.base}`;
    const paths = await prPaths(ctx, repo.main, baseRef, input.head);
    const agent = paths.find(waitsForPerson);
    const none = `${profile.base} has no protection${protection.protected ? ' with a required check' : ''}`;
    if (agent) return `${agent} is agent configuration, and ${none}: a person merges (ADR-006 §2.1)`;
    if (profile.merge === 'auto-unprotected') {
      const codeowners = await readCodeowners(ctx, repo.main, baseRef);
      const owned = paths.find((path) => ownersOf(codeowners.rules, path).length > 0);
      if (owned) return `${owned} has a code owner in ${codeowners.file}, and ${none}: with merge: auto-unprotected a person merges (ADR-006 §2.1)`;
    }
    return undefined;
  }
  if (protection.codeOwnerReview && protection.dismissStale !== true) return keepsApprovals;
  return undefined;
}

export async function merge(
  ctx: Ctx,
  repo: Repo,
  gh: GitHub,
  input: Omit<GateInput, 'requiredChecks'>,
  body: string,
): Promise<MergeOutcome> {
  const protection = await baseProtection(gh, input.profile.base);
  const requiredChecks = requiredChecksOf(protection, input.profile);
  const gate = await mergeGate(ctx, repo, gh, { ...input, requiredChecks });
  // After the gate: it has made sure the head is here and contains the base, which the refusal's
  // diff without protection needs. With a review pending it is asked too: whether the approval
  // will be enough is said at once, not at the look after it.
  const refusal = gate.verdict === 'ok' || gate.verdict === 'wait_approval' ? await selfMergeRefusal(ctx, repo, gh, input) : undefined;
  if (gate.verdict !== 'ok') return { merged: false, waitingApproval: false, gate, ...(LOOK_AGAIN.has(gate.verdict) ? {} : { need: needOf(gate, refusal) }) };
  if (refusal) return { merged: false, waitingApproval: true, reason: refusal, gate, need: needOf(gate, refusal) };

  await gh.squashMerge(input.number, input.head, `${gate.pr.title} (#${input.number})`, body);
  const after = await gh.pr(input.number);
  if (after.state !== 'MERGED' || !after.mergeCommit) {
    throw new Failure(`PR #${input.number} is ${after.state} after the merge command`);
  }
  // Merged is past the review, also while post_merge and finish are still to come (FR 0058).
  if (input.kind === 'code' && readFrState(repo, input.fr.id)) updateFrState(repo, input.fr.id, (s) => ({ ...s, stage: 'deploy' }));
  appendEvent(repo, ctx.now(), { event: 'merged', fr: input.fr.id, detail: `#${input.number} as ${after.mergeCommit.oid}` });
  return { merged: true, sha: after.mergeCommit.oid, gate, ...(isProtectedForMerge(protection) ? {} : { unprotected: { rules: protection.protected } }) };
}
