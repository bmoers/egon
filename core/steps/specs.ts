// The specs follow the FR (ADR-011 §2.5): in finalize, the core applies the FR's requirements to
// the specs as they are on the base, word for word, writes the index again, and stages it all
// exactly. Always from the base, so a catch-up or a second finalize gives the same files.
import type { Ctx } from '../context.ts';
import { Refused } from '../errors.ts';
import { newSpecsOf, requirementsOf, specFilePath, type Fr } from '../fr.ts';
import type { Profile } from '../profile.ts';
import { applyEdits, capabilityOf, INDEX_FILE, renderIndex, specEdits } from '../specs.ts';
import { stageExact } from './files.ts';

/** The requirements of an FR cannot be applied to the specs of the base: stop 2 (ADR-011 §2.5). */
export class SpecsNotApplied extends Refused {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`the requirements do not fit the specs on the base: ${problems.join('; ')}`);
    this.problems = problems;
  }
}

/** The text of a file at a commit; undefined where it has none. */
async function textAt(ctx: Ctx, cwd: string, commit: string, path: string): Promise<string | undefined> {
  const r = await ctx.git.run(['show', `${commit}:${path}`], { cwd });
  return r.code === 0 ? r.stdout : undefined;
}

/** What finalize writes for an FR's specs: path → text, or null for a spec that goes. */
export type SpecFiles = ReadonlyMap<string, string | null>;

/**
 * The specs after the FR, from the specs of `base` (ADR-011 §2.5): each named capability's spec
 * (null where it loses its last requirement) and the index of all specs. Reads only; throws
 * SpecsNotApplied when a requirement does not fit, before finalize changes anything.
 */
export async function specsAfter(ctx: Ctx, worktree: string, base: string, profile: Profile, fr: Fr): Promise<SpecFiles> {
  const specs = profile.paths.specs;
  if (specs === 'off') return new Map();
  const edits = specEdits(requirementsOf(fr));
  if (edits.length === 0) return new Map();
  const listed = (await ctx.git.out(['ls-tree', '-r', '-z', '--name-only', base, '--', `${specs}/`], { cwd: worktree }))
    .split('\0')
    .filter((p) => capabilityOf(specs, p) !== undefined);
  const all = new Map<string, string>();
  for (const path of listed) {
    const text = await textAt(ctx, worktree, base, path);
    if (text !== undefined) all.set(capabilityOf(specs, path) ?? '', text);
  }
  const bases = new Map(edits.map((e) => [e.capability, all.get(e.capability)]));
  const purposes = new Map(newSpecsOf(fr).map((s) => [s.capability, s.purpose]));
  const result = applyEdits(bases, edits, { id: fr.id, purposes }, (c) => specFilePath(specs, c));
  if (result.problems.length > 0) throw new SpecsNotApplied(result.problems);
  for (const [path, text] of result.files) {
    const capability = capabilityOf(specs, path) ?? '';
    if (text === null) all.delete(capability);
    else all.set(capability, text);
  }
  return new Map([...result.files, [`${specs}/${INDEX_FILE}`, renderIndex(all)]]);
}

/** Stages the specs exactly, and removes a spec that goes. */
export async function writeSpecs(ctx: Ctx, worktree: string, files: SpecFiles): Promise<void> {
  for (const [path, text] of files) {
    if (text !== null) await stageExact(ctx, worktree, path, Buffer.from(text));
    else if (await ctx.git.ok(['ls-files', '--error-unmatch', '--', path], { cwd: worktree })) {
      await ctx.git.out(['rm', '--quiet', '--', path], { cwd: worktree });
    }
  }
}
