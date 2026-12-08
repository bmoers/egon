// egon specs <capability or area>: the pull request with the specs a person wrote with
// /egon:specs (steps/propose-specs.ts, ADR-011 §2.6). For a person; a person merges it. It writes
// and is refused inside a session, like every writing command, but takes no run lock, like
// `egon ready`: it touches no run state.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { fetchOrigin, loadBaseProfile, locateRepo } from '../repo.ts';
import { proposeSpecs } from '../steps/propose-specs.ts';

export const specs: Command = {
  name: 'specs',
  usage: 'specs <capability or area>',
  summary: 'open the pull request with the specs written below it in this checkout, checked as the core reads them, with the index; a person merges it',
  writes: true,
  async run(ctx, args) {
    const scope = parse('specs', args, {}, { min: 1, max: 1 }).positionals[0] ?? '';
    const repo = await locateRepo(ctx);
    await fetchOrigin(ctx, repo);
    const { profile } = await loadBaseProfile(ctx, repo);
    for (const line of await proposeSpecs(ctx, repo, profile, await connect(ctx, repo, profile), scope)) ctx.out.print(line);
    return EXIT.ok;
  },
};
