// egon next [--json]
//
// Which FR the core would take next, and why the others are not taken. Read-only.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { queueView } from '../queue.ts';
import { fetchOrigin, loadBaseProfile, locateRepo, remoteFrBranches } from '../repo.ts';
import { loadFrSet } from '../store.ts';

export const next: Command = {
  name: 'next',
  usage: 'next [--json]',
  summary: 'show which FRs can be taken, which wait and which are refused',
  writes: false,
  async run(ctx, args) {
    const { flags } = parse('next', args, { json: { type: 'boolean' } }, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    await fetchOrigin(ctx, repo);
    const { profile, ref } = await loadBaseProfile(ctx, repo);
    const set = await loadFrSet(ctx, repo, ref, profile);
    const view = queueView(set, await remoteFrBranches(ctx, repo));

    if (flags['json'] === true) {
      ctx.out.print(JSON.stringify(view, null, 2));
      return EXIT.ok;
    }
    const lines: string[] = [`from ${ref}`];
    if (view.inProgress.length > 0) {
      lines.push(`in progress: ${view.inProgress.join(', ')} (nothing else is taken meanwhile)`);
    }
    lines.push(`eligible: ${view.eligible.length > 0 ? view.eligible.join(', ') : 'none'}`);
    for (const w of view.waiting) lines.push(`waiting: ${w.id} on ${w.on.join(', ')}`);
    for (const r of view.refused) {
      lines.push(`not taken: ${r.id} (${r.path})`);
      for (const problem of r.problems) lines.push(`  ${problem}`);
    }
    for (const id of view.leftovers) {
      lines.push(`leftover branch: fr/${id} on origin, but FR ${id} is not in ready/`);
    }
    ctx.out.print(lines.join('\n'));
    return EXIT.ok;
  },
};
