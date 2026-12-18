// GitHub for the core, always through gh. REST calls go through `gh api -i`, so the core sees
// the HTTP status itself (a reservation is only a 201, ADR-002 §2.3); pull requests are read
// with `gh pr view --json` and merged with `gh pr merge` (ADR-006 §2.1). With identity `app`
// every call carries the installation token; with `user`, gh's own login.
import type { Ctx } from '../context.ts';
import { Failure, UsageError } from '../errors.ts';
import type { Repo } from '../repo.ts';
import { describeEnd } from '../wrap/proc.ts';

export interface RepoName {
  readonly owner: string;
  readonly name: string;
}

/** owner/name of origin, from its URL (github.com over https or ssh). */
export async function originRepoName(ctx: Ctx, repo: Pick<Repo, 'main'>): Promise<RepoName> {
  const url = await ctx.git.out(['remote', 'get-url', 'origin'], { cwd: repo.main });
  const match = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url);
  if (!match?.[1] || !match[2]) throw new UsageError(`origin is not a GitHub repository: ${url}`);
  return { owner: match[1], name: match[2] };
}

export interface ApiResponse<T> {
  readonly status: number;
  readonly data: T;
}

/** Splits the output of `gh api -i` into status and body. */
export function parseIncluded(output: string): { status: number; body: string } {
  const status = /^HTTP\/[0-9.]+ ([0-9]{3})/.exec(output)?.[1];
  if (!status) throw new Failure(`gh api: no HTTP status in the answer: ${output.slice(0, 200)}`);
  const split = output.search(/\r?\n\r?\n/);
  const body = split === -1 ? '' : output.slice(split).replace(/^\r?\n\r?\n/, '');
  return { status: Number(status), body };
}

export interface PrInfo {
  readonly number: number;
  readonly url: string;
  readonly state: 'OPEN' | 'CLOSED' | 'MERGED';
  readonly isDraft: boolean;
  readonly title: string;
  readonly body: string;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly headRefOid: string;
  readonly mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  /** Set by classic branch protection only; under a ruleset it stays empty (live, 01.12.2026). */
  readonly reviewDecision: '' | 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED';
  /** GitHub's own verdict on merging: CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, UNKNOWN, ... */
  readonly mergeStateStatus: string;
  /** Open review requests: users (login) or teams (slug, name). */
  readonly reviewRequests: readonly { readonly login?: string; readonly slug?: string; readonly name?: string }[];
  /** The latest review of each reviewer. */
  readonly latestReviews: readonly { readonly state: string; readonly author?: { readonly login?: string } }[];
  readonly mergeCommit: { readonly oid: string } | null;
}

const PR_FIELDS =
  'number,url,state,isDraft,title,body,baseRefName,headRefName,headRefOid,mergeable,reviewDecision,mergeStateStatus,reviewRequests,latestReviews,mergeCommit';

export type TokenSource = () => Promise<string | undefined>;

export class GitHub {
  readonly repo: RepoName;
  readonly #ctx: Ctx;
  readonly #token: TokenSource;
  readonly #actor: (() => Promise<string>) | undefined;

  /**
   * `actor`: the login the core's work shows on GitHub, where the token cannot be asked for it:
   * an app's installation token has no user, and `GET user` answers it 403 (live, 2026-12-18).
   */
  constructor(ctx: Ctx, repo: RepoName, token: TokenSource, actor?: () => Promise<string>) {
    this.#ctx = ctx;
    this.repo = repo;
    this.#token = token;
    this.#actor = actor;
  }

  /** `repos/<owner>/<name>/<rest>` */
  path(rest: string): string {
    return `repos/${this.repo.owner}/${this.repo.name}/${rest}`;
  }

