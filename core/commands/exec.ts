// egon exec <setup|verify|pr|uat>
//
// Runs a command of the profile in the FR worktree the current directory belongs to. Sessions
// call profile commands only this way, so environment and time limit are always right
// (ADR-004 §2.1). The command itself comes from the profile, never from an argument. `uat` runs
// the whole cycle of the stage local: up, wait, uat, down (ADR-004 §2.2); a session never
// starts or stops an instance on its own.
import { join } from 'node:path';
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import type { Ctx } from '../context.ts';
import { runCycle } from '../cycle.ts';
import { EXIT, UsageError, type ExitCode } from '../errors.ts';
import { execProfileCommand, tail } from '../exec.ts';
import { openFrFromCwd, type FrContext } from '../frctx.ts';
import { hasStage, type CommandName } from '../profile.ts';
import { hasScreens, prepareShots } from '../shots.ts';

/** What may run before the merge, in the worktree; the core runs the others itself. */
const EXECUTABLE: readonly CommandName[] = ['setup', 'verify', 'pr', 'uat'];

/** Lines of output shown; the full output is in the log. */
const SHOWN_LINES = 400;

export const exec: Command = {
  name: 'exec',
  usage: `exec <${EXECUTABLE.join('|')}>`,
  summary: 'run a command of the profile in this FR worktree, with its time limit',
  writes: false,
  async run(ctx, args) {
    const { positionals } = parse('exec', args, {}, { min: 1, max: 1 });
    const name = executable(positionals[0] ?? '');
    return execFor(ctx, await openFrFromCwd(ctx), name);
  },
};

/** The command a person or session may run, by its name; up and down never (ADR-004 §2.2). */
export function executable(name: string): CommandName {
  if (name === 'up' || name === 'down') {
    throw new UsageError(`exec does not run ${name}: egon exec uat runs the whole cycle, up, uat and down (ADR-004 §2.2)`);
  }
  if (!(EXECUTABLE as readonly string[]).includes(name)) {
    throw new UsageError(`exec runs ${EXECUTABLE.join(', ')}; not '${name}'`);
  }
  return name as CommandName;
}

/** Runs one command of the profile in the FR's clone: a session's `egon exec`, or `egon implement exec` (ADR-012 §2.2). */
export async function execFor(ctx: Ctx, frc: FrContext, name: CommandName): Promise<ExitCode> {
  if (name === 'uat') return cycle(ctx, frc);
  const result = await execProfileCommand(ctx, frc, name);
  if (result.skipped) {
    ctx.out.print(`${name}: not set in the profile, nothing ran`);
    return EXIT.ok;
  }
  if (result.output !== '') ctx.out.print(tail(result.output, SHOWN_LINES));
  ctx.out.print(`${name}: ${result.ok ? 'passed' : 'FAILED'} (${result.ended}) at ${result.sha.slice(0, 7)}${result.clean ? '' : ', with uncommitted changes'}; log: ${result.log}`);
  if (result.timedOut) return EXIT.failed;
  return result.ok ? EXIT.ok : EXIT.refused;
}

async function cycle(ctx: Ctx, frc: FrContext): Promise<ExitCode> {
  if (!hasStage(frc.profile, 'local')) {
    throw new UsageError('exec uat needs the stage local in test_env: without it there is no instance before the push (ADR-004 §2.2)');
  }
  // With a design, the images go into a folder of the session's own, which the core does not read
  // (ADR-007 §2.4): the session looks at them beside the design's.
  const shots = hasScreens(frc) ? await prepareShots(ctx, frc, 'exec') : undefined;
  const r = await runCycle(ctx, frc, shots ? { EGON_SHOTS: shots } : {});
  if (r.output !== '') ctx.out.print(tail(r.output, SHOWN_LINES));
  const log = r.uat?.log ? `; log: ${r.uat.log}` : '';
  ctx.out.print(`uat: ${r.ok ? 'passed' : 'FAILED'}: ${r.summary}${log}`);
  if (shots) ctx.out.print(`images of the screens: ${join(shots, frc.id)}/`);
  if (r.down && !r.down.ok) ctx.out.print(`down: FAILED (${r.down.ended}); the uat result stands; log: ${r.down.log}`);
  if (r.uat?.timedOut) return EXIT.failed;
  return r.ok ? EXIT.ok : EXIT.refused;
}
