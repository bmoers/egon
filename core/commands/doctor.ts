// egon doctor [--json] [--live] [--fix] [--autonomous]
//
// Checks this machine and this repository for what a run needs and says how to fix each
// finding. Without --fix read-only; /egon:setup fixes with the person's consent. --live starts one
// tiny real session with the core's isolation (a few tokens). --fix (FR 0012) first repairs
// what keeps `egon run` from running and needs no decision (a missing worktree of an FR in
// progress, the git exclude entries), under the run's lock and never inside a session, then
// checks as without it. --autonomous adds what `sudo egon host install` needs and where this
// repository's autonomous project on this Mac stands, without sudo (ADR-010).
import { basename } from 'node:path';
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { doctor as check, formatChecks, repairRunState } from '../doctor.ts';
import { EXIT, Refused } from '../errors.ts';
import { operationOf } from '../local.ts';
import { locateRepo } from '../repo.ts';
import { withLock } from '../runstate.ts';

export const doctor: Command = {
  name: 'doctor',
  usage: 'doctor [--json] [--live] [--fix] [--autonomous]',
  summary: 'check this machine and repository for what a run needs, and say how to fix what is missing; --fix repairs the run state',
  // Without --fix it only reads; --fix refuses inside a session itself.
  writes: false,
  async run(ctx, args) {
    const { flags } = parse('doctor', args, { json: { type: 'boolean' }, live: { type: 'boolean' }, fix: { type: 'boolean' }, autonomous: { type: 'boolean' } }, { min: 0, max: 0 });
    let repairs: string[] | undefined;
    if (flags['fix'] === true) {
      if (ctx.config.session !== '') throw new Refused(`--fix is refused inside a session (${ctx.config.session}); only a person may run it`);
      const repo = await locateRepo(ctx);
      repairs = await withLock(repo, 'doctor --fix', ctx.now(), () => repairRunState(ctx, repo));
    }
    const checks = await check(ctx, { live: flags['live'] === true, autonomous: flags['autonomous'] === true });
    if (flags['json'] === true) {
      ctx.out.print(JSON.stringify(repairs ? { repairs, checks } : checks, null, 2));
    } else {
      // The core's doctor in an autonomous project leaves the next step to egon host install, which ran it.
      const repo = await locateRepo(ctx).catch(() => undefined);
      const turn = repo === undefined || operationOf(repo) !== 'autonomous';
      const columns = ctx.out.columns;
      const options = { turn, ...(repo ? { title: basename(repo.main) } : {}), ...(columns ? { width: columns, color: ctx.config.env['NO_COLOR'] === undefined } : {}) };
      ctx.out.print([...(repairs ? [repairs.length > 0 ? repairs.join('\n') : 'Nothing to repair.', ''] : []), formatChecks(checks, options)].join('\n'));
    }
    return checks.some((c) => c.level === 'error') ? EXIT.refused : EXIT.ok;
  },
};
