// All FRs of the repository at one ref, with every problem found, per file and across files.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { Refused } from './errors.ts';
import { join } from 'node:path';
import type { Ctx } from './context.ts';
import { checkFr, FR_FILE_NAME, newSpecsOf, readFr, requirementsOf, STATUSES, type Fr } from './fr.ts';
import type { Profile } from './profile.ts';
import { readBlobs, type Repo } from './repo.ts';
import { capabilityOf, parseSpec, specEdits } from './specs.ts';
import { folderOf, SCREENS, screensProblems, SYSTEM } from './design.ts';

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

/** The FR files under the features path of this checkout, drafts not yet committed included. */
export function localFrPaths(repo: Repo, features: string): string[] {
  const root = join(repo.main, features);
  if (!existsSync(root)) return [];
  return (readdirSync(root, { recursive: true, encoding: 'utf8' }) as string[])
    .map((path) => `${features}/${path.split('\\').join('/')}`)
    .filter((path) => FR_FILE_NAME.test(path.split('/').pop() ?? ''));
}

/** Files and directories of the repository at a ref, for checks of `touches` and the specs. */
export interface RepoTree {
  readonly ref: string;
  readonly files: ReadonlySet<string>;
  readonly dirs: ReadonlySet<string>;
  /** The specs at the ref, capability → text (ADR-011); absent where they were not read. */
  readonly specs?: ReadonlyMap<string, string>;
}

