// egon cleanup [--yes] [--kept] (FR 0011)
//
// Lists what finished FRs left behind (worktree folders under .egon/worktrees/, local fr/
// branches) and what stays, each with the reason; with --yes it removes the first, under the
// run's lock. Never the worktree of an FR in progress or Failed, never one with uncommitted
// changes, never the core's worktree base, never a branch fr/<id> origin still has. The kept
// work of a blocked attempt (fr/<id>-blocked-<n>) goes only with --kept and only once its FR
// lies in done/ on the base (Boris, 2026-12-03: never; 2026-12-22: on request).
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { applyCleanup, cleanupPlan, cleanupThing, type CleanupItem } from '../cleanup.ts';
import { EXIT } from '../errors.ts';
import { header, heading, look, parts, plain, planned } from '../form.ts';
import { locateRepo } from '../repo.ts';
import { withLock } from '../runstate.ts';

export const cleanup: Command = {
  name: 'cleanup',
  usage: 'cleanup [--yes] [--kept]',
  summary: 'remove what finished FRs left behind: worktree folders, local fr/ branches, with --kept the kept work of blocked attempts whose FR is done; lists first, --yes removes',
  writes: true,
  async run(ctx, args) {
    const { flags } = parse('cleanup', args, { yes: { type: 'boolean' }, kept: { type: 'boolean' } }, { min: 0, max: 0 });
    const ask = { kept: flags['kept'] === true };
    const repo = await locateRepo(ctx);
    const l = look(ctx);
    const top = (plan: readonly CleanupItem[]) => {
      const remove = plan.filter((i) => i.remove).length;
      return plan.length === 0 ? [] : [header('egon cleanup', undefined, { remove, keep: plan.length - remove })];
    };
    const kept = (items: readonly CleanupItem[]) =>
      items.length === 0 ? [] : [heading('Kept', l), ...items.map((i) => cleanupThing(repo, i)).flatMap((i) => plain(`${i.title} (${i.about})`, l, [i.title, 'egon cleanup --kept']))];
    if (flags['yes'] !== true) {
      // Removes nothing: no lock, so the list shows while a run watches.
      const plan = await cleanupPlan(ctx, repo, ask);
      const removing = plan.filter((i) => i.remove);
      ctx.out.print(
        parts(
          top(plan),
          planned(removing.map((i) => cleanupThing(repo, i)), l),
          kept(plan.filter((i) => !i.remove)),
          [removing.length > 0 ? `egon cleanup ${ask.kept ? '--kept ' : ''}--yes removes ${removing.length} item(s).` : 'Nothing to clean up.'],
        ),
      );
      return EXIT.ok;
    }
    await withLock(repo, 'cleanup', ctx.now(), async () => {
      const plan = await cleanupPlan(ctx, repo, ask);
      const removing = plan.filter((i) => i.remove).length;
      if (plan.length > 0) {
        ctx.out.print(top(plan).join(''));
        ctx.out.print('');
      }
      const notRemoved = await applyCleanup(ctx, repo, plan);
      ctx.out.print(
        parts(
          kept([...plan.filter((i) => !i.remove), ...notRemoved]),
          [removing > 0 ? `Removed ${removing - notRemoved.length} item(s).` : 'Nothing to clean up.'],
        ),
      );
    });
    return EXIT.ok;
  },
};
