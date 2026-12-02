// egon resume [<id>] [--accept-red]
//
// Without an ID: lifts the halt of the queue after stop condition 9 (ADR-005 §2.2); after red
// checks only once the merge commit is green again, or with --accept-red. With an ID:
// lifts Failed of that FR after a person fixed the cause; its counters stay (ADR-001). Only a
// person runs it; inside a session it is refused, and the core never calls it itself.
import { frIdArg, parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT, Refused, UsageError } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { fetchOrigin, loadBaseProfile, locateRepo } from '../repo.ts';
import { appendEvent, clearHalt, readHalt, withLock } from '../runstate.ts';
import { haltStillRed } from '../steps/post-merge.ts';
import { readFrState, updateFrState } from '../state.ts';

export const resume: Command = {
  name: 'resume',
  usage: 'resume [<id>] [--accept-red]',
  summary: 'lift the halt (stop condition 9), or with an ID lift Failed of that FR; people only',
  writes: true,
  async run(ctx, args) {
    const { positionals, flags } = parse('resume', args, { 'accept-red': { type: 'boolean' } }, { min: 0, max: 1 });
    const acceptRed = flags['accept-red'] === true;
    const repo = await locateRepo(ctx);
    if (positionals[0] !== undefined) {
      if (acceptRed) throw new UsageError('--accept-red is for the halt after stop condition 9, not for an FR');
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
    // A halt from red checks: look at the merge commit again first. "After fixing it" is not
    // enough when nobody re-ran the failed jobs; a person who resumed too early would let the
    // next FR start on a red base (live, egon.works, 2026-12-02).
    const current = readHalt(repo);
    if (current && !acceptRed && current.cause === 'checks') {
      await fetchOrigin(ctx, repo);
      const { profile } = await loadBaseProfile(ctx, repo);
      const still = await haltStillRed(await connect(ctx, repo, profile), current, profile.base);
      if (still) throw new Refused(still);
    }
    const halt = await withLock(repo, 'resume', ctx.now(), async () => {
      const lifted = clearHalt(repo);
      if (lifted) {
        appendEvent(repo, ctx.now(), { event: 'resumed', fr: lifted.fr, detail: acceptRed ? `accepted red: ${lifted.reason}` : lifted.reason });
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
    ctx.out.print(halt ? `halt lifted${acceptRed ? ' while red' : ''} (FR ${halt.fr}: ${halt.reason}, since ${halt.at})` : 'no halt; nothing to lift');
    return EXIT.ok;
  },
};
