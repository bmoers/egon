// A GitHub stand-in for tests: answers the gh calls the core makes, from memory, and writes refs
// and squash merges into the bare `origin` of a test repository, so git sees real branches.
import { Git } from '../../core/wrap/git.ts';
import type { RunResult, Runner } from '../../core/wrap/proc.ts';
import { result } from './ctx.ts';

export interface FakeCheck {
  id?: number;
  name: string;
  status?: string;
  conclusion?: string | null;
  app?: string;
  /** The workflow run of a GitHub Actions job; its URL names it as GitHub does. */
  run?: number;
}

export interface FakePr {
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  reviewDecision: '' | 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED';
  mergeCommit: string | null;
  comments: string[];
  /** GitHub's merge state; derived when unset (BLOCKED while REVIEW_REQUIRED, else CLEAN). */
  mergeStateStatus?: string;
  /** Logins with an open review request. */
  reviewRequests: string[];
  latestReviews: { login: string; state: string }[];
  /** How many more views answer UNKNOWN, as GitHub does while it computes. */
  unknownViews: number;
}

export interface FakeCall {
  readonly args: readonly string[];
  readonly input?: string;
  readonly token?: string;
}

export interface FakeDeploymentStatus {
  readonly state: string;
  readonly environment_url?: string;
  readonly log_url?: string;
  readonly description?: string;
}

export interface FakeDeployment {
  readonly id: number;
  readonly sha: string;
  readonly ref: string;
  readonly environment: string;
  readonly statuses: FakeDeploymentStatus[];
}

export class FakeGitHub {
  readonly origin: string;
  readonly git: Git;
  readonly prs: FakePr[] = [];
  /** Check runs and statuses by commit sha. */
  readonly checks = new Map<string, FakeCheck[]>();
  /** The review decision a new PR starts with (REVIEW_REQUIRED: a code owner must approve). */
  newPrReview: FakePr['reviewDecision'] = '';
  /** Fields a new PR starts with, as a ruleset with code owners would set them. */
  newPr: Partial<Pick<FakePr, 'mergeStateStatus' | 'reviewRequests' | 'latestReviews' | 'unknownViews'>> = {};
  /** Throws for a gh call it matches: an unexpected error in that step. */
  failOn: ((args: readonly string[]) => boolean) | undefined;
  /** Check runs of a commit that has none of its own in `checks`. */
  defaultChecks: FakeCheck[] = [];
  readonly statuses = new Map<string, { context: string; state: string }[]>();
  /** Deployments (ADR-004 §2.2), oldest first; their statuses newest last. */
  readonly deployments: FakeDeployment[] = [];
  /** Makes the deployment of a commit the first time egon looks for it, as a deploy job would. */
  deployFor: ((sha: string, environment: string) => FakeDeploymentStatus[] | undefined) | undefined;
  /** Called when egon lists an environment's deployments without a commit: after uat, for one that came between. */
  onDeploymentsListed: ((environment: string) => void) | undefined;
  readonly jobLogs = new Map<number, string>();
  /** Finished workflow runs of the base, newest first, with their jobs (doctor reads one log). */
  readonly workflowRuns: { id: number; jobs: { id: number; name: string }[] }[] = [];
  protection: { protected: boolean; requiredChecks: string[] } = { protected: false, requiredChecks: [] };
  /** 'plan': 403 as GitHub answers a private repository on GitHub Free. */
  rules: { type: string; parameters?: unknown }[] | 'not-found' | 'plan' = [];
  /** The repository's default token of workflows; 'forbidden' as GitHub answers an app (403), a number for another failure. */
  workflowPermissions: 'read' | 'write' | 'forbidden' | number = 'forbidden';
  /** Review settings of the classic protection; undefined: none (404), 'forbidden': 403. */
  reviewProtection: { require_code_owner_reviews?: boolean; dismiss_stale_reviews?: boolean } | 'forbidden' | undefined;
  /** Status to answer for POST git/refs regardless of state, to simulate errors. */
  forceRefStatus: number | undefined;
  /** Status to answer for POST git/commits regardless of state, to simulate errors. */
  forceCommitStatus: number | undefined;
  /** Status to answer for a list of open pull requests regardless of state, to simulate errors. */
  forcePullsStatus: number | undefined;
  /**
   * Who `GET user` answers for a call with this token, or the status it refuses with. A GitHub App's
   * installation token gets 403 there (live, 2026-12-18): `(token) => (token ? 403 : 'owner')`.
   */
  user: (token: string | undefined) => string | number = () => 'owner';
  /** How gh ends on `GET user` without an answer from GitHub: 4 where it has no login, 1 where it cannot reach GitHub. */
  userEnd: { code: number; stderr: string; timedOut?: boolean } | undefined;
  readonly calls: FakeCall[] = [];
  /** Called before each answer to check runs; tests use it to let CI "finish". */
  onChecksRead: ((sha: string, reads: number) => void) | undefined;
  #checkReads = 0;

