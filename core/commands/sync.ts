// egon sync: brings the person's checkout to origin/<base> after a merge, so that nobody has to
// know the order of the steps (Boris, 2026-12-12: no person keeps them all right). It fetches,
// puts back what egon's merged pull requests proposed from this checkout (a blocked FR edited
// where it lies, specs, files of the design, a draft that lies in it; drafts.ts), and then follows
// the base with a fast-forward where that is safe (repo.ts, followBase). A draft egon ready put
// aside it forgets once merged, and brings back once its pull request is closed (aside.ts, FR
// 0056). It never merges, rebases or overwrites a change of the person's: where it cannot follow,
// it says why and leaves the checkout. The skills
// run it first, and stop where it refuses another pinned release (FR 0030). For a person; refused
// in a session, like every writing command.
import { parse } from '../args.ts';
import { settleAside } from '../aside.ts';
import type { Command } from '../cli.ts';
import { movedDraftState, settleMovedDrafts } from '../drafts.ts';
import { EXIT, Refused, step } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { fetchOrigin, followBase, loadBaseProfile, locateRepo } from '../repo.ts';
import { claudeConfigDir, otherPin, runningRelease } from '../steps/update.ts';

export const sync: Command = {
  name: 'sync',
  usage: 'sync',
  summary: "bring this checkout to origin/<base>: put back what egon's merged pull requests proposed from it, then fast-forward",
  writes: true,
  async run(ctx, args) {
    parse('sync', args, {}, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    await fetchOrigin(ctx, repo);
    // The pin first, as far as the profile serves it (FR 0030): the skills run egon sync first, so
    // another pinned release stops them here, before anything in the checkout changes. A newer
    // profile this release cannot read is refused for the pin, not for its keys.
    const { profile: forPin } = await loadBaseProfile(ctx, repo, { forPin: true });
    const other = await otherPin(ctx, repo, forPin.base, runningRelease(ctx.config.pluginRoot, claudeConfigDir(ctx)));
    if (other) {
      throw new Refused(`${forPin.base} pins egon ${other.pinned}, and this clone runs egon ${other.running}: egon sync and the skills stop until it runs the pinned release`, {
        steps: [
          step('Install the pinned release in this clone:', 'egon update'),
          step('Then start a new Claude Code session: the one running now keeps the release it started with.'),
        ],
      });
    }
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
    // After following: a draft that comes back must not lie where the base brings a file.
    for (const { line } of (await settleAside(ctx, repo, profile, () => connect(ctx, repo, profile))).lines) ctx.out.print(line);
    // What still waits for a person's merge stays here meanwhile.
    const state = await movedDraftState(ctx, repo, profile);
    const waiting = state.pending.filter((d) => !state.gone.includes(d));
    if (waiting.length > 0) ctx.out.print(`${waiting.length} file(s) of this checkout wait in pull requests egon opened; they stay until those are merged, and egon sync puts them back then`);
    if (state.gone.length > 0) ctx.out.print(`${state.gone.length} file(s) were proposed in pull requests whose branch is gone; egon doctor names them and what to do`);
    if (state.changed.length > 0) ctx.out.print(`${state.changed.length} file(s) changed here since egon proposed them; they are yours, and egon doctor names them`);
    return EXIT.ok;
  },
};
