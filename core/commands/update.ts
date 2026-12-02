// egon update: installs the version the base pins in this clone, and proposes a newer release
// as a pull request that raises the pin (steps/update.ts, ADR-006 §2.6). People only: inside a
// session it is refused, and it takes the run lock, so it waits for no run and no run for it.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { fetchOrigin, loadBaseProfile, locateRepo } from '../repo.ts';
import { withLock } from '../runstate.ts';
import { update as updateStep } from '../steps/update.ts';

export const update: Command = {
  name: 'update',
  usage: 'update',
  summary: 'install the pinned egon in this clone; open a PR that raises the pin to a newer release; people only',
  writes: true,
  async run(ctx, args) {
    parse('update', args, {}, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    return withLock(repo, 'update', ctx.now(), async () => {
      await fetchOrigin(ctx, repo);
      const { profile } = await loadBaseProfile(ctx, repo);
      for (const line of await updateStep(ctx, repo, profile, await connect(ctx, repo, profile))) ctx.out.print(line);
      return EXIT.ok;
    });
  },
};
