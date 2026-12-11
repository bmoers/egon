// egon update: installs the version the base pins in this clone, and proposes a newer release
// as a pull request that raises the pin (steps/update.ts, ADR-006 §2.6). People only: inside a
// session it is refused, and it takes the run lock, so it waits for no run and no run for it.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { GitHub, originRepoName } from '../github/client.ts';
import { connect, usesApp } from '../github/identity.ts';
import { markedProject } from '../host/install.ts';
import { projectLevel, releaseHostLevel } from '../host/level.ts';
import { daemonLabel, defaultSystem, markedAccounts } from '../host/system.ts';
import { loadLocal } from '../local.ts';
import { fetchOrigin, loadBaseProfile, locateRepo, type Repo } from '../repo.ts';
import { withLock } from '../runstate.ts';
import { update as updateStep } from '../steps/update.ts';
import type { Ctx } from '../context.ts';

/**
 * This repository's autonomous project on this Mac, when egon host install set it up below the
 * level of the release at `root` (ADR-010 §2.11). Read without sudo: the markers of the accounts,
 * and the LaunchDaemons, which every user may read.
 */
async function hostBehind(ctx: Ctx, repo: Repo, root: string): Promise<{ project: string; level: number; need: number } | undefined> {
  const sys = defaultSystem();
  let marked;
  try {
    marked = await markedAccounts(sys);
  } catch {
    // No directory service to ask (not a Mac): no autonomous project either.
    return undefined;
  }
  const name = markedProject(marked, Object.values(await originRepoName(ctx, repo)).join('/'));
  if (name === undefined) return undefined;
  const level = projectLevel(sys.launchDaemons, daemonLabel(name));
  const need = releaseHostLevel(root);
  return level < need ? { project: name, level, need } : undefined;
}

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
      // A newer release may have written keys this one does not know: base and identity are all
      // update needs to get to it (profile.ts, parseProfileForPin).
      const { profile, unread } = await loadBaseProfile(ctx, repo, { forPin: true });
      if (unread) {
        ctx.out.print(`The profile on ${profile.base} holds what this egon cannot read; to update, it reads only base (${profile.base}) and identity (${profile.identity}):`);
        for (const line of unread.split('\n')) ctx.out.print(`  ${line}`);
      }
      // Installing needs no app: a fresh clone without its settings reads origin through the
      // person's own gh login, and only the pin PR waits for the app (second Mac, 2026-12-05).
      const local = loadLocal(repo).settings;
      const appMissing = usesApp(profile, local.operation) && local.app === undefined;
      const gh = appMissing ? new GitHub(ctx, await originRepoName(ctx, repo), async () => undefined) : await connect(ctx, repo, profile);
      for (const line of await updateStep(ctx, repo, profile, gh, { appMissing, hostBehind: (root) => hostBehind(ctx, repo, root) })) ctx.out.print(line);
      return EXIT.ok;
    });
  },
};