/** The tree at `ref`; with `specs` (the profile's `paths.specs`), the text of every spec too. */
export async function loadTree(ctx: Ctx, repo: Repo, ref: string, specs?: string): Promise<RepoTree> {
  const out = await ctx.git.out(['ls-tree', '-r', '-t', '-z', ref], { cwd: repo.main });
  const files = new Set<string>();
  const dirs = new Set<string>();
  for (const entry of out.split('\0')) {
    const match = /^[0-7]+ (\w+) [0-9a-f]+\t(.+)$/s.exec(entry);
    if (!match) continue;
    if (match[1] === 'tree') dirs.add(match[2] ?? '');
    else files.add(match[2] ?? '');
  }
  if (specs === undefined || specs === 'off') return { ref, files, dirs };
  const paths = [...files].filter((f) => capabilityOf(specs, f) !== undefined);
  const blobs = await readBlobs(ctx, repo, paths.map((p) => `${ref}:${p}`));
  const texts = new Map<string, string>();
  for (const path of paths) {
    const bytes = blobs.get(`${ref}:${path}`);
    if (bytes) texts.set(capabilityOf(specs, path) ?? '', bytes.toString('utf8'));
  }
  return { ref, files, dirs, specs: texts };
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

/**
 * The lines `Spec:` against the specs on the base and what the FRs in `depends_on` do to them
 * first (ADR-011 §2.2): `new` for a capability without a spec, `added` for a requirement it does
 * not have, `changed` and `removed` for one it has. Only for FRs still to be built.
 */
function specsAgainstTree(fr: Fr, byId: ReadonlyMap<string, readonly Fr[]>, specs: ReadonlyMap<string, string>, ref: string): string[] {
  if (fr.status !== 'draft' && fr.status !== 'ready') return [];
  const edits = specEdits(requirementsOf(fr));
  if (edits.length === 0) return [];
  // Capability → its requirement names, on the base, then after each dependency still to come.
  const known = new Map<string, Set<string>>();
  const unreadable = new Map<string, readonly string[]>();
  for (const [capability, text] of specs) {
    const read = parseSpec(text, capability);
    if (read.doc) known.set(capability, new Set(read.doc.requirements.map((r) => r.name.trim().toLowerCase())));
    else unreadable.set(capability, read.problems);
  }
  const order: Fr[] = [];
  const seen = new Set<string>([fr.id]);
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const dep = byId.get(id)?.find((d) => d.status === 'draft' || d.status === 'ready');
    if (!dep) return;
    dep.meta.dependsOn.forEach(visit);
    order.push(dep);
  };
  fr.meta.dependsOn.forEach(visit);
  const apply = (e: { capability: string; change: string; requirement: { name: string } }) => {
    const names = known.get(e.capability) ?? new Set<string>();
    const name = e.requirement.name.trim().toLowerCase();
    if (e.change === 'removed') names.delete(name);
    else names.add(name);
    known.set(e.capability, names);
  };
  for (const dep of order) specEdits(requirementsOf(dep)).forEach(apply);

  const problems: string[] = [];
  const where = (id: string, line: number) => `${fr.path}:${line}: ${id}`;
  const before = new Set(known.keys());
  for (const e of edits) {
    const { id, line, name } = e.requirement;
    const has = known.get(e.capability)?.has(name.trim().toLowerCase()) ?? false;
    const broken = unreadable.get(e.capability);
    if (broken) {
      problems.push(`${where(id, line)}: the core cannot read the spec of '${e.capability}' on ${ref} (${broken.join('; ')}); a person corrects it first`);
    } else if (e.change === 'new' && before.has(e.capability)) {
      problems.push(`${where(id, line)}: '${e.capability}' already has a spec on ${ref}, or gets one from depends_on; it is not new: say added, changed or removed`);
    } else if ((e.change === 'added' || e.change === 'new') && has) {
      problems.push(`${where(id, line)}: '${e.capability}' already has the requirement '${name}'; say changed, or give it another name`);
    } else if ((e.change === 'changed' || e.change === 'removed') && !has) {
      problems.push(`${where(id, line)}: '${e.capability}' has no requirement '${name}' on ${ref}, nor from depends_on; ${e.change} names one it has`);
    }
    apply(e);
  }
  // A purpose in `## New specs` is for a spec the FR starts; one that exists keeps its own.
  for (const s of newSpecsOf(fr)) {
    if (before.has(s.capability)) {
      problems.push(`${fr.path}:${s.line}: '${s.capability}' already has a spec on ${ref}, or gets one from depends_on; its purpose is that spec's, so leave it out of ## New specs`);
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
  if (tree?.specs && profile.paths.specs !== 'off') {
    for (const fr of frs) add(fr.path, specsAgainstTree(fr, byId, tree.specs, tree.ref));
  }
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

/** Reads and checks every FR at `ref` (normally origin/<base>), the screens of those in ready/ too. */
export async function loadFrSet(ctx: Ctx, repo: Repo, ref: string, profile: Profile): Promise<FrSet> {
  const [files, tree] = await Promise.all([
    loadFrFiles(ctx, repo, ref, profile.paths.features),
    loadTree(ctx, repo, ref, profile.paths.specs),
  ]);
  const set = buildFrSet(files, profile, tree);
  return withDesign(set, profile, await loadDesignFiles(ctx, repo, ref, profile, designIds(set, ['ready'])), ref, ['ready']);
}

/** The FRs with `design: true` in these statuses. */
export function designIds(set: FrSet, statuses: readonly string[]): string[] {
  return set.frs.filter((fr) => fr.meta.design === 'true' && statuses.includes(fr.status)).map((fr) => fr.id);
}

/**
 * The files of the design system and of the screens of these FRs at `ref` (`system`: of the
 * system alone), path → bytes: only those folders, so that a look of the run reads no image it
 * does not check.
 */
export async function loadDesignFiles(ctx: Ctx, repo: Repo, ref: string, profile: Profile, ids: readonly string[] | 'system'): Promise<Map<string, Buffer>> {
  const design = profile.paths.design;
  const files = new Map<string, Buffer>();
  if (design === 'off' || ids === undefined || (ids !== 'system' && ids.length === 0)) return files;
  const folders = [`${design}/${SYSTEM}`, ...(ids === 'system' ? [] : ids.map((id) => `${design}/${SCREENS}/${id}`))];
  const out = await ctx.git.out(['ls-tree', '-r', '-z', '--name-only', ref, '--', ...folders], { cwd: repo.main });
  const paths = out.split('\0').filter((p) => p !== '');
  const blobs = await readBlobs(ctx, repo, paths.map((p) => `${ref}:${p}`));
  for (const path of paths) {
    const bytes = blobs.get(`${ref}:${path}`);
    if (bytes) files.set(path, bytes);
  }
  return files;
}

/**
 * The set with the problems of the screens of its FRs with `design: true` in these statuses
 * (ADR-007 §2.3), checked against `files`, the design's files as they lie (`where` names them).
 */
export function withDesign(set: FrSet, profile: Profile, files: ReadonlyMap<string, Buffer>, where: string, statuses: readonly string[]): FrSet {
  const design = profile.paths.design;
  if (design === 'off') return set;
  const problems = new Map(set.problems);
  const system = folderOf(files, design, SYSTEM);
  for (const fr of set.frs) {
    if (fr.meta.design !== 'true' || !statuses.includes(fr.status)) continue;
    const scenarios = new Set(requirementsOf(fr).flatMap((r) => r.scenarios.map((s) => s.id)));
    const folder = `${design}/${SCREENS}/${fr.id}`;
    const found = screensProblems(`${folder} (${where})`, fr.id, folderOf(files, design, `${SCREENS}/${fr.id}`), system, scenarios, profile.design);
    if (found.length > 0) problems.set(fr.path, [...(problems.get(fr.path) ?? []), ...found.map((p) => `${fr.path}: ${p}`)]);
  }
  return { frs: set.frs, problems };
}

/**
 * The design's files of this checkout for an FR: `<design>/system/` and `<design>/screens/<id>/`
 * (`id` undefined: the system alone), path → bytes. Listed by git, so what it ignores stays out
 * (`.DS_Store`, which macOS leaves where a person looks at the images); no dotfile, and no link
 * on the way, which could carry a file from outside the checkout along.
 */
export async function checkoutDesignFiles(ctx: Ctx, main: string, design: string, id?: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  if (design === 'off') return files;
  const folders = [`${design}/${SYSTEM}`, ...(id === undefined ? [] : [`${design}/${SCREENS}/${id}`])].filter((f) => existsSync(join(main, f)));
  if (folders.length === 0) return files;
  const out = await ctx.git.out(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...folders], { cwd: main });
  for (const path of [...new Set(out.split('\0').filter((p) => p !== ''))].sort()) {
    const parts = path.split('/');
    if (parts.some((p) => p.startsWith('.'))) continue;
    // Deleted in this checkout, still in its index: not a file of it any more.
    if (!lstatSync(join(main, path), { throwIfNoEntry: false })) continue;
    if (parts.some((_, i) => lstatSync(join(main, ...parts.slice(0, i + 1))).isSymbolicLink())) {
      throw new Refused(`${path} is a link, or is below one: the design takes only the checkout's own folders and files`);
    }
    files.set(path, readFileSync(join(main, path)));
  }
  return files;
}

/** The design's files at the base with this checkout's for the FR over them: as they will lie once its pull request is merged. */
export async function designAsItWillLie(ctx: Ctx, repo: Repo, ref: string, profile: Profile, id: string, tree: string = repo.main): Promise<Map<string, Buffer>> {
  const files = await loadDesignFiles(ctx, repo, ref, profile, [id]);
  const design = profile.paths.design;
  // This checkout's screens of the FR replace the base's whole: a file it removed is gone.
  for (const path of [...files.keys()]) if (path.startsWith(`${design}/${SCREENS}/${id}/`)) files.delete(path);
  for (const [path, bytes] of await checkoutDesignFiles(ctx, tree, design, id)) files.set(path, bytes);
  return files;
}
