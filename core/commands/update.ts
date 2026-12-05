// egon update: installs the version the base pins in this clone, and proposes a newer release
// as a pull request that raises the pin (steps/update.ts, ADR-006 §2.6). People only: inside a
// session it is refused, and it takes the run lock, so it waits for no run and no run for it.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { GitHub, originRepoName } from '../github/client.ts';
import { connect, usesApp } from '../github/identity.ts';
import { loadLocal } from '../local.ts';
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
      // Installing needs no app: a fresh clone without its settings reads origin through the
      // person's own gh login, and only the pin PR waits for the app (second Mac, 2026-12-05).
      const local = loadLocal(repo).settings;
      const appMissing = usesApp(profile, local.operation) && local.app === undefined;
      const gh = appMissing ? new GitHub(ctx, await originRepoName(ctx, repo), async () => undefined) : await connect(ctx, repo, profile);
      for (const line of await updateStep(ctx, repo, profile, gh, { appMissing })) ctx.out.print(line);
      return EXIT.ok;
    });
  },
};
