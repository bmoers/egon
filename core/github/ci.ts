// The checks of a commit: every check run and every commit status, not only the required ones
// (ADR-006 §2.1). Red is a fix round; a check that ended without a result (cancelled, timed
// out, failed to start) is Failed and goes to a person, never to a fix round (ADR-005 §2.3).
import { during, type Doing } from '../activity.ts';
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
  /**
   * Check runs a person is to re-run: until GitHub has a new attempt of them (a new ID under the
   * same name), they count as pending, not as the red they still are.
   */
  readonly stale?: readonly number[];
  /** What a run says while it waits (activity.ts); the open checks and the limit come with it. */
  readonly doing: Pick<Doing, 'what' | 'fr'>;
}

export interface WaitResult {
  readonly verdict: Exclude<CiVerdict, 'pending'> | 'timeout';
  readonly checks: readonly CheckInfo[];
}

/** Waits until every check of `sha` has a result, or the time limit (ci_minutes) is reached. */
export function waitForChecks(ctx: Ctx, gh: GitHub, sha: string, options: WaitOptions): Promise<WaitResult> {
  return during(
    ctx,
    { ...options.doing, open: options.expected, limitSeconds: options.minutes * 60 },
    (open) => lookUntilDone(ctx, gh, sha, options, open),
    ({ verdict }) => verdict === 'green' || verdict === 'none',
  );
}

async function lookUntilDone(ctx: Ctx, gh: GitHub, sha: string, options: WaitOptions, sayOpen: (names: readonly string[]) => void): Promise<WaitResult> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const start = ctx.now().getTime();
  const limit = start + options.minutes * 60_000;
  const grace = start + (options.graceMinutes ?? 3) * 60_000;
  const stale = new Set(options.stale ?? []);
  for (;;) {
    const checks = (await checksOf(gh, sha)).map((c) => (c.id !== undefined && stale.has(c.id) ? { ...c, result: 'pending' as const } : c));
    const verdict = verdictOf(checks, options.expected);
    sayOpen([...checks.filter((c) => c.result === 'pending').map((c) => c.name), ...options.expected.filter((name) => !checks.some((c) => c.name === name))]);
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
 * The log of a job, or why there is none (ADR-004 §2.7). `none`: not a GitHub Actions job, whose
 * log the core cannot read by design; `unreadable`: the call failed, with gh's or GitHub's reason.
 * Never an empty text for a log that could not be read: "(no output)" told a build session that
 * the job had printed nothing, while gh had kept the log back (live 2026-12-14).
 */
export type JobLog = { readonly kind: 'log'; readonly text: string } | { readonly kind: 'unreadable'; readonly reason: string } | { readonly kind: 'none' };

/** At most this many lines of a log go into a brief (ADR-004 §2.7). */
export const LOG_LINES = 200;
const LINE_CHARS = 500;

/**
 * A log as plain text: escape sequences (CSI, OSC, two-character ones, their C1 forms) and other
 * control characters go, line ends become `\n`, and the time Actions puts before every line goes
 * with them. What is left can go into a brief and a pull request without driving a terminal.
 */
export function plainLog(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u001b\][^\u0007\u001b\u009c\n]*(?:\u0007|\u001b\\|\u009c)?/g, '')
    .replace(/\u009d[^\u0007\u001b\u009c\n]*(?:\u0007|\u001b\\|\u009c)?/g, '')
    .replace(/(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b[ -/]*[0-~]/g, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z ?/gm, '');
}