  async #tokenOption(): Promise<{ token?: string }> {
    const token = await this.#token();
    return token === undefined ? {} : { token };
  }

  /**
   * One REST call; returns any HTTP status. A missing answer (network, gh) is a Failure, and so is
   * an answer gh did not hand over: gh ends with 1 on every status from 400 on, which the core
   * reads itself, but an end other than 0 below 400 means gh kept the body back (a raw body with
   * terminal escape sequences since gh 2.97.0, a CI log; live 2026-12-14), and an empty body read
   * as an answer said "there is nothing" where gh said "you get nothing".
   * `allowEscapes`: the body may carry escape sequences, the caller neutralizes them.
   */
  async request<T>(method: string, path: string, body?: unknown, options: { readonly allowEscapes?: boolean } = {}): Promise<ApiResponse<T>> {
    const args = ['api', '-i', '--method', method, path];
    if (options.allowEscapes) args.push('--allow-escape-sequences');
    if (body !== undefined) args.push('--input', '-');
    const result = await this.#ctx.gh.run(args, {
      ...(await this.#tokenOption()),
      ...(body === undefined ? {} : { input: JSON.stringify(body) }),
    });
    if (result.timedOut) throw new Failure(`gh api ${method} ${path}: time limit reached`);
    const shown = /^HTTP\/[0-9.]+ ([0-9]{3})/.exec(result.stdout)?.[1];
    if (result.code !== 0 && (shown === undefined || Number(shown) < 400)) {
      const said = result.stderr.trim().split('\n').slice(-3).join(' ') || '(gh said nothing)';
      throw new Failure(`gh api ${method} ${path}: ${describeEnd(result)}${shown ? ` after HTTP ${shown}` : ''}: ${said}`);
    }
    const { status, body: text } = parseIncluded(result.stdout);
    let data: unknown = text;
    if (text.trim() !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        data = text; // logs and other plain-text answers
      }
    }
    return { status, data: data as T };
  }

  /** A REST call that must answer with one of `expected`; anything else is a Failure. */
  async call<T>(method: string, path: string, body?: unknown, expected: readonly number[] = [200]): Promise<T> {
    const r = await this.request<T>(method, path, body);
    if (!expected.includes(r.status)) throw new Failure(`GitHub ${method} ${path}: HTTP ${r.status}${errorMessage(r.data)}`);
    return r.data;
  }

  /** All items of a paged list; `key` names the array when the answer is an object. */
  async all<T>(path: string, key?: string): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= 50; page += 1) {
      const sep = path.includes('?') ? '&' : '?';
      const data = await this.call<unknown>('GET', `${path}${sep}per_page=100&page=${page}`);
      const list = (key ? (data as Record<string, unknown>)[key] : data) as T[] | undefined;
      if (!Array.isArray(list)) throw new Failure(`GitHub GET ${path}: expected a list`);
      items.push(...list);
      if (list.length < 100) return items;
    }
    throw new Failure(`GitHub GET ${path}: more than 5000 items`);
  }

  /**
   * The login the core acts as on GitHub (EGON_PR_AUTHOR for `pr`): the person's, asked of GitHub,
   * or as the app `<slug>[bot]`, which is the `user.login` of a pull request the app opens.
   */
  async login(): Promise<string> {
    if (this.#actor) return this.#actor();
    return (await this.call<{ login: string }>('GET', 'user')).login;
  }

  async pr(number: number): Promise<PrInfo> {
    const out = await this.#ctx.gh.out(
      ['pr', 'view', String(number), '--repo', `${this.repo.owner}/${this.repo.name}`, '--json', PR_FIELDS],
      await this.#tokenOption(),
    );
    const pr = JSON.parse(out) as Partial<PrInfo>;
    return { ...pr, mergeStateStatus: pr.mergeStateStatus ?? '', reviewRequests: pr.reviewRequests ?? [], latestReviews: pr.latestReviews ?? [] } as PrInfo;
  }

  /** Asks reviewers again, e.g. after a push dismissed their approval. */
  async requestReviewers(number: number, reviewers: readonly string[]): Promise<void> {
    await this.call('POST', this.path(`pulls/${number}/requested_reviewers`), { reviewers }, [201]);
  }

  /** The only merge there is (ADR-006 §2.1): squash, bound to the checked head, own message. */
  async squashMerge(number: number, headSha: string, subject: string, body: string): Promise<void> {
    await this.#ctx.gh.out(
      [
        'pr',
        'merge',
        String(number),
        '--repo',
        `${this.repo.owner}/${this.repo.name}`,
        '--squash',
        '--match-head-commit',
        headSha,
        '--subject',
        subject,
        '--body-file',
        '-',
      ],
      { ...(await this.#tokenOption()), input: body },
    );
  }

  /**
   * Environment for `git push` and `git fetch` with this identity. The Git wrapper always asks
   * gh for github.com; with the app, GH_TOKEN makes gh hand over the installation token.
   * Empty for the user's login (gh's own).
   */
  async gitEnv(): Promise<Record<string, string>> {
    const token = await this.#token();
    return token === undefined ? {} : { GH_TOKEN: token };
  }
}

/** GitHub's `message` of an answer, with a blank before it, or nothing: for an error's text. */
export function errorMessage(data: unknown): string {
  return typeof data === 'object' && data !== null && 'message' in data ? ` ${String((data as { message: unknown }).message)}` : '';
}
