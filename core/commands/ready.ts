// egon id: the next free FR ID. egon ready <id>...: the pull request that moves FRs from draft/ to
// ready/ (steps/ready.ts, ADR-003 §2.3). Both for a person, the skills /egon:new and /egon:ready.
// `ready` writes and is refused inside a session, like every writing command, but it takes no
// run lock: it touches no run state, and a person adds FRs while `egon run` watches.
import { frIdArg, parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { fetchOrigin, loadBaseProfile, locateRepo } from '../repo.ts';
import { nextId, ready as readyStep } from '../steps/ready.ts';

export const id: Command = {
  name: 'id',
  usage: 'id',
  summary: 'print the next free FR ID: one higher than every ID on the base, in this checkout and on the branches of origin',
  writes: false,
  async run(ctx, args) {
    parse('id', args, {}, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    await fetchOrigin(ctx, repo);
    const { profile } = await loadBaseProfile(ctx, repo);
    ctx.out.print(await nextId(ctx, repo, profile));
    return EXIT.ok;
  },
};

export const ready: Command = {
  name: 'ready',
  usage: 'ready <id>...',
  summary: 'open the pull request that moves FRs from draft/ or blocked/ to ready/, several in one, checked as they will be there; a person merges it',
  writes: true,
  async run(ctx, args) {
    const frs = parse('ready', args, {}, { min: 1, max: Infinity }).positionals.map(frIdArg);
    const repo = await locateRepo(ctx);
    await fetchOrigin(ctx, repo);
    const { profile } = await loadBaseProfile(ctx, repo);
    for (const line of await readyStep(ctx, repo, profile, await connect(ctx, repo, profile), ...frs)) ctx.out.print(line);
    return EXIT.ok;
  },
};
