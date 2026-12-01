// egon doctor [--json] [--live]
//
// Checks this machine and this repository for what a run needs and says how to fix each
// finding. Read-only; /egon:setup fixes with the person's consent. --live starts one
// tiny real session with the core's isolation (a few tokens).
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { doctor as check, formatChecks } from '../doctor.ts';
import { EXIT } from '../errors.ts';

export const doctor: Command = {
  name: 'doctor',
  usage: 'doctor [--json] [--live]',
  summary: 'check machine and repository for a run, and say how to fix what is missing',
  writes: false,
  async run(ctx, args) {
    const { flags } = parse('doctor', args, { json: { type: 'boolean' }, live: { type: 'boolean' } }, { min: 0, max: 0 });
    const checks = await check(ctx, { live: flags['live'] === true });
    ctx.out.print(flags['json'] === true ? JSON.stringify(checks, null, 2) : formatChecks(checks));
    return checks.some((c) => c.level === 'error') ? EXIT.refused : EXIT.ok;
  },
};
