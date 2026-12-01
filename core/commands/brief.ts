// egon brief <id> | brief pick
//
// Prints the brief of the session that runs for FR <id>, or of the pick session. The skills
// read their brief with it; the prompt itself carries only the fixed command (ADR-004 §2.7).
// Read-only, so a session may run it.
import { existsSync } from 'node:fs';
import { parse, frIdArg } from '../args.ts';
import { briefPath, readBrief } from '../brief.ts';
import type { Command } from '../cli.ts';
import { EXIT, UsageError } from '../errors.ts';
import { locateRepo } from '../repo.ts';
import { readFrState } from '../state.ts';

export const brief: Command = {
  name: 'brief',
  usage: 'brief <id> | brief pick',
  summary: "print the brief of the FR's current session, or of pick",
  writes: false,
  async run(ctx, args) {
    const { positionals } = parse('brief', args, {}, { min: 1, max: 1 });
    const repo = await locateRepo(ctx);
    let path: string | undefined;
    if (positionals[0] === 'pick') {
      path = briefPath(repo, { kind: 'pick', candidates: [] });
    } else {
      const id = frIdArg(positionals[0]);
      const sessions = readFrState(repo, id)?.sessions ?? [];
      path = sessions.at(-1)?.brief;
      if (path === undefined) throw new UsageError(`FR ${id} has no session with a brief`);
    }
    if (!existsSync(path)) throw new UsageError(`no brief at ${path}`);
    ctx.out.print(readBrief(path));
    return EXIT.ok;
  },
};
