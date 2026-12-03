// egon cleanup [--yes] (FR 0011)
//
// Lists what finished FRs left behind (worktree folders under .egon/worktrees/, local fr/
// branches) and what stays, each with the reason; with --yes it removes the first, under the
// run's lock. Never the worktree of an FR in progress or Failed, never one with uncommitted
// changes, never the core's worktree base, never a branch origin still has, never the kept
// work of a blocked FR (fr/<id>-blocked-<n>).
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { applyCleanup, cleanupLine, cleanupPlan } from '../cleanup.ts';
import { EXIT } from '../errors.ts';
import { locateRepo } from '../repo.ts';
import { withLock } from '../runstate.ts';

export const cleanup: Command = {
  name: 'cleanup',
  usage: 'cleanup [--yes]',
  summary: 'remove what finished FRs left behind: worktree folders, local fr/ branches; lists first, --yes removes',
  writes: true,
  async run(ctx, args) {
    const { flags } = parse('cleanup', args, { yes: { type: 'boolean' } }, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    if (flags['yes'] !== true) {
      // Only reading: no lock, so the list shows while a run watches.
      const plan = await cleanupPlan(ctx, repo);
      const removing = plan.filter((i) => i.remove);
      ctx.out.print(
        [
          ...removing.map((i) => cleanupLine(repo, i, 'would remove')),
          ...plan.filter((i) => !i.remove).map((i) => cleanupLine(repo, i, 'keep')),
          removing.length > 0 ? `egon cleanup --yes removes ${removing.length} item(s).` : 'Nothing to clean up.',
        ].join('\n'),
      );
      return EXIT.ok;
    }
    const lines = await withLock(repo, 'cleanup', ctx.now(), async () => {
      const plan = await cleanupPlan(ctx, repo);
      const notRemoved = await applyCleanup(ctx, repo, plan);
      const failed = new Set(notRemoved.map((i) => `${i.kind} ${i.target}`));
      const removed = plan.filter((i) => i.remove && !failed.has(`${i.kind} ${i.target}`));
      return [
        ...removed.map((i) => cleanupLine(repo, i, 'removed')),
        ...[...plan.filter((i) => !i.remove), ...notRemoved].map((i) => cleanupLine(repo, i, 'kept')),
        removed.length > 0 ? `Removed ${removed.length} item(s).` : 'Nothing to clean up.',
      ];
    });
    ctx.out.print(lines.join('\n'));
    return EXIT.ok;
  },
};