/** Lines that mark where a job failed, in the forms test runners and Actions print. */
const ERROR_MARKS: readonly RegExp[] = [/##\[error\]/, /\bnot ok\b/, /[✖✗]/, /\bFAIL(?:ED)?\b/, /\b[Uu]nhandled\b/, /\b[A-Za-z]*(?:Error|Exception)\b:/, /\bpanic:/, /\bTraceback\b/];
const BEFORE_MARK = 3;
const AFTER_MARK = 12;

/**
 * At most `max` lines of a log for a brief: the places that look like the failure first, each with
 * a few lines around it, then the end, where runners print their summary. Only the end was not
 * enough: an unhandled error stood in the middle, and the end said only "1 error" (2026-12-14).
 * Left-out parts are named with how many lines they hold; a line longer than 500 characters is
 * cut.
 */
export function logExcerpt(log: string, max = LOG_LINES): string {
  const all = log.replace(/\n+$/, '').split('\n');
  const cut = (line: string) => (line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS - 1)}…` : line);
  if (all.length <= max) return all.map(cut).join('\n');
  const tail = Math.floor(max / 2);
  const keep = new Set<number>();
  for (let i = all.length - tail; i < all.length; i += 1) keep.add(i);
  for (let i = 0; i < all.length - tail && keep.size < max; i += 1) {
    if (!ERROR_MARKS.some((mark) => mark.test(all[i] ?? ''))) continue;
    for (let j = Math.max(0, i - BEFORE_MARK); j <= i + AFTER_MARK && j < all.length && keep.size < max; j += 1) keep.add(j);
  }
  // What the marks left of the budget goes to the end.
  for (let i = all.length - tail - 1; i >= 0 && keep.size < max; i -= 1) keep.add(i);
  const out: string[] = [];
  let skipped = 0;
  for (let i = 0; i < all.length; i += 1) {
    if (!keep.has(i)) {
      skipped += 1;
      continue;
    }
    if (skipped > 0) out.push(`[… ${skipped} lines left out]`);
    skipped = 0;
    out.push(cut(all[i] ?? ''));
  }
  return out.join('\n');
}

/**
 * The log of a GitHub Actions job as plain text, for the fix brief and the question about a red
 * check: name, result, link and at most 200 lines, quoted by whoever uses it (ADR-004 §2.7). gh
 * refuses a raw body with escape sequences since 2.97.0 unless asked to hand it over; the core
 * takes it and neutralizes them (`plainLog`).
 */
export async function failedJobLog(gh: GitHub, check: CheckInfo, lines = LOG_LINES): Promise<JobLog> {
  if (check.kind !== 'check_run' || check.app !== 'github-actions' || check.id === undefined) return { kind: 'none' };
  let r;
  try {
    r = await gh.request<unknown>('GET', gh.path(`actions/jobs/${check.id}/logs`), undefined, { allowEscapes: true });
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return { kind: 'unreadable', reason: error.message };
  }
  if (r.status !== 200) return { kind: 'unreadable', reason: `GitHub answered HTTP ${r.status}${errorMessage(r.data)}` };
  // A log that happens to be JSON was parsed: it is still the log.
  const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
  return { kind: 'log', text: logExcerpt(plainLog(text), lines) };
}

/** For doctor: the log of the newest finished job on `base`, read as a red check's would be. */
export async function probeJobLog(gh: GitHub, base: string): Promise<{ readonly kind: 'none' } | { readonly kind: 'read'; readonly job: string; readonly lines: number } | { readonly kind: 'unreadable'; readonly reason: string }> {
  const runs = await gh.request<{ workflow_runs?: { id: number }[] }>('GET', gh.path(`actions/runs?branch=${encodeURIComponent(base)}&status=completed&per_page=1`));
  if (runs.status !== 200) return { kind: 'unreadable', reason: `listing the runs: HTTP ${runs.status}${errorMessage(runs.data)}` };
  const id = runs.data.workflow_runs?.[0]?.id;
  if (id === undefined) return { kind: 'none' };
  const jobs = await gh.call<{ jobs?: { id: number; name: string }[] }>('GET', gh.path(`actions/runs/${id}/jobs?per_page=1`));
  const job = jobs.jobs?.[0];
  if (!job) return { kind: 'none' };
  const log = await failedJobLog(gh, { name: job.name, kind: 'check_run', result: 'red', detail: '', url: '', id: job.id, app: 'github-actions' });
  if (log.kind === 'log') return { kind: 'read', job: JSON.stringify(job.name), lines: log.text === '' ? 0 : log.text.split('\n').length };
  return { kind: 'unreadable', reason: log.kind === 'unreadable' ? log.reason : 'not a GitHub Actions job' };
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