  constructor(origin: string, env: Record<string, string>) {
    this.origin = origin;
    this.git = new Git('git', env);
  }

  readonly runner: Runner = async (_command, args, raw = {}) => {
    // gh gets text on stdin; bytes only ever go to git.
    const input = raw.input === undefined ? undefined : raw.input.toString();
    const options = { env: raw.env, ...(input === undefined ? {} : { input }) };
    const token = options.env?.['GH_TOKEN'];
    this.calls.push({ args, ...(options.input === undefined ? {} : { input: options.input }), ...(token ? { token } : {}) });
    if (this.failOn?.(args)) throw new Error(`fake gh: injected failure in ${args.slice(0, 5).join(' ')}`);
    if (args[0] === 'api') return this.#api(args, options.input, token);
    if (args[0] === 'pr' && args[1] === 'view') return this.#prView(Number(args[2]));
    if (args[0] === 'pr' && args[1] === 'merge') return this.#prMerge(args, options.input ?? '');
    throw new Error(`fake gh: unsupported call ${args.join(' ')}`);
  };

  /** All REST calls as "METHOD path". */
  restCalls(): string[] {
    return this.calls.filter((c) => c.args[0] === 'api').map((c) => `${c.args[3]} ${c.args[4]}`);
  }

  async refSha(ref: string): Promise<string | undefined> {
    const r = await this.git.run(['rev-parse', '--verify', '--quiet', ref], { cwd: this.origin });
    return r.code === 0 ? r.stdout.trim() : undefined;
  }

