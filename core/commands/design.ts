// egon design: the pull request with the design system a person made with /egon:design
// (steps/propose-design.ts, ADR-007 §2.2). For a person; a person merges it. It writes and is
// refused inside a session, like every writing command, but takes no run lock: it touches no
// run state.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { fetchOrigin, loadBaseProfile, locateRepo } from '../repo.ts';
import { proposeDesign } from '../steps/propose-design.ts';

export const design: Command = {
  name: 'design',
  usage: 'design',
  summary: 'open the pull request with the design system of this checkout, checked as egon validate reads it; a person merges it',
  writes: true,
  async run(ctx, args) {
    parse('design', args, {}, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    await fetchOrigin(ctx, repo);
    const { profile } = await loadBaseProfile(ctx, repo);
    for (const line of await proposeDesign(ctx, repo, profile, await connect(ctx, repo, profile))) ctx.out.print(line);
    return EXIT.ok;
  },
};
