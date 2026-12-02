// egon resume [<id>]
//
// Without an ID: lifts the halt of the queue after stop condition 9 (ADR-005 §2.2). With an ID:
// lifts Failed of that FR after a person fixed the cause; its counters stay (ADR-001). Only a
// person runs it; inside a session it is refused, and the core never calls it itself.
import { frIdArg, parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT, Refused } from '../errors.ts';
import { locateRepo } from '../repo.ts';
import { appendEvent, clearHalt, withLock } from '../runstate.ts';
import { readFrState, updateFrState } from '../state.ts';

export const resume: Command = {
  name: 'resume',
  usage: 'resume [<id>]',
  summary: 'lift the halt (stop condition 9), or with an ID lift Failed of that FR; people only',
  writes: true,
  async run(ctx, args) {
    const { positionals } = parse('resume', args, {}, { min: 0, max: 1 });
    const repo = await locateRepo(ctx);
    if (positionals[0] !== undefined) {
      const id = frIdArg(positionals[0]);
      const failure = await withLock(repo, 'resume', ctx.now(), async () => {
        const state = readFrState(repo, id);
        if (state?.status !== 'failed') throw new Refused(`FR ${id} is not Failed${state ? ` (it is ${state.status})` : ''}; nothing to lift`);
        const now = ctx.now();
        updateFrState(
          repo,
          id,
          (s) => {
            const { failure: _lifted, ...rest } = s;
            return { ...rest, status: 'running' };
          },
          now,
        );
        appendEvent(repo, now, { event: 'resumed', fr: id, detail: state.failure?.message ?? '' });
        return state.failure;
      });
      ctx.out.print(`Failed lifted for FR ${id} (${failure?.message ?? ''}); counters stay; start egon run`);
      return EXIT.ok;
    }
    const halt = await withLock(repo, 'resume', ctx.now(), async () => {
      const lifted = clearHalt(repo);
      if (lifted) {
        appendEvent(repo, ctx.now(), { event: 'resumed', fr: lifted.fr, detail: lifted.reason });
        // The FR whose merge caused the halt is merged; run finishes it without checking again.
        const state = readFrState(repo, lifted.fr);
        if (state?.status === 'failed' && state.postMerged?.sha === lifted.mergeSha) {
          updateFrState(
            repo,
            lifted.fr,
            (s) => {
              const { failure: _lifted, ...rest } = s;
              return { ...rest, status: 'running' };
            },
            ctx.now(),
          );
        }
      }
      return lifted;
    });
    ctx.out.print(halt ? `halt lifted (FR ${halt.fr}: ${halt.reason}, since ${halt.at})` : 'no halt; nothing to lift');
    return EXIT.ok;
  },
};
