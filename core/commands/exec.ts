// egon exec <setup|verify|pr>
//
// Runs a command of the profile in the FR worktree the current directory belongs to. Sessions
// call profile commands only this way, so environment and time limit are always right
// (ADR-004 §2.1). The command itself comes from the profile, never from an argument.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT, UsageError } from '../errors.ts';
import { execProfileCommand, tail } from '../exec.ts';
import { openFrFromCwd } from '../frctx.ts';
import type { CommandName } from '../profile.ts';

/** What may run before the merge, in the worktree; the core runs the others itself. */
const EXECUTABLE: readonly CommandName[] = ['setup', 'verify', 'pr'];

/** Lines of output shown; the full output is in the log. */
const SHOWN_LINES = 400;

export const exec: Command = {
  name: 'exec',
  usage: `exec <${EXECUTABLE.join('|')}>`,
  summary: 'run a command of the profile in this FR worktree, with its time limit',
  writes: false,
  async run(ctx, args) {
    const { positionals } = parse('exec', args, {}, { min: 1, max: 1 });
    const name = positionals[0] as CommandName;
    if (!EXECUTABLE.includes(name)) {
      throw new UsageError(`exec runs ${EXECUTABLE.join(', ')}; not '${name}'`);
    }
    const frc = await openFrFromCwd(ctx);
    const result = await execProfileCommand(ctx, frc, name);
    if (result.skipped) {
      ctx.out.print(`${name}: not set in the profile, nothing ran`);
      return EXIT.ok;
    }
    if (result.output !== '') ctx.out.print(tail(result.output, SHOWN_LINES));
    ctx.out.print(`${name}: ${result.ok ? 'passed' : 'FAILED'} (${result.ended}) at ${result.sha.slice(0, 7)}${result.clean ? '' : ', with uncommitted changes'}; log: ${result.log}`);
    if (result.timedOut) return EXIT.failed;
    return result.ok ? EXIT.ok : EXIT.refused;
  },
};
