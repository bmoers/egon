// merge-gate (ADR-006 §2.1). Three kinds of PR; everything else is refused:
//   code      exactly one FR from ready/ to done/; other paths by the scope rule
//   blocking  exactly one FR from ready/ to blocked/ with `## Blocked`; nothing else
//   own FR    files under ready/ and draft/ with origin: agent (ADR-009, not built: refused)
// For all: PR open and no draft, base from the profile, head is the checked commit and
// contains origin/<base>, no conflict, no pending code-owner review, Conventional title,
// every check run and status of the head complete and green, no CI skip marker, every
// commit header Conventional. For code PRs also: a clean review result for exactly this head.
//
// GitHub has the last word: when everything here passes but GitHub says BLOCKED, the gate
// waits for an approval only if a review is requested or a reviewer asked for changes; any
// other block is refused, with GitHub's state, so nobody waits for something that never comes
// (signatures, conversations, a required check that never starts, an app without a right).
// reviewDecision tells a pending code-owner review under classic protection only; under a
// ruleset it stays empty (live, 01.12.2026). UNKNOWN is asked again, never taken as fine.
import { commitProblems, hasSkipMarker } from '../checks/commits.ts';
import { changedPaths, existsAt } from '../checks/range.ts';
import { workCommits } from '../reservation.ts';
import { appendedSectionProblem, donePath, scopeViolations } from '../checks/scope.ts';
import type { Ctx } from '../context.ts';
import { frPathIn, SECTION, type Fr } from '../fr.ts';
import { checksOf, verdictOf, type CheckInfo } from '../github/ci.ts';
import type { GitHub, PrInfo } from '../github/client.ts';
import { hasStage, type Profile } from '../profile.ts';
import { fetchOrigin, type Repo } from '../repo.ts';
import type { FrState } from '../state.ts';
import { hasOddCharacter, visiblePath } from '../touches.ts';
import { titleProblem } from './publish.ts';

export type PrKind = 'code' | 'blocking';

/** Worst first: what the caller does next depends on it. */
export type GateVerdict = 'refused' | 'behind' | 'no_result' | 'red' | 'wait_approval' | 'wait_checks' | 'ok';
const ORDER: readonly GateVerdict[] = ['refused', 'behind', 'no_result', 'red', 'wait_approval', 'wait_checks', 'ok'];

export interface GateResult {
  readonly verdict: GateVerdict;
  readonly reasons: readonly { readonly verdict: GateVerdict; readonly message: string }[];
  readonly pr: PrInfo;
  readonly checks: readonly CheckInfo[];
  /** Reviewers whose approval a push dismissed and whom GitHub has not asked again. */
  readonly rerequest?: readonly string[];
}

export interface GateInput {
  readonly kind: PrKind;
  readonly number: number;
  /** The commit the core checked and pushed; the PR head must be exactly this. */
  readonly head: string;
  /** The FR as it lies in ready/ on the base. */
  readonly fr: Fr;
  readonly profile: Profile;
  /** Run state of the FR; for code PRs it holds the review result. */
  readonly state?: FrState;
  /** Required checks of the base; they must be present on the head. */
  readonly requiredChecks: readonly string[];
  /** Waits before GitHub is asked again (UNKNOWN); real time by default. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Seconds between the questions while GitHub computes, and how often to ask. */
const RECHECK_MS = 3_000;
const RECHECKS = 5;
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const computing = (pr: PrInfo) => pr.mergeable === 'UNKNOWN' || pr.mergeStateStatus === 'UNKNOWN';

/**
 * Who a block waits for, from GitHub's own review data; undefined when nobody. An approval a
 * push dismissed waits too (never "reason unknown"): its reviewers are asked again when GitHub
 * has not done so itself.
 */
export function pendingReview(pr: PrInfo): { readonly reason: string; readonly rerequest: readonly string[] } | undefined {
  const changes = pr.latestReviews.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => r.author?.login ?? 'a reviewer');
  if (changes.length > 0) return { reason: `changes requested by ${changes.join(', ')}`, rerequest: [] };
  const requested = pr.reviewRequests.map((r) => r.login ?? r.slug ?? r.name ?? '').filter((n) => n !== '');
  const dismissed = pr.latestReviews.filter((r) => r.state === 'DISMISSED' && r.author?.login).map((r) => r.author?.login ?? '');
  const again = dismissed.filter((login) => !requested.includes(login));
  const parts = [
    ...(dismissed.length > 0 ? [`a push dismissed the approval of ${dismissed.join(', ')}`] : []),
    ...(requested.length > 0 || again.length > 0 ? [`a review is requested from ${[...requested, ...again].join(', ')}`] : []),
  ];
  return parts.length > 0 ? { reason: parts.join('; '), rerequest: again } : undefined;
}

