// egon weakening <id> [--json]
//
// Raw material for the review session (ADR-004 §2.5): what changed in the files of the tests
// commit, and added lines matching weakening_patterns. Judging it is the session's job.
import { frIdArg, parse } from '../args.ts';
import { mergeBase } from '../checks/range.ts';
import { workCommits } from '../reservation.ts';
import { weakening as report } from '../checks/weakening.ts';
import type { Command } from '../cli.ts';
import { EXIT, Failure } from '../errors.ts';
import { openFr } from '../frctx.ts';

export const weakening: Command = {
  name: 'weakening',
  usage: 'weakening <id> [--json]',
  summary: 'show changes to the tests commit and lines matching weakening_patterns',
  writes: false,
  async run(ctx, args) {
    const { flags, positionals } = parse('weakening', args, { json: { type: 'boolean' } }, { min: 1, max: 1 });
    const frc = await openFr(ctx, frIdArg(positionals[0]));
    const testsCommit =
      frc.state?.testsCommit ?? (await workCommits(ctx, frc.worktree, frc.baseRef, frc.id)).commits[0]?.sha;
    if (!testsCommit) throw new Failure(`FR ${frc.id} has no commits yet`);
    const base = await mergeBase(ctx, frc.worktree, frc.baseRef);
    const r = await report(ctx, frc.worktree, base, testsCommit, frc.profile.weakeningPatterns);
    if (flags['json'] === true) {
      ctx.out.print(JSON.stringify(r, null, 2));
      return EXIT.ok;
    }
    const lines = [
      `tests commit ${testsCommit.slice(0, 7)}: ${r.testFiles.length} file(s)`,
      r.testDiff === '' ? 'no line of these files was removed or changed since' : `removed or changed since:\n${r.testDiff.trimEnd()}`,
      r.hits.length === 0
        ? `no added line matches weakening_patterns (${frc.profile.weakeningPatterns.length} pattern(s))`
        : `added lines matching weakening_patterns:\n${r.hits.map((h) => `${h.path}:${h.line}: [${h.pattern}] ${h.text}`).join('\n')}`,
    ];
    ctx.out.print(lines.join('\n'));
    return EXIT.ok;
  },
};