  #answer(status: number, body: unknown): RunResult {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    const reason = status < 300 ? 'OK' : 'Error';
    return result(`HTTP/2.0 ${status} ${reason}\nContent-Type: application/json\n\n${text}`, status < 400 ? 0 : 1);
  }

  /** A deployment of `sha` in `environment`, as a deploy job records it. */
  deploy(sha: string, environment: string, statuses: FakeDeploymentStatus[], ref = 'fr/0001'): FakeDeployment {
    const d = { id: 9000 + this.deployments.length, sha, ref, environment, statuses };
    this.deployments.push(d);
    return d;
  }

  async #api(args: readonly string[], input: string | undefined, token?: string): Promise<RunResult> {
    const method = args[3] ?? 'GET';
    const full = args[4] ?? '';
    const [path = '', query = ''] = full.split('?');
    const params = new URLSearchParams(query);
    const body = input ? (JSON.parse(input) as Record<string, unknown>) : {};
    const page = Number(params.get('page') ?? '1');
    if (method === 'GET' && path === 'user') {
      if (this.userEnd) return { ...result('', this.userEnd.code, this.userEnd.stderr), ...(this.userEnd.timedOut ? { timedOut: true } : {}) };
      const user = this.user(token);
      return typeof user === 'number' ? this.#answer(user, { message: 'Resource not accessible by integration' }) : this.#answer(200, { login: user });
    }
    const m = /^repos\/[^/]+\/[^/]+\/(.*)$/.exec(path);
    if (!m) return this.#answer(404, { message: 'Not Found' });
    const rest = m[1] ?? '';

    if (method === 'POST' && rest === 'git/commits') {
      // A real commit in origin, as GitHub makes one: its ID is GitHub's to say, not the caller's.
      if (this.forceCommitStatus !== undefined) return this.#answer(this.forceCommitStatus, { message: 'forced' });
      const parents = (body['parents'] as string[] | undefined) ?? [];
      const sha = await this.git.out(
        ['-c', 'user.name=fake[bot]', '-c', 'user.email=fake@example.invalid', 'commit-tree', String(body['tree']), ...parents.flatMap((p) => ['-p', p]), '-m', String(body['message'])],
        { cwd: this.origin },
      );
      return this.#answer(201, { sha: sha.trim() });
    }
    if (method === 'POST' && rest === 'git/refs') {
      if (this.forceRefStatus !== undefined) return this.#answer(this.forceRefStatus, { message: 'forced' });
      const ref = String(body['ref']);
      if (await this.refSha(ref)) return this.#answer(422, { message: 'Reference already exists' });
      await this.git.out(['update-ref', ref, String(body['sha'])], { cwd: this.origin });
      return this.#answer(201, { ref });
    }
    const delRef = /^git\/refs\/(heads\/.+)$/.exec(rest);
    if (method === 'DELETE' && delRef) {
      const ref = `refs/${delRef[1]}`;
      if (!(await this.refSha(ref))) return this.#answer(422, { message: 'Reference does not exist' });
      await this.git.out(['update-ref', '-d', ref], { cwd: this.origin });
      return this.#answer(204, '');
    }
    if (method === 'POST' && rest === 'pulls') {
      const head = String(body['head']);
      if (this.prs.some((p) => p.head === head && p.state === 'OPEN')) {
        return this.#answer(422, { message: 'A pull request already exists' });
      }
      const pr: FakePr = {
        number: this.prs.length + 1,
        title: String(body['title']),
        body: String(body['body'] ?? ''),
        head,
        base: String(body['base']),
        state: 'OPEN',
        isDraft: false,
        mergeable: 'MERGEABLE',
        reviewDecision: this.newPrReview,
        mergeCommit: null,
        comments: [],
        reviewRequests: [],
        latestReviews: [],
        unknownViews: 0,
        ...this.newPr,
      };
      this.prs.push(pr);
      await this.keepHead(pr.number);
      return this.#answer(201, { number: pr.number, html_url: this.#url(pr.number) });
    }
    if (method === 'GET' && rest === 'pulls') {
      if (this.forcePullsStatus !== undefined) return this.#answer(this.forcePullsStatus, { message: 'forced' });
      // With head, the open PR of that branch; without, every open one, with its head branch.
      const head = params.get('head');
      const open = this.prs.filter((p) => p.state === 'OPEN' && (head === null || p.head === head.split(':')[1]));
      return this.#answer(200, open.map((p) => ({ number: p.number, html_url: this.#url(p.number), head: { ref: p.head } })));
    }
    const pull = /^pulls\/([0-9]+)$/.exec(rest);
    if (method === 'PATCH' && pull) {
      const pr = this.prs[Number(pull[1]) - 1];
      if (!pr) return this.#answer(404, { message: 'Not Found' });
      if (typeof body['title'] === 'string') pr.title = body['title'];
      if (typeof body['body'] === 'string') pr.body = body['body'];
      if (body['state'] === 'closed') pr.state = 'CLOSED';
      return this.#answer(200, { number: pr.number });
    }
    if (method === 'GET' && pull) {
      const pr = this.prs[Number(pull[1]) - 1];
      if (!pr) return this.#answer(404, { message: 'Not Found' });
      return this.#answer(200, {
        number: pr.number,
        html_url: this.#url(pr.number),
        state: pr.state === 'OPEN' ? 'open' : 'closed',
        merged_at: pr.state === 'MERGED' ? '2026-12-01T10:00:00Z' : null,
        merge_commit_sha: pr.mergeCommit,
      });
    }
    const comment = /^issues\/([0-9]+)\/comments$/.exec(rest);
    if (method === 'POST' && comment) {
      const pr = this.prs[Number(comment[1]) - 1];
      if (!pr) return this.#answer(404, { message: 'Not Found' });
      pr.comments.push(String(body['body']));
      return this.#answer(201, { id: pr.comments.length });
    }
    const runs = /^commits\/([0-9a-f]+)\/check-runs$/.exec(rest);
    if (method === 'GET' && runs) {
      const sha = runs[1] ?? '';
      this.#checkReads += 1;
      this.onChecksRead?.(sha, this.#checkReads);
      const list = page > 1 ? [] : (this.checks.get(sha) ?? this.defaultChecks);
      return this.#answer(200, {
        total_count: list.length,
        check_runs: list.map((c, i) => ({
          id: c.id ?? 1000 + i,
          name: c.name,
          status: c.status ?? 'completed',
          conclusion: c.conclusion === undefined ? 'success' : c.conclusion,
          html_url: `https://github.test/o/r/actions/runs/${c.run ?? 500}/job/${c.id ?? 1000 + i}`,
          app: { slug: c.app ?? 'github-actions' },
        })),
      });
    }
    const statuses = /^commits\/([0-9a-f]+)\/statuses$/.exec(rest);
    if (method === 'GET' && statuses) {
      const list = page > 1 ? [] : (this.statuses.get(statuses[1] ?? '') ?? []);
      return this.#answer(200, list.map((s) => ({ ...s, target_url: 'https://ci.test' })));
    }
    if (method === 'GET' && rest === 'deployments') {
      const environment = params.get('environment') ?? '';
      const sha = params.get('sha');
      if (sha && this.deployFor && !this.deployments.some((d) => d.sha === sha && d.environment === environment)) {
        const statuses = this.deployFor(sha, environment);
        if (statuses) this.deploy(sha, environment, statuses);
      }
      if (sha === null) this.onDeploymentsListed?.(environment);
      const list = this.deployments.filter((d) => d.environment === environment && (sha === null || d.sha === sha)).reverse();
      return this.#answer(200, list.map((d) => ({ id: d.id, sha: d.sha, ref: d.ref, environment: d.environment, created_at: '2026-12-11T00:00:00Z' })));
    }
    const depStatuses = /^deployments\/([0-9]+)\/statuses$/.exec(rest);
    if (method === 'GET' && depStatuses) {
      const d = this.deployments.find((x) => x.id === Number(depStatuses[1]));
      return d ? this.#answer(200, [...d.statuses].reverse()) : this.#answer(404, { message: 'Not Found' });
    }
    const job = /^actions\/jobs\/([0-9]+)\/logs$/.exec(rest);
    if (method === 'GET' && job) {
      const log = this.jobLogs.get(Number(job[1]));
      if (log === undefined) return this.#answer(404, { message: 'Not Found' });
      // As gh 2.97.0 and later: a raw body with escape sequences only on request; else the headers
      // alone, exit 1 and a word on stderr (live, gh 2.106.0, 2026-12-14).
      if (/[\u001b\u0080-\u009f]/.test(log) && !args.includes('--allow-escape-sequences')) {
        return result('HTTP/2.0 200 OK\nContent-Type: text/plain\n\n', 1, 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway\n');
      }
      return this.#answer(200, log);
    }
    if (method === 'GET' && rest === 'actions/runs') {
      return this.#answer(200, { total_count: this.workflowRuns.length, workflow_runs: this.workflowRuns.slice(0, 1).map((r) => ({ id: r.id })) });
    }
    const runJobs = /^actions\/runs\/([0-9]+)\/jobs$/.exec(rest);
    if (method === 'GET' && runJobs) {
      const run = this.workflowRuns.find((r) => r.id === Number(runJobs[1]));
      return run ? this.#answer(200, { total_count: run.jobs.length, jobs: run.jobs }) : this.#answer(404, { message: 'Not Found' });
    }
    if (method === 'GET' && /^branches\/[^/]+\/protection\/required_pull_request_reviews$/.test(rest)) {
      if (this.reviewProtection === 'forbidden') return this.#answer(403, { message: 'Resource not accessible by integration' });
      return this.reviewProtection ? this.#answer(200, this.reviewProtection) : this.#answer(404, { message: 'Branch not protected' });
    }
    const reviewers = /^pulls\/([0-9]+)\/requested_reviewers$/.exec(rest);
    if (method === 'POST' && reviewers) {
      const pr = this.prs[Number(reviewers[1]) - 1];
      if (!pr) return this.#answer(404, { message: 'Not Found' });
      for (const login of (body['reviewers'] as string[] | undefined) ?? []) if (!pr.reviewRequests.includes(login)) pr.reviewRequests.push(login);
      return this.#answer(201, { number: pr.number });
    }
    if (method === 'GET' && /^branches\/[^/]+$/.test(rest)) {
      return this.#answer(200, {
        protected: this.protection.protected,
        ...(this.protection.protected
          ? { protection: { enabled: true, required_status_checks: { contexts: this.protection.requiredChecks, checks: [] } } }
          : { protection: { enabled: false } }),
      });
    }
    if (method === 'GET' && /^rules\/branches\/[^/]+$/.test(rest)) {
      if (this.rules === 'plan') return this.#answer(403, { message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.' });
      return this.rules === 'not-found' ? this.#answer(404, { message: 'Not Found' }) : this.#answer(200, this.rules);
    }
    if (method === 'GET' && rest === 'actions/permissions/workflow') {
      if (typeof this.workflowPermissions === 'number') return this.#answer(this.workflowPermissions, { message: 'Server Error' });
      return this.workflowPermissions === 'forbidden'
        ? this.#answer(403, { message: 'Resource not accessible by integration' })
        : this.#answer(200, { default_workflow_permissions: this.workflowPermissions, can_approve_pull_request_reviews: false });
    }
    throw new Error(`fake gh: unsupported REST call ${method} ${full}`);
  }

  /** GitHub's own ref of a pull request, which keeps its last commit when the branch is deleted (live, 2026-12-29). */
  async keepHead(n: number): Promise<void> {
    const head = await this.refSha(`refs/heads/${this.prs[n - 1]?.head}`);
    if (head) await this.git.out(['update-ref', `refs/pull/${n}/head`, head], { cwd: this.origin });
  }

  #url(n: number): string {
    return `https://github.test/o/r/pull/${n}`;
  }

  async #prView(n: number): Promise<RunResult> {
    const pr = this.prs[n - 1];
    if (!pr) return result('', 1, `no pull requests found for ${n}`);
    const headRefOid = (await this.refSha(`refs/heads/${pr.head}`)) ?? '';
    const unknown = pr.unknownViews > 0;
    if (unknown) pr.unknownViews -= 1;
    return result(
      JSON.stringify({
        number: pr.number,
        url: this.#url(pr.number),
        state: pr.state,
        isDraft: pr.isDraft,
        title: pr.title,
        body: pr.body,
        baseRefName: pr.base,
        headRefName: pr.head,
        headRefOid,
        mergeable: unknown ? 'UNKNOWN' : pr.mergeable,
        reviewDecision: pr.reviewDecision,
        mergeStateStatus: unknown ? 'UNKNOWN' : this.mergeState(pr),
        reviewRequests: pr.reviewRequests.map((login) => ({ __typename: 'User', login })),
        latestReviews: pr.latestReviews.map((r) => ({ author: { login: r.login }, state: r.state })),
        mergeCommit: pr.mergeCommit ? { oid: pr.mergeCommit } : null,
      }),
    );
  }

  mergeState(pr: FakePr): string {
    if (pr.state !== 'OPEN') return 'UNKNOWN';
    return pr.mergeStateStatus ?? (pr.reviewDecision === 'REVIEW_REQUIRED' || pr.reviewDecision === 'CHANGES_REQUESTED' ? 'BLOCKED' : 'CLEAN');
  }

  /** A code owner approves: the request goes, GitHub no longer blocks. */
  approve(n: number, login = 'owner'): void {
    const pr = this.prs[n - 1];
    if (!pr) throw new Error(`fake gh: no PR ${n}`);
    pr.reviewRequests = pr.reviewRequests.filter((r) => r !== login);
    pr.latestReviews = [...pr.latestReviews.filter((r) => r.login !== login), { login, state: 'APPROVED' }];
    if (pr.reviewDecision !== '') pr.reviewDecision = 'APPROVED';
    pr.mergeStateStatus = 'CLEAN';
  }

  /** Squash: the head's tree on top of the base, with the subject and body the core set. */
  async #prMerge(args: readonly string[], body: string): Promise<RunResult> {
    const pr = this.prs[Number(args[2]) - 1];
    const flag = (name: string) => args[args.indexOf(name) + 1] ?? '';
    if (!pr || pr.state !== 'OPEN') return result('', 1, 'pull request is not open');
    if (!args.includes('--squash')) return result('', 1, 'fake: only squash');
    if (this.mergeState(pr) === 'BLOCKED' && !args.includes('--admin')) {
      return result('', 1, `X Pull request o/r#${pr.number} is not mergeable: the base branch policy prohibits the merge.`);
    }
    const headSha = await this.refSha(`refs/heads/${pr.head}`);
    if (headSha !== flag('--match-head-commit')) return result('', 1, 'Head branch was modified');
    const baseSha = (await this.refSha(`refs/heads/${pr.base}`)) ?? '';
    const tree = await this.git.out(['rev-parse', `${headSha}^{tree}`], { cwd: this.origin });
    const merged = await this.git.out(['commit-tree', tree, '-p', baseSha, '-F', '-'], {
      cwd: this.origin,
      input: `${flag('--subject')}\n\n${body}`,
    });
    await this.git.out(['update-ref', `refs/heads/${pr.base}`, merged, baseSha], { cwd: this.origin });
    pr.state = 'MERGED';
    pr.mergeCommit = merged;
    return result('');
  }
}
