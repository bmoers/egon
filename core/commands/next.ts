// egon next [--json]
//
// Which FR the core would take next, and why the others are not taken. Read-only.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { branchesElsewhere, elsewhereLine } from '../elsewhere.ts';
import { EgonError, EXIT } from '../errors.ts';
import { whoIsHere } from '../instance.ts';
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
    const remote = await remoteFrBranches(ctx, repo);
    // Whose each branch is (ADR-013 §2.5). Where the name cannot be had (no login, local settings
    // that do not parse, GitHub out of reach), none can be this instance's, and the queue is
    // shown all the same.
    let nameless: string | undefined;
    const here = await whoIsHere(ctx, repo).catch((error: unknown) => {
      if (!(error instanceof EgonError)) throw error;
      nameless = error.message.split('\n')[0] ?? '';
      return undefined;
    });
    const elsewhere = await branchesElsewhere(ctx, repo, remote, profile.base, here?.instance ?? '');
    // With take: mine, an FR another person moved to ready/ is left to them (ADR-013 §2.3); where
    // nobody could be asked whose they are, none is told apart.
    const mine = here?.take === 'mine' ? here.login : undefined;
    const view = queueView(set, remote, new Set(elsewhere.map((f) => f.id)), mine);

    if (flags['json'] === true) {
      ctx.out.print(JSON.stringify({ ...view, elsewhere }, null, 2));
      return EXIT.ok;
    }
    const lines: string[] = [`from ${ref}`];
    if (nameless !== undefined) lines.push(`no branch and no FR is told apart as this instance's: ${nameless}`);
    if (view.inProgress.length > 0) {
      lines.push(`in progress: ${view.inProgress.join(', ')} (nothing else is taken meanwhile)`);
    }
    lines.push(`eligible: ${view.eligible.length > 0 ? view.eligible.join(', ') : 'none'}`);
    for (const w of view.waiting) lines.push(`waiting: ${w.id} on ${w.on.join(', ')}`);
    // Free, but its touches overlap those of an FR built elsewhere (ADR-013 §2.6).
    for (const o of view.overlapping) lines.push(`waiting: ${o.id} on ${o.with.map((x) => `${x.id} elsewhere (${x.entries.join(', ')})`).join(', ')}`);
    // By whose they are: their egon builds them, or one set to take: all.
    for (const by of [...new Set(view.others.map((o) => o.by))]) lines.push(`left to ${by}: ${view.others.filter((o) => o.by === by).map((o) => o.id).join(', ')}`);
    for (const r of view.refused) {
      lines.push(`not taken: ${r.id} (${r.path})`);
      for (const problem of r.problems) lines.push(`  ${problem}`);
    }
    for (const id of view.leftovers) {
      lines.push(`leftover branch: fr/${id} on origin, but FR ${id} is not in ready/`);
    }
    const theirs = elsewhere.filter((f) => !f.mine);
    if (theirs.length > 0) lines.push(`reserved elsewhere: ${theirs.map(elsewhereLine).join(', ')}`);
    for (const f of elsewhere.filter((f) => f.mine)) lines.push(`reserved without run state here: ${elsewhereLine(f)}; restore the run state, or delete the branch`);
    ctx.out.print(lines.join('\n'));
    return EXIT.ok;
  },
};
