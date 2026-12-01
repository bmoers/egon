// egon verify <id> [--json]
//
// The core's checks after a build session: clean tree, commits, scope, agent configuration,
// and `verify` from the profile. Records the verified commit in the run state.
import { frIdArg, parse } from '../args.ts';
import { verifyFr } from '../checks/verify.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { openFr } from '../frctx.ts';
import { withLock } from '../runstate.ts';

export const verify: Command = {
  name: 'verify',
  usage: 'verify <id> [--json]',
  summary: "run the core's checks on an FR branch and record the verified commit",
  writes: true,
  async run(ctx, args) {
    const { flags, positionals } = parse('verify', args, { json: { type: 'boolean' } }, { min: 1, max: 1 });
    const frc = await openFr(ctx, frIdArg(positionals[0]));
    const r = await withLock(frc.repo, 'verify', ctx.now(), () => verifyFr(ctx, frc));
    if (flags['json'] === true) {
      const { exec, ...rest } = r;
      ctx.out.print(JSON.stringify({ ...rest, ...(exec ? { log: exec.log } : {}) }, null, 2));
    } else {
      for (const path of r.agentConfig) ctx.out.print(`agent configuration changed: ${path} (stop condition 6)`);
      for (const f of r.findings) ctx.out.print(`[${f.source}] ${f.message}`);
      const ok = r.findings.length === 0 && r.agentConfig.length === 0;
      ctx.out.print(ok ? `verified ${r.sha.slice(0, 7)}` : `not verified: ${r.findings.length + r.agentConfig.length} finding(s)`);
    }
    return r.findings.length === 0 && r.agentConfig.length === 0 ? EXIT.ok : EXIT.refused;
  },
};
