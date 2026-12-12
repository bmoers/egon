// The checks of a commit: every check run and every commit status, not only the required ones
// (ADR-006 §2.1). Red is a fix round; a check that ended without a result (cancelled, timed
// out, failed to start) is Failed and goes to a person, never to a fix round (ADR-005 §2.3).
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import { errorMessage, type GitHub } from './client.ts';

export interface CheckInfo {
  readonly name: string;
  readonly kind: 'check_run' | 'status';
  /** pending, success, red or no_result. */
  readonly result: 'pending' | 'success' | 'red' | 'no_result';
  readonly detail: string;
  readonly url: string;
  /** Check run ID; for GitHub Actions it is also the job ID, whose log can be read. */
  readonly id?: number;
  readonly app?: string;
}

export type CiVerdict = 'pending' | 'green' | 'red' | 'no_result' | 'none';

interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string;
  app?: { slug?: string };
}

interface Status {
  context: string;
  state: string;
  target_url: string | null;
}

export function classifyRun(run: CheckRun): CheckInfo['result'] {
  if (run.status !== 'completed') return 'pending';
  switch (run.conclusion) {
    case 'success':
    case 'neutral':
    case 'skipped':
      return 'success';
    case 'failure':
    case 'action_required':
      return 'red';
    default:
      // cancelled, timed_out, startup_failure, stale, or a value GitHub adds later.
      return 'no_result';
  }
}

export function classifyStatus(status: Status): CheckInfo['result'] {
  switch (status.state) {
    case 'pending':
      return 'pending';
    case 'success':
      return 'success';
    case 'failure':
      return 'red';
    default:
      return 'no_result'; // error
  }
}

export async function checksOf(gh: GitHub, sha: string): Promise<CheckInfo[]> {
  const runs = await gh.all<CheckRun>(gh.path(`commits/${sha}/check-runs`), 'check_runs');
  const statuses = await gh.all<Status>(gh.path(`commits/${sha}/statuses`));
  // The statuses list holds every update; the newest per context counts.
  const latest = new Map<string, Status>();
  for (const s of statuses) if (!latest.has(s.context)) latest.set(s.context, s);
  return [
    ...runs.map((run) => ({
      name: run.name,
      kind: 'check_run' as const,
      result: classifyRun(run),
      detail: run.status === 'completed' ? (run.conclusion ?? 'none') : run.status,
      url: run.html_url,
      id: run.id,
      ...(run.app?.slug ? { app: run.app.slug } : {}),
    })),
    ...[...latest.values()].map((s) => ({
      name: s.context,
      kind: 'status' as const,
      result: classifyStatus(s),
      detail: s.state,
      url: s.target_url ?? '',
    })),
  ];
}

/**
 * The commands that re-run the failed jobs of red GitHub Actions checks, one per workflow run.
 * egon never runs them (it never re-runs workflows); a person does, after fixing the cause.
 */
export function rerunCommands(checks: readonly CheckInfo[], repo: { readonly owner: string; readonly name: string }): string[] {
  const runs = new Set<string>();
  for (const check of checks) {
    const run = check.result === 'red' ? /\/actions\/runs\/([0-9]+)(?:\/|$)/.exec(check.url)?.[1] : undefined;
    if (run) runs.add(run);
  }
  return [...runs].map((run) => `gh run rerun ${run} --failed -R ${repo.owner}/${repo.name}`);
}

/**
 * One verdict over all checks. Without a result beats red (a person must look), red beats
 * pending (it cannot turn green any more). `expected` names checks that must be present
 * (required ones); until they are, the verdict stays pending.
 */
export function verdictOf(checks: readonly CheckInfo[], expected: readonly string[]): CiVerdict {
  if (checks.some((c) => c.result === 'no_result')) return 'no_result';
  if (checks.some((c) => c.result === 'red')) return 'red';
  if (checks.some((c) => c.result === 'pending')) return 'pending';
  const names = new Set(checks.map((c) => c.name));
  if (expected.some((name) => !names.has(name))) return 'pending';
  return checks.length === 0 ? 'none' : 'green';
}

export interface WaitOptions {
  readonly minutes: number;
  /** Checks that must appear (required by the base's rules). */
  readonly expected: readonly string[];
  /** Whether checks are to be expected at all (the base has some); else `none` after the grace. */
  readonly expectChecks: boolean;
  readonly graceMinutes?: number;
  readonly pollSeconds?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface WaitResult {
  readonly verdict: Exclude<CiVerdict, 'pending'> | 'timeout';
  readonly checks: readonly CheckInfo[];
}

/** Waits until every check of `sha` has a result, or the time limit (ci_minutes) is reached. */
export async function waitForChecks(ctx: Ctx, gh: GitHub, sha: string, options: WaitOptions): Promise<WaitResult> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const start = ctx.now().getTime();
  const limit = start + options.minutes * 60_000;
  const grace = start + (options.graceMinutes ?? 3) * 60_000;
  for (;;) {
    const checks = await checksOf(gh, sha);
    const verdict = verdictOf(checks, options.expected);
    const now = ctx.now().getTime();
    if (verdict === 'none') {
      if (options.expected.length === 0 && (!options.expectChecks || now >= limit) && now >= grace) {
        return { verdict: 'none', checks };
      }
    } else if (verdict !== 'pending') {
      return { verdict, checks };
    }
    if (now >= limit) return { verdict: 'timeout', checks };
    await sleep((options.pollSeconds ?? 30) * 1000);
  }
}

