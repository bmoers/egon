// A pull request a person asked for (ADR-006 §2.6): a branch from origin/<base> with exactly the
// given changes, pushed and opened; a person merges it, never egon. `egon update` raises the pin
// with it, `egon ready` moves an FR to ready/ (ADR-003 §2.3). The worktree and the local branch
// are egon's own and go again; a branch of that name on origin is never forced.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import type { Repo } from '../repo.ts';

export interface Proposal {
  readonly branch: string;
  /** Repository-relative path to its new content, or null to remove the file. */
  readonly changes: ReadonlyMap<string, string | null>;
  /** Commit message and PR title, a Conventional Commit. */
  readonly title: string;
  readonly body: string;
}

export interface Proposed {
  readonly url: string;
  /** The PR was open already; nothing was pushed. */
  readonly existed: boolean;
}

/** The URL of the open pull request from `branch`, if there is one. */
export async function openPull(gh: GitHub, branch: string): Promise<string | undefined> {
  const open = await gh.call<{ number: number; html_url: string }[]>('GET', gh.path(`pulls?state=open&head=${encodeURIComponent(`${gh.repo.owner}:${branch}`)}`));
  return open[0]?.html_url;
}

export async function propose(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, p: Proposal): Promise<Proposed> {
  const url = await openPull(gh, p.branch);
  if (url) return { url, existed: true };

  const tree = join(repo.worktreesDir, p.branch.replaceAll('/', '-'));
  // -b, not -B: a local branch of that name is someone's, never reset.
  await ctx.git.out(['worktree', 'add', '--quiet', '-b', p.branch, tree, `origin/${profile.base}`], { cwd: repo.main });
  try {
    for (const [path, content] of p.changes) {
      if (content === null) {
        await ctx.git.out(['rm', '--quiet', '--', path], { cwd: tree });
      } else {
        mkdirSync(dirname(join(tree, path)), { recursive: true });
        writeFileSync(join(tree, path), content);
        await ctx.git.out(['add', '--', path], { cwd: tree });
      }
    }
    await ctx.git.out(['commit', '--quiet', '--no-verify', '-m', p.title], { cwd: tree });
    const pushed = await ctx.git.run(['push', '--quiet', '--no-follow-tags', 'origin', `HEAD:refs/heads/${p.branch}`], { cwd: tree, env: await gh.gitEnv(), timeoutMs: 300_000 });
    if (pushed.code !== 0) throw new Failure(`push of ${p.branch} failed: ${pushed.stderr.trim()}`);
  } finally {
    await ctx.git.run(['worktree', 'remove', '--force', tree], { cwd: repo.main });
    await ctx.git.run(['branch', '-D', p.branch], { cwd: repo.main });
  }
  return { url: await createPull(gh, profile, p), existed: false };
}

/** Opens the pull request from `p.branch`, which is on origin already; its URL. */
export async function createPull(gh: GitHub, profile: Profile, p: Pick<Proposal, 'branch' | 'title' | 'body'>): Promise<string> {
  const created = await gh.request<{ number: number; html_url: string }>('POST', gh.path('pulls'), { title: p.title, head: p.branch, base: profile.base, body: p.body });
  if (created.status !== 201) throw new Failure(`creating the PR for ${p.branch}: HTTP ${created.status}`);
  return created.data.html_url;
}