/** Path of the FR in blocked/: same file name and area (ADR-005 §2.2, ADR-003 §2.3). */
export function blockedPath(fr: Fr, profile: Profile): string {
  return frPathIn(fr, profile.paths.features, 'blocked');
}

export async function mergeGate(ctx: Ctx, repo: Repo, gh: GitHub, input: GateInput): Promise<GateResult> {
  // A stale origin/<base> would let "the head contains the base" pass wrongly.
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const reasons: { verdict: GateVerdict; message: string }[] = [];
  const no = (verdict: GateVerdict, message: string) => reasons.push({ verdict, message });
  const sleep = input.sleep ?? realSleep;
  let pr = await gh.pr(input.number);
  for (let i = 0; i < RECHECKS && computing(pr); i += 1) {
    await sleep(RECHECK_MS);
    pr = await gh.pr(input.number);
  }
  const { profile, fr, head } = input;
  const baseRef = `origin/${profile.base}`;
  const cwd = repo.main;

  if (pr.state !== 'OPEN') no('refused', `the PR is ${pr.state.toLowerCase()}`);
  if (pr.isDraft) no('refused', 'the PR is a draft');
  if (pr.baseRefName !== profile.base) no('refused', `the PR targets ${pr.baseRefName}, not ${profile.base}`);
  if (pr.headRefOid !== head) {
    no('refused', `the PR head ${pr.headRefOid.slice(0, 7)} is not the checked commit ${head.slice(0, 7)}`);
  }
  const title = titleProblem(pr.title);
  if (title) no('refused', title);
  if (hasSkipMarker(pr.body)) no('refused', 'the PR description contains a CI skip marker');

  if (!(await ctx.git.ok(['cat-file', '-e', `${head}^{commit}`], { cwd }))) {
    no('refused', `the checked commit ${head.slice(0, 7)} is not in this repository`);
    return { verdict: 'refused', reasons, pr, checks: [] };
  }
  if (!(await ctx.git.ok(['merge-base', '--is-ancestor', baseRef, head], { cwd }))) {
    no('behind', `the head does not contain ${baseRef}; the base must be merged in`);
  }
  if (pr.mergeable === 'CONFLICTING') no('refused', 'the PR has a conflict with the base');
  if (computing(pr)) no('wait_checks', 'GitHub has not computed mergeability yet');

  // The kind of PR, from its diff against the merge base.
  const base = await ctx.git.out(['merge-base', baseRef, head], { cwd });
  const changes = await changedPaths(ctx, cwd, base, head);
  for (const c of changes.filter((c) => hasOddCharacter(c.path))) {
    no('refused', `${visiblePath(c.path)}: a path with a control character or a line separator; a person needs to look at it (FR 0019)`);
  }
  const show = (path: string) => ctx.git.bytes(['show', `${head}:${path}`], { cwd });
  if (input.kind === 'code') {
    const done = donePath(fr, profile);
    // An FR built in conversation from a draft on no branch comes to done/ new (ADR-012 §2.2).
    const frOnBase = await existsAt(ctx, cwd, base, fr.path);
    const moved = (!frOnBase || changes.some((c) => c.path === fr.path && c.status === 'D')) && changes.some((c) => c.path === done && c.status === 'A');
    if (!moved) no('refused', frOnBase ? `the diff does not move ${fr.path} to done/` : `the diff does not add ${done}`);
    const doneBytes = moved ? await show(done) : undefined;
    for (const v of scopeViolations(changes, fr, profile, doneBytes, frOnBase)) no('refused', `${v.path}: ${v.reason}`);
    const others = changes.filter((c) => c.path.startsWith(`${profile.paths.features}/`) && c.path !== fr.path && c.path !== done);
    if (others.length > 0) no('refused', 'the diff changes more than one FR');
    const reviewed = input.state?.reviewed;
    if (reviewed?.sha !== head || !reviewed.clean) {
      no('refused', `no review result without open findings for ${head.slice(0, 7)}`);
    }
    // egon's merge only; a person can always merge by hand (ADR-004 §2.2, ADR-006 §2.1).
    const uat = input.state?.uatRemote;
    if (hasStage(profile, 'remote') && (uat?.sha !== head || !uat.ok)) {
      no('refused', `no green uat on the test system for ${head.slice(0, 7)} (test_env remote)${uat?.sha === head ? `: it failed against ${uat.url}` : ''}`);
    }
  } else {
    const blocked = blockedPath(fr, profile);
    const expected = [`D ${fr.path}`, `A ${blocked}`].sort().join(', ');
    const actual = changes.map((c) => `${c.status} ${c.path}`).sort().join(', ');
    if (actual !== expected) no('refused', `a blocking PR must move ${fr.path} to blocked/ and change nothing else; it changes ${actual}`);
    else {
      const problem = appendedSectionProblem(fr.bytes, await show(blocked), SECTION.blocked, true);
      if (problem) no('refused', `${blocked}: ${problem}`);
    }
  }

  // Without the reservation the branch of an FR starts at (ADR-013 §2.4); a blocking PR has none.
  const { commits } = await workCommits(ctx, cwd, baseRef, input.fr.id, head);
  for (const problem of commitProblems(commits, { testsFirst: input.kind === 'code' })) no('refused', problem);

  if (pr.reviewDecision === 'REVIEW_REQUIRED') no('wait_approval', 'a review by a code owner is pending');
  if (pr.reviewDecision === 'CHANGES_REQUESTED') no('wait_approval', 'a reviewer requested changes');

  const checks = await checksOf(gh, head);
  const ci = verdictOf(checks, input.requiredChecks);
  const missing = input.requiredChecks.filter((name) => !checks.some((c) => c.name === name));
  if (ci === 'pending' && missing.length > 0 && !checks.some((c) => c.result === 'pending')) {
    no('wait_checks', `required check(s) not on the head: ${missing.join(', ')}`);
  } else if (ci === 'pending') no('wait_checks', 'checks of the head are still running or missing');
  if (ci === 'red') {
    no('red', `red checks: ${checks.filter((c) => c.result === 'red').map((c) => c.name).join(', ')}`);
  }
  if (ci === 'no_result') {
    no('no_result', `checks without a result: ${checks.filter((c) => c.result === 'no_result').map((c) => `${c.name} (${c.detail})`).join(', ')}`);
  }

  // Everything here passes, yet GitHub blocks: ask once more (it may lag behind the checks),
  // then wait only for a review GitHub names, else refuse with GitHub's state.
  let rerequest: readonly string[] = [];
  if (reasons.length === 0 && pr.mergeStateStatus === 'BLOCKED') {
    await sleep(RECHECK_MS);
    pr = await gh.pr(input.number);
    if (pr.mergeStateStatus === 'BLOCKED') {
      const review = pendingReview(pr);
      if (review) {
        no('wait_approval', review.reason);
        rerequest = review.rerequest;
      } else {
        no('refused', 'GitHub blocks the merge (mergeStateStatus BLOCKED) for a reason it does not name: no review is requested, dismissed or asks for changes; a person needs to look at the PR');
      }
    }
  }

  const verdict = ORDER.find((v) => reasons.some((r) => r.verdict === v)) ?? 'ok';
  return { verdict, reasons, pr, checks, ...(rerequest.length > 0 ? { rerequest } : {}) };
}
