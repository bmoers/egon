// egon validate [<id> | <path>] [--json]
//
// Without an argument: every FR on origin/<base>. With an ID: that FR there. With a path to a
// local file: that file as it is in the working tree, checked together with the FRs on the
// base (IDs, depends_on); the profile path checks a local profile. Read-only.
import { readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { frIdArg, parse } from '../args.ts';
import type { Command } from '../cli.ts';
import type { Ctx } from '../context.ts';
import { EgonError, EXIT, UsageError } from '../errors.ts';
import { parseProfile, PROFILE_PATH } from '../profile.ts';
import { fetchOrigin, loadBaseProfile, locateRepo } from '../repo.ts';
import { buildFrSet, designAsItWillLie, loadFrFiles, loadFrSet, loadTree, withDesign } from '../store.ts';

function report(ctx: Ctx, problems: ReadonlyMap<string, readonly string[]>, checked: number, json: boolean) {
  const count = [...problems.values()].reduce((n, list) => n + list.length, 0);
  if (json) {
    ctx.out.print(JSON.stringify({ checked, problems: Object.fromEntries(problems) }, null, 2));
  } else {
    for (const list of problems.values()) for (const line of list) ctx.out.print(line);
    ctx.out.print(`${checked} file(s) checked, ${count} problem(s)`);
  }
  return count === 0 ? EXIT.ok : EXIT.refused;
}

export const validate: Command = {
  name: 'validate',
  usage: 'validate [<id>|<path>] [--json]',
  summary: 'check FR files (and a local profile) against ADR-003',
  writes: false,
  async run(ctx, args) {
    const { flags, positionals } = parse('validate', args, { json: { type: 'boolean' } }, { min: 0, max: 1 });
    const json = flags['json'] === true;
    const target = positionals[0];
    const repo = await locateRepo(ctx);

    const isPath = target !== undefined && (target.includes('/') || target.endsWith('.md'));
    // git reports resolved paths (/private/var/… on macOS), so resolve the cwd the same way.
    const local = isPath ? relative(repo.top, resolve(realpathSync(ctx.config.cwd), target)) : undefined;
    if (local !== undefined && (local.startsWith('..') || isAbsolute(local))) {
      throw new UsageError(`${target} is outside the repository`);
    }

    if (local === PROFILE_PATH) {
      try {
        parseProfile(readFileSync(resolve(repo.top, local), 'utf8'), local);
      } catch (error) {
        if (!(error instanceof EgonError) || error.exitCode !== EXIT.usage) throw error;
        return report(ctx, new Map([[local, error.message.split('\n')]]), 1, json);
      }
      return report(ctx, new Map(), 1, json);
    }

    await fetchOrigin(ctx, repo);
    const { profile, ref } = await loadBaseProfile(ctx, repo);

    if (local !== undefined) {
      const files = await loadFrFiles(ctx, repo, ref, profile.paths.features);
      // The local file replaces its version on the base; an FR it moved away is dropped too.
      const bytes = readFileSync(resolve(repo.top, local));
      const name = local.split('/').pop() ?? '';
      for (const path of files.keys()) if (path.split('/').pop() === name) files.delete(path);
      files.set(local, bytes);
      let set = buildFrSet(files, profile, await loadTree(ctx, repo, ref, profile.paths.specs));
      // Its screens as this checkout has them, over the base's design (ADR-007 §2.3).
      const fr = set.frs.find((f) => f.path === local);
      if (fr?.meta.design === 'true') set = withDesign(set, profile, await designAsItWillLie(ctx, repo, ref, profile, fr.id, repo.top), 'this checkout', [fr.status]);
      const own = set.problems.get(local);
      return report(ctx, new Map(own ? [[local, own]] : []), 1, json);
    }

    const set = await loadFrSet(ctx, repo, ref, profile);
    if (target === undefined) return report(ctx, set.problems, set.frs.length, json);

    const id = frIdArg(target);
    const matches = set.frs.filter((fr) => fr.id === id);
    if (matches.length === 0) throw new UsageError(`no FR ${id} on ${ref}`);
    const problems = new Map<string, readonly string[]>();
    for (const fr of matches) {
      const list = set.problems.get(fr.path);
      if (list) problems.set(fr.path, list);
    }
    return report(ctx, problems, matches.length, json);
  },
};
