// All FRs of the repository at one ref, with every problem found, per file and across files.
import type { Ctx } from './context.ts';
import { checkFr, readFr, STATUSES, type Fr } from './fr.ts';
import type { Profile } from './profile.ts';
import { readBlobs, type Repo } from './repo.ts';

export interface FrSet {
  readonly frs: readonly Fr[];
  /** Problems by repository path. A path without problems has no entry. */
  readonly problems: ReadonlyMap<string, readonly string[]>;
}

/** Paths below the features path that the core treats as FR files or flags as misplaced. */
function candidate(path: string, features: string): boolean {
  const relative = path.slice(features.length + 1);
  const [folder, ...rest] = relative.split('/');
  return STATUSES.some((s) => s === folder) && rest.length > 0 && path.endsWith('.md');
}

/** Files and directories of the repository at a ref, for checks of `touches`. */
export interface RepoTree {
  readonly ref: string;
  readonly files: ReadonlySet<string>;
  readonly dirs: ReadonlySet<string>;
}

export async function loadTree(ctx: Ctx, repo: Repo, ref: string): Promise<RepoTree> {
  const out = await ctx.git.out(['ls-tree', '-r', '-t', '-z', ref], { cwd: repo.main });
  const files = new Set<string>();
  const dirs = new Set<string>();
  for (const entry of out.split('\0')) {
    const match = /^[0-7]+ (\w+) [0-9a-f]+\t(.+)$/s.exec(entry);
    if (!match) continue;
    if (match[1] === 'tree') dirs.add(match[2] ?? '');
    else files.add(match[2] ?? '');
  }
  return { ref, files, dirs };
}

/**
 * A `touches` entry that cannot mean what it says on the base: a directory written without
 * `/` (covers only a file of that name), or a file written with `/` (covers nothing). Only
 * for FRs still to be built; done and blocked FRs were written against an older tree.
 */
function touchesAgainstTree(fr: Fr, tree: RepoTree): string[] {
  if (fr.status !== 'draft' && fr.status !== 'ready') return [];
  const problems: string[] = [];
  for (const entry of fr.meta.touches) {
    if (!entry.endsWith('/') && tree.dirs.has(entry)) {
      problems.push(`${fr.path}: touches entry '${entry}' is a directory on ${tree.ref}; write '${entry}/'`);
    } else if (entry.endsWith('/') && tree.files.has(entry.slice(0, -1))) {
      problems.push(`${fr.path}: touches entry '${entry}' is a file on ${tree.ref}; write '${entry.slice(0, -1)}'`);
    }
  }
  return problems;
}

export async function listFrPaths(ctx: Ctx, repo: Repo, ref: string, features: string): Promise<string[]> {
  const out = await ctx.git.out(['ls-tree', '-r', '-z', '--name-only', ref, '--', `${features}/`], {
    cwd: repo.main,
  });
  return out
    .split('\0')
    .filter((p) => p !== '' && candidate(p, features))
    .sort();
}

/** Checks one set of FR files (path → bytes) as a whole, and against the tree of the base. */
export function buildFrSet(files: ReadonlyMap<string, Buffer>, profile: Profile, tree?: RepoTree): FrSet {
  const problems = new Map<string, string[]>();
  const add = (path: string, list: readonly string[]) => {
    if (list.length > 0) problems.set(path, [...(problems.get(path) ?? []), ...list]);
  };
  const frs: Fr[] = [];
  for (const [path, bytes] of files) {
    const read = readFr(path, bytes, profile.paths.features);
    add(path, read.problems);
    if (read.fr) {
      frs.push(read.fr);
      add(path, checkFr(read.fr, profile));
      if (tree) add(path, touchesAgainstTree(read.fr, tree));
    }
  }

  const byId = new Map<string, Fr[]>();
  for (const fr of frs) byId.set(fr.id, [...(byId.get(fr.id) ?? []), fr]);
  for (const [id, same] of byId) {
    if (same.length > 1) {
      for (const fr of same) {
        const others = same.filter((o) => o !== fr).map((o) => o.path);
        add(fr.path, [`${fr.path}: ID ${id} is also used by ${others.join(', ')}`]);
      }
    }
  }
  for (const fr of frs) {
    for (const dep of fr.meta.dependsOn) {
      if (!byId.has(dep)) add(fr.path, [`${fr.path}: depends_on names ${dep}, which no FR has`]);
    }
    const cause = fr.meta.causedBy;
    if (cause !== undefined && !byId.has(cause)) {
      add(fr.path, [`${fr.path}: caused_by names ${cause}, which no FR has`]);
    }
  }
  frs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.path < b.path ? -1 : 1));
  return { frs, problems };
}

/** The FR files at `ref` (normally origin/<base>), path → bytes. */
export async function loadFrFiles(ctx: Ctx, repo: Repo, ref: string, features: string): Promise<Map<string, Buffer>> {
  const paths = await listFrPaths(ctx, repo, ref, features);
  const blobs = await readBlobs(ctx, repo, paths.map((p) => `${ref}:${p}`));
  const files = new Map<string, Buffer>();
  for (const path of paths) {
    const bytes = blobs.get(`${ref}:${path}`);
    if (bytes) files.set(path, bytes);
  }
  return files;
}

/** Reads and checks every FR at `ref` (normally origin/<base>). */
export async function loadFrSet(ctx: Ctx, repo: Repo, ref: string, profile: Profile): Promise<FrSet> {
  const [files, tree] = await Promise.all([
    loadFrFiles(ctx, repo, ref, profile.paths.features),
    loadTree(ctx, repo, ref),
  ]);
  return buildFrSet(files, profile, tree);
}
