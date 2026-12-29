// A pull request a person asked for (ADR-006 §2.6): a branch from origin/<base> with exactly the
// given changes, pushed and opened; a person merges it, never egon. `egon update` raises the pin
// with it, `egon ready` moves an FR to ready/ (ADR-003 §2.3). The worktree and the local branch
// are egon's own and go again; a branch of that name on origin is never forced.
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import type { Repo } from '../repo.ts';
import { stageExact } from './files.ts';

export interface Proposal {
  readonly branch: string;
  /** Repository-relative path to its new content (text, or bytes for an image), or null to remove the file. */
  readonly changes: ReadonlyMap<string, string | Buffer | null>;
  /** Commit message and PR title, a Conventional Commit. */
  readonly title: string;
  readonly body: string;
}

export interface Proposed {
  readonly url: string;
  readonly number: number;
  /** The PR was open already; nothing was pushed. */
  readonly existed: boolean;
}

/** The URL of the open pull request from `branch`, if there is one. */
export async function openPull(gh: GitHub, branch: string): Promise<string | undefined> {
  return (await openPullOf(gh, branch))?.url;
}

async function openPullOf(gh: GitHub, branch: string): Promise<{ url: string; number: number } | undefined> {
  const open = await gh.call<{ number: number; html_url: string }[]>('GET', gh.path(`pulls?state=open&head=${encodeURIComponent(`${gh.repo.owner}:${branch}`)}`));
  return open[0] && { url: open[0].html_url, number: open[0].number };
}

export async function propose(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, p: Proposal): Promise<Proposed> {
  const open = await openPullOf(gh, p.branch);
  if (open) return { ...open, existed: true };

  const tree = join(repo.worktreesDir, p.branch.replaceAll('/', '-'));
  // -b, not -B: a local branch of that name is someone's, never reset.
  await ctx.git.out(['worktree', 'add', '--quiet', '-b', p.branch, tree, `origin/${profile.base}`], { cwd: repo.main });
  try {
    // Through git's index, never through the file system: a link the base holds at that path
    // or above it would carry the write outside the worktree.
    for (const [path, content] of p.changes) {
      if (content === null) await ctx.git.out(['rm', '--quiet', '--', path], { cwd: tree });
      else await stageExact(ctx, tree, path, Buffer.from(content));
    }
    await ctx.git.out(['commit', '--quiet', '--no-verify', '-m', p.title], { cwd: tree });
    const pushed = await ctx.git.run(['push', '--quiet', '--no-follow-tags', 'origin', `HEAD:refs/heads/${p.branch}`], { cwd: tree, env: await gh.gitEnv(), timeoutMs: 300_000 });
    if (pushed.code !== 0) throw new Failure(`push of ${p.branch} failed: ${pushed.stderr.trim()}`);
  } finally {
    await ctx.git.run(['worktree', 'remove', '--force', tree], { cwd: repo.main });
    await ctx.git.run(['branch', '-D', p.branch], { cwd: repo.main });
  }
  return { ...(await createPull(gh, profile, p)), existed: false };
}

/**
 * The branch for a pull request named `name`: `name`, or the next `-<n>` while an earlier one is
 * still on origin, merged or closed (egon.works, 2026-12-10: GitHub kept a merged branch, and a
 * push to its name was refused). egon never moves a branch it did not just make. One with an
 * open pull request is taken, and propose names that pull request.
 */
export async function freeBranch(ctx: Ctx, repo: Repo, gh: GitHub, name: string): Promise<string> {
  const out = await ctx.git.out(['ls-remote', '--heads', 'origin', `refs/heads/${name}`, `refs/heads/${name}-*`], { cwd: repo.main, timeoutMs: 60_000 });
  const taken = new Set<string>();
  for (const line of out.split('\n')) {
    const branch = /\trefs\/heads\/(.+)$/.exec(line)?.[1];
    if (branch === name || (branch && new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[0-9]+$`).test(branch))) taken.add(branch);
  }
  for (const branch of taken) if (await openPull(gh, branch)) return branch;
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name}-${n}`)) return `${name}-${n}`;
}

/** Opens the pull request from `p.branch`, which is on origin already; its URL and number. */
export async function createPull(gh: GitHub, profile: Profile, p: Pick<Proposal, 'branch' | 'title' | 'body'>): Promise<{ url: string; number: number }> {
  const created = await gh.request<{ number: number; html_url: string }>('POST', gh.path('pulls'), { title: p.title, head: p.branch, base: profile.base, body: p.body });
  if (created.status !== 201) throw new Failure(`creating the PR for ${p.branch}: HTTP ${created.status}`);
  return { url: created.data.html_url, number: created.data.number };
}
