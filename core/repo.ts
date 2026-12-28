// Where things are in the repository the core works on, and reading files at a ref.
// The core reads the profile and FRs from origin/<base>, never from the working tree or an
// FR branch (ADR-003 §2.2, ADR-004 §2.6).
import { basename, dirname, join } from 'node:path';
import type { Ctx } from './context.ts';
import { Failure, runIt, UsageError } from './errors.ts';
import { parseProfile, parseProfileForPin, PROFILE_PATH, type Profile } from './profile.ts';

export interface Repo {
  /** Top of the worktree the command runs in. */
  readonly top: string;
  /** The git common dir, shared by all worktrees. */
  readonly commonDir: string;
  /** The main checkout: the directory holding the common .git. */
  readonly main: string;
  /** Run state of egon (ADR-001 §2); inside a session the core's, which the session only reads. */
  readonly stateDir: string;
  /** Worktrees of egon (not under .claude/worktrees/, which Claude Code cleans up). */
  readonly worktreesDir: string;
}

export async function locateRepo(ctx: Ctx, cwd: string = ctx.config.cwd): Promise<Repo> {
  const result = await ctx.git.run(
    ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'],
    { cwd },
  );
  if (result.code !== 0) throw new UsageError(`not inside a git repository: ${cwd}`);
  const [commonDir = '', top = ''] = result.stdout.trim().split('\n');
  if (basename(commonDir) !== '.git') {
    throw new UsageError(`a bare repository is not supported: ${commonDir}`);
  }
  const main = dirname(commonDir);
  // The core's git runs without the global config; author and committer of its own commits are
  // the person's, read once from their settings for the main checkout.
  const name = await ctx.git.userConfig('user.name', main);
  const email = await ctx.git.userConfig('user.email', main);
  if (name !== '' && email !== '') ctx.git.setIdentity({ name, email });
  // The one setting carried over: the person's ignore patterns (macOS leaves .DS_Store files
  // in worktrees). It changes what counts as untracked, never what is pushed or fetched.
  const excludes = await ctx.git.userConfig('core.excludesFile', main, 'path');
  if (excludes !== '') ctx.git.addConfig('core.excludesFile', excludes);
  return {
    top,
    commonDir,
    main,
    // Inside a session (ADR-010 §2.4): git in the session's clone, the run state the core's.
    stateDir: ctx.config.coreState !== '' ? ctx.config.coreState : join(commonDir, 'egon'),
    worktreesDir: join(main, '.egon', 'worktrees'),
  };
}

/** Brings origin's branches up to date; prunes branches deleted there. */
export async function fetchOrigin(ctx: Ctx, repo: Repo, env: Readonly<Record<string, string>> = {}): Promise<void> {
  // Inside a session origin is the core's repository, whose own branches are not GitHub's: the
  // core brought the clone up to date before the session started (work.ts).
  if (ctx.config.work !== '') return;
  // Only origin, only branches: no tags (a person's fetch.pruneTags or fetch.all never applies).
  const result = await ctx.git.run(['fetch', '--quiet', '--prune', '--no-tags', 'origin'], {
    cwd: repo.main,
    env,
    timeoutMs: 120_000,
  });
  if (result.code !== 0) throw new Failure(`git fetch origin failed: ${result.stderr.trim()}`);
}

/**
 * The person's checkout follows the base after a merge, where that is safe: on the base branch,
 * no uncommitted change to a tracked file, and a fast-forward. git itself refuses to overwrite
 * an untracked file. Returns why it stayed, or undefined when it followed (Boris, 2026-12-02:
 * new FRs start from origin/<base> anyway, but the person's main stood still behind it).
 */
export async function followBase(ctx: Ctx, repo: Repo, base: string): Promise<string | undefined> {
  const branch = await ctx.git.out(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo.main });
  if (branch !== base) return `the checkout is on ${branch}, not on ${base}`;
  const changed = await ctx.git.out(['status', '--porcelain=v1', '--untracked-files=no'], { cwd: repo.main });
  if (changed !== '') return 'the checkout has uncommitted changes';
  const merged = await ctx.git.run(['merge', '--ff-only', '--quiet', `origin/${base}`], { cwd: repo.main });
  if (merged.code !== 0) return `no fast-forward to origin/${base}: ${merged.stderr.trim().split('\n')[0] ?? ''}`;
  return undefined;
}

/**
 * The paths, out of these, that `ref` changed since this checkout's commit branched from it: a
 * proposal of this checkout's version of them would undo what the base has since (as egon specs
 * refuses a spec, ADR-011 §2.6). A change only this checkout made, committed or not, is none.
 */
export async function changedOnBaseSince(ctx: Ctx, cwd: string, ref: string, paths: Iterable<string>): Promise<string[]> {
  const fork = (await ctx.git.run(['merge-base', 'HEAD', ref], { cwd })).stdout.trim();
  const blob = async (commit: string, path: string) => (await ctx.git.run(['rev-parse', '--verify', '--quiet', `${commit}:${path}`], { cwd })).stdout.trim();
  const changed: string[] = [];
  for (const path of paths) {
    // Without a common commit, every path the base has counts.
    if (fork === '' ? (await blob(ref, path)) !== '' : (await blob(fork, path)) !== (await blob(ref, path))) changed.push(path);
  }
  return changed;
}