/**
 * The last lines of a failed GitHub Actions job, for the fix brief (ADR-004 §2.7: name, result,
 * link and at most 200 lines, marked as a quote by whoever builds the brief).
 */
export async function failedJobLog(gh: GitHub, check: CheckInfo, lines = 200): Promise<string | undefined> {
  if (check.kind !== 'check_run' || check.app !== 'github-actions' || check.id === undefined) return undefined;
  const r = await gh.request<string>('GET', gh.path(`actions/jobs/${check.id}/logs`));
  if (r.status !== 200 || typeof r.data !== 'string') return undefined;
  const all = r.data.replace(/\n$/, '').split('\n');
  return all.slice(-lines).join('\n');
}

/** Required status checks of the base: classic protection and rulesets (ADR-006 §2.2). */
export interface BaseProtection {
  readonly protected: boolean;
  readonly requiredChecks: readonly string[];
  /** A pull request needs a code owner's approval (ruleset or classic protection). */
  readonly codeOwnerReview: boolean;
  /**
   * A push dismisses earlier approvals; undefined when GitHub does not say (classic protection
   * the identity may not read). Off with a code owner review lets egon's own pushes (a
   * conflict resolution) slip changes past an approval (Boris, 01.12.2026).
   */
  readonly dismissStale: boolean | undefined;
}

interface PullRequestRule {
  readonly require_code_owner_review?: boolean;
  readonly dismiss_stale_reviews_on_push?: boolean;
}

/** Protected as merge: auto needs it: rules or protection with at least one required check. */
export function isProtectedForMerge(protection: Pick<BaseProtection, 'protected' | 'requiredChecks'>): boolean {
  return protection.protected && protection.requiredChecks.length > 0;
}

/**
 * The checks the core waits for and the gate wants on the head: the protection's required ones
 * and those the profile names in `required_checks` (ADR-006 §2.1; empty with auto and manual).
 */
export function requiredChecksOf(protection: Pick<BaseProtection, 'requiredChecks'>, profile: { readonly requiredChecks: readonly string[] }): string[] {
  return [...new Set([...protection.requiredChecks, ...profile.requiredChecks])];
}

export async function baseProtection(gh: GitHub, base: string): Promise<BaseProtection> {
  const branch = await gh.call<{
    protected?: boolean;
    protection?: { enabled?: boolean; required_status_checks?: { contexts?: string[]; checks?: { context: string }[] } };
  }>('GET', gh.path(`branches/${encodeURIComponent(base)}`));
  const classic = branch.protection?.required_status_checks;
  const required = new Set<string>([...(classic?.contexts ?? []), ...(classic?.checks ?? []).map((c) => c.context)]);
  const rules = await gh.request<{ type: string; parameters?: { required_status_checks?: { context: string }[] } & PullRequestRule }[]>(
    'GET',
    gh.path(`rules/branches/${encodeURIComponent(base)}`),
  );
  // GitHub answers 403 on a private repository of a plan without rules: "Upgrade to GitHub Pro or
  // make this repository public to enable this feature" (live 2026-12-13, a private repository of
  // an organisation on GitHub Free; rulesets and classic protection answer the same). Taken as no
  // rules only where the branch is not protected (`protected` is true for rulesets alone): GitHub
  // enforces nothing there, whatever the 403 means, so neither its wording nor a further call
  // decides (code review). The case merge: auto-unprotected is for.
  if (rules.status === 403 && branch.protected === true) {
    throw new Failure(`GitHub GET rules of ${base}: HTTP 403${errorMessage(rules.data)}; ${base} is protected, so its rules must be readable`);
  }
  if (rules.status !== 200 && rules.status !== 404 && rules.status !== 403) {
    throw new Failure(`GitHub GET rules of ${base}: HTTP ${rules.status}${errorMessage(rules.data)}`);
  }
  const list = rules.status === 200 && Array.isArray(rules.data) ? rules.data : [];
  let codeOwnerReview = false;
  let dismissStale: boolean | undefined = false;
  for (const rule of list) {
    if (rule.type === 'required_status_checks') {
      for (const c of rule.parameters?.required_status_checks ?? []) required.add(c.context);
    }
    // Rules add up; the strictest wins (any rule that dismisses, dismisses).
    if (rule.type === 'pull_request') {
      if (rule.parameters?.require_code_owner_review) codeOwnerReview = true;
      if (rule.parameters?.dismiss_stale_reviews_on_push) dismissStale = true;
    }
  }
  // `protected` is also true for rulesets alone; `protection.enabled` says classic protection
  // exists (live, 01.12.2026). Only then its review settings, which an app may not read (403).
  if (branch.protection?.enabled === true) {
    const reviews = await gh.request<{ require_code_owner_reviews?: boolean; dismiss_stale_reviews?: boolean }>(
      'GET',
      gh.path(`branches/${encodeURIComponent(base)}/protection/required_pull_request_reviews`),
    );
    if (reviews.status === 200) {
      if (reviews.data.require_code_owner_reviews) codeOwnerReview = true;
      if (reviews.data.dismiss_stale_reviews) dismissStale = true;
    } else if (reviews.status !== 404 && dismissStale === false) {
      // Classic protection the identity may not read: what it says about reviews is unknown.
      dismissStale = undefined;
    }
  }
  return { protected: branch.protected === true || list.length > 0, requiredChecks: [...required].sort(), codeOwnerReview, dismissStale };
}
