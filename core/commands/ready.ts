// egon id: the next free FR ID. egon ready <id>...: the pull request that moves FRs from draft/ to
// ready/ (steps/ready.ts, ADR-003 §2.3); egon ready --back <id>: the draft egon put aside meanwhile
// is in draft/ again (aside.ts, FR 0056). All for a person, the skills /egon:new and /egon:ready.
// `ready` writes and is refused inside a session, like every writing command, but it takes no
// run lock: it touches no run state, and a person adds FRs while `egon run` watches.
import { frIdArg, parse } from '../args.ts';
import { bringBack } from '../aside.ts';
import type { Command } from '../cli.ts';
import { EXIT, UsageError } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { fetchOrigin, loadBaseProfile, locateRepo } from '../repo.ts';
import { nextId, ready as readyStep } from '../steps/ready.ts';

export const id: Command = {
  name: 'id',
  usage: 'id',
  summary: 'print the next free FR ID: one higher than every ID on the base, in this checkout, drafts put aside included, and on the branches of origin',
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
  usage: 'ready <id>... | --back <id>',
  summary: 'open the pull request that moves FRs from draft/ or blocked/ to ready/, several in one, checked as they will be there; a person merges it; --back brings a draft egon put aside back to draft/',
  writes: true,
  async run(ctx, args) {
    const { flags, positionals } = parse('ready', args, { back: { type: 'boolean' } }, { min: 1, max: Infinity });
    const frs = positionals.map(frIdArg);
    const [one = ''] = frs;
    if (flags['back'] === true && frs.length > 1) throw new UsageError('ready --back takes one FR ID');
    const repo = await locateRepo(ctx);
    if (flags['back'] === true) {
      for (const line of await bringBack(ctx, repo, (profile) => connect(ctx, repo, profile), one)) ctx.out.print(line);
      return EXIT.ok;
    }
    await fetchOrigin(ctx, repo);
    const { profile } = await loadBaseProfile(ctx, repo);
    for (const line of await readyStep(ctx, repo, profile, await connect(ctx, repo, profile), ...frs)) ctx.out.print(line);
    return EXIT.ok;
  },
};
