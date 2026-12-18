// egon scope <id> [--json]
//
// Paths the branch changed that its FR does not allow (ADR-004 §2.6). Read-only.
import { frIdArg, parse } from '../args.ts';
import { agentConfigChanges } from '../checks/agent-config.ts';
import { changedPaths, existsAt, mergeBase } from '../checks/range.ts';
import { donePath, scopeViolations } from '../checks/scope.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { openFr } from '../frctx.ts';

export const scope: Command = {
  name: 'scope',
  usage: 'scope <id> [--json]',
  summary: 'list changed paths outside touches, and changes to the agent configuration',
  writes: false,
  async run(ctx, args) {
    const { flags, positionals } = parse('scope', args, { json: { type: 'boolean' } }, { min: 1, max: 1 });
    const frc = await openFr(ctx, frIdArg(positionals[0]));
    const base = await mergeBase(ctx, frc.worktree, frc.baseRef);
    const changes = await changedPaths(ctx, frc.worktree, base, 'HEAD');
    const done = donePath(frc.fr, frc.profile);
    const doneBytes = changes.some((c) => c.path === done)
      ? await ctx.git.bytes(['show', `HEAD:${done}`], { cwd: frc.worktree })
      : undefined;
    const violations = scopeViolations(changes, frc.fr, frc.profile, doneBytes, await existsAt(ctx, frc.worktree, base, frc.fr.path));
    const agentConfig = await agentConfigChanges(ctx, frc.worktree, base, frc.state?.agentConfigBaseline);
    if (flags['json'] === true) {
      ctx.out.print(JSON.stringify({ changed: changes.length, violations, agentConfig }, null, 2));
    } else {
      for (const v of violations) ctx.out.print(`${v.path}: ${v.reason}`);
      for (const path of agentConfig) ctx.out.print(`${path}: agent configuration changed (stop condition 6)`);
      ctx.out.print(`${changes.length} changed path(s), ${violations.length} outside the scope, ${agentConfig.length} in the agent configuration`);
    }
    return violations.length === 0 && agentConfig.length === 0 ? EXIT.ok : EXIT.refused;
  },
};