/** The branch origin's HEAD points to, asked from origin itself. */
export async function originDefaultBranch(ctx: Ctx, repo: Repo): Promise<string> {
  const out = await ctx.git.out(['ls-remote', '--symref', 'origin', 'HEAD'], {
    cwd: repo.main,
    timeoutMs: 60_000,
  });
  const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(out)?.[1];
  if (!branch) throw new Failure('origin does not say which branch its HEAD points to');
  return branch;
}

/**
 * Reads files at refs in one git process. Keys are `<ref>:<path>`; a missing file maps to
 * undefined.
 */
export async function readBlobs(
  ctx: Ctx,
  repo: Repo,
  specs: readonly string[],
): Promise<Map<string, Buffer | undefined>> {
  const found = new Map<string, Buffer | undefined>();
  if (specs.length === 0) return found;
  for (const spec of specs) {
    if (spec.includes('\n')) throw new Failure(`invalid object name: ${JSON.stringify(spec)}`);
  }
  const out = await ctx.git.bytes(['cat-file', '--batch'], {
    cwd: repo.main,
    input: `${specs.join('\n')}\n`,
  });
  let offset = 0;
  for (const spec of specs) {
    const end = out.indexOf(0x0a, offset);
    if (end === -1) throw new Failure('git cat-file --batch: output ended early');
    const header = out.subarray(offset, end).toString('utf8');
    offset = end + 1;
    if (header.endsWith(' missing') || header.endsWith(' ambiguous')) {
      found.set(spec, undefined);
      continue;
    }
    const match = /^[0-9a-f]+ (\w+) ([0-9]+)$/.exec(header);
    if (!match) throw new Failure(`git cat-file --batch: unexpected header '${header}'`);
    const size = Number(match[2]);
    found.set(spec, match[1] === 'blob' ? Buffer.from(out.subarray(offset, offset + size)) : undefined);
    offset += size + 1; // content and its trailing newline
  }
  return found;
}

export async function readAtRef(
  ctx: Ctx,
  repo: Repo,
  ref: string,
  path: string,
): Promise<Buffer | undefined> {
  return (await readBlobs(ctx, repo, [`${ref}:${path}`])).get(`${ref}:${path}`);
}

export interface BaseProfile {
  readonly profile: Profile;
  /** The ref everything is read from: `origin/<base>`. */
  readonly ref: string;
  /** With `forPin`: what this release could not read; the profile then holds base and identity only. */
  readonly unread?: string;
}

async function profileAt(ctx: Ctx, repo: Repo, branch: string, forPin = false): Promise<{ profile: Profile; unread?: string }> {
  const bytes = await readAtRef(ctx, repo, `origin/${branch}`, PROFILE_PATH);
  if (!bytes) {
    throw new UsageError(`no ${PROFILE_PATH} on origin/${branch}`, runIt('Create one from the template with the setup skill:', '/egon:setup', 'In Claude Code, in this repository:'));
  }
  const source = `origin/${branch}:${PROFILE_PATH}`;
  return forPin ? parseProfileForPin(bytes.toString('utf8'), source) : { profile: parseProfile(bytes.toString('utf8'), source) };
}

/**
 * Reads the profile from origin's default branch; if it names another base, from that
 * branch, which must name itself (otherwise two branches disagree about the base). `forPin`:
 * as far as a release needs it to reach another one (profile.ts, parseProfileForPin). `base`: the
 * branch to read it from, as last fetched, where origin cannot be asked for its default branch.
 */
export async function loadBaseProfile(ctx: Ctx, repo: Repo, options: { readonly forPin?: boolean; readonly base?: string } = {}): Promise<BaseProfile> {
  const forPin = options.forPin === true;
  // Inside a session the core names the base: origin's HEAD would be the core's checkout.
  const known = ctx.config.base !== '' ? ctx.config.base : options.base;
  if (known !== undefined) {
    const at = await profileAt(ctx, repo, known, forPin);
    return { ...at, ref: `origin/${known}` };
  }
  const head = await originDefaultBranch(ctx, repo);
  let at = await profileAt(ctx, repo, head, forPin);
  if (at.profile.base !== head) {
    const named = at.profile.base;
    at = await profileAt(ctx, repo, named, forPin);
    if (at.profile.base !== named) {
      throw new UsageError(
        `the profile on origin/${head} names base '${named}', but the profile there names '${at.profile.base}'`,
      );
    }
  }
  return { ...at, ref: `origin/${at.profile.base}` };
}

/** Branches `fr/<id>` that exist on origin right now (the reservations, ADR-002 §2.3). */
export async function remoteFrBranches(ctx: Ctx, repo: Repo): Promise<Set<string>> {
  const out = await ctx.git.out(['ls-remote', '--heads', 'origin', 'refs/heads/fr/*'], {
    cwd: repo.main,
    timeoutMs: 60_000,
  });
  const ids = new Set<string>();
  for (const line of out.split('\n')) {
    const id = /\trefs\/heads\/fr\/([0-9]{4})$/.exec(line)?.[1];
    if (id) ids.add(id);
  }
  return ids;
}
