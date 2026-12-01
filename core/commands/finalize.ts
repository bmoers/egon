// egon finalize <id>
//
// Moves the FR to done/ with `## Implementation notes` in one commit, on the verified HEAD.
import { frIdArg, parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { openFr } from '../frctx.ts';
import { withLock } from '../runstate.ts';
import { finalize as run } from '../steps/finalize.ts';

export const finalize: Command = {
  name: 'finalize',
  usage: 'finalize <id>',
  summary: 'move the verified FR to done/ with implementation notes, in one commit',
  writes: true,
  async run(ctx, args) {
    const { positionals } = parse('finalize', args, {}, { min: 1, max: 1 });
    const frc = await openFr(ctx, frIdArg(positionals[0]));
    const r = await withLock(frc.repo, 'finalize', ctx.now(), () => run(ctx, frc));
    ctx.out.print(r.committed ? `finalized ${frc.id} at ${r.sha.slice(0, 7)}` : `notes of ${frc.id} unchanged at ${r.sha.slice(0, 7)}`);
    return EXIT.ok;
  },
};
