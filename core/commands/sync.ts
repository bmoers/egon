// egon sync: brings the person's checkout to origin/<base> after a merge, so that nobody has to
// know the order of the steps (Boris, 2026-12-12: no person keeps them all right). It fetches,
// puts back what egon's merged pull requests proposed from this checkout (drafts, a blocked FR
// edited where it lies, specs, files of the design; drafts.ts), and then follows the base with a
// fast-forward where that is safe (repo.ts, followBase). It never merges, rebases or overwrites a
// change of the person's: where it cannot follow, it says why and leaves the checkout. The skills
// run it first. For a person; refused in a session, like every writing command.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { movedDraftState, settleMovedDrafts } from '../drafts.ts';
import { EXIT } from '../errors.ts';
import { fetchOrigin, followBase, loadBaseProfile, locateRepo } from '../repo.ts';

export const sync: Command = {
  name: 'sync',
  usage: 'sync',
  summary: "bring this checkout to origin/<base>: put back what egon's merged pull requests proposed from it, then fast-forward",
  writes: true,
  async run(ctx, args) {
    parse('sync', args, {}, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    await fetchOrigin(ctx, repo);
    const { profile } = await loadBaseProfile(ctx, repo);
    const base = profile.base;
    for (const line of await settleMovedDrafts(ctx, repo, profile)) ctx.out.print(line);
    const head = async () => ctx.git.out(['rev-parse', 'HEAD'], { cwd: repo.main });
    const before = await head();
    const stayed = await followBase(ctx, repo, base);
    if (stayed) ctx.out.print(`this checkout stays where it is: ${stayed}; egon sync never merges, rebases or overwrites your changes`);
    else {
      const moved = before === (await head()) ? 0 : Number(await ctx.git.out(['rev-list', '--count', `${before}..HEAD`], { cwd: repo.main }));
      ctx.out.print(moved === 0 ? `this checkout is at origin/${base}` : `this checkout is at origin/${base} now: ${moved} commit(s) brought in`);
    }
    // What still waits for a person's merge stays here meanwhile.
    const state = await movedDraftState(ctx, repo, profile);
    const waiting = state.pending.filter((d) => !state.gone.includes(d));
    if (waiting.length > 0) ctx.out.print(`${waiting.length} file(s) of this checkout wait in pull requests egon opened; they stay until those are merged, and egon sync puts them back then`);
    if (state.gone.length > 0) ctx.out.print(`${state.gone.length} file(s) were proposed in pull requests whose branch is gone; egon doctor names them and what to do`);
    if (state.changed.length > 0) ctx.out.print(`${state.changed.length} file(s) changed here since egon proposed them; they are yours, and egon doctor names them`);
    return EXIT.ok;
  },
};
