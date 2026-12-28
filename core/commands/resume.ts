// egon resume [<id>] [--accept-red | --rebuild | --block] | --verify-base
//
// Without an ID: lifts the halt of the queue after stop condition 9 (ADR-005 §2.2); after red
// checks only once the merge commit is green again, or with --accept-red. With an ID:
// lifts Failed of that FR after a person fixed the cause; its counters stay (ADR-001), and a red
// uat on the test system is forgotten, so that the next run runs it again (ADR-004 §2.2). With an
// ID and --rebuild or --block: the person's decision about an FR in ready/ whose PR or blocking
// PR they closed without a merge (Boris, 2026-12-14): --rebuild lets it go, so that the next run
// takes it anew from the base, counters at zero; --block opens a blocking PR. With --verify-base:
// forgets a red `verify` on the base once every try by itself is used, so that the next run starts
// over on the same commit (Boris, 2026-12-16; ADR-004 §2.4). Only a person runs it; inside a
// session it is refused, and the core never calls it itself.
import { rmSync } from 'node:fs';
import { frIdArg, parse } from '../args.ts';
import { forgetRedBase, readBaseVerify } from '../base-verify.ts';
import type { Command } from '../cli.ts';
import { EXIT, Refused, UsageError } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { fetchOrigin, loadBaseProfile, locateRepo } from '../repo.ts';
import { reservationProblem } from '../reservation.ts';
import { appendEvent, clearHalt, readHalt, withLock } from '../runstate.ts';
import { haltStillRed } from '../steps/post-merge.ts';
import { frStateDir, readFrState, updateFrState } from '../state.ts';
import { block, dropBlockBranch, readBlockState, sameStop } from '../steps/block.ts';
import { frFoldersAt, releaseFr } from '../steps/release.ts';
import { operationOf } from '../local.ts';
import { readyFrAt } from '../frctx.ts';
import type { Ctx } from '../context.ts';
import type { Repo } from '../repo.ts';
import type { GitHub } from '../github/client.ts';

export const resume: Command = {
  name: 'resume',
  usage: 'resume [<id>] [--accept-red | --rebuild | --block] | --verify-base',
  summary: 'lift the halt (stop condition 9), or with an ID lift Failed of that FR, or decide on an FR whose PR was closed, or with --verify-base run verify on a red base again; people only',
  writes: true,
  async run(ctx, args) {
    const { positionals, flags } = parse('resume', args, { 'accept-red': { type: 'boolean' }, rebuild: { type: 'boolean' }, block: { type: 'boolean' }, 'verify-base': { type: 'boolean' } }, { min: 0, max: 1 });
    const acceptRed = flags['accept-red'] === true;
    const decision = flags['rebuild'] === true ? 'rebuild' : flags['block'] === true ? 'block' : undefined;
    if (flags['rebuild'] === true && flags['block'] === true) throw new UsageError('--rebuild or --block, not both');
    const repo = await locateRepo(ctx);
    if (flags['verify-base'] === true) {
      if (positionals[0] !== undefined || acceptRed || decision) throw new UsageError('--verify-base stands alone: it is for verify on the base, not for an FR or the halt');
      ctx.out.print(await withLock(repo, 'resume', ctx.now(), async () => verifyBaseAgain(ctx, repo)));
      return EXIT.ok;
    }
    if (decision && positionals[0] === undefined) throw new UsageError(`--${decision} needs the FR's ID`);
    if (positionals[0] !== undefined) {
      if (acceptRed) throw new UsageError('--accept-red is for the halt after stop condition 9, not for an FR');
      const id = frIdArg(positionals[0]);
      if (decision) {
        ctx.out.print(await withLock(repo, 'resume', ctx.now(), () => decideClosed(ctx, repo, id, decision)));
        return EXIT.ok;
      }
      const { failure, redUat } = await withLock(repo, 'resume', ctx.now(), async () => {
        const state = readFrState(repo, id);
        if (state?.status !== 'failed') {
          const closed = state || readBlockState(repo, id) ? ` If its PR or blocking PR was closed without a merge: egon resume ${id} --rebuild or --block` : '';
          throw new Refused(`FR ${id} is not Failed${state ? ` (it is ${state.status})` : ''}; nothing to lift.${closed}`);
        }
        const now = ctx.now();
        // egon never runs uat on the test system twice for a commit by itself: lifting Failed is
        // the person's word to run a red one again. A green one stays.
        const redUat = state.uatRemote?.ok === false ? state.uatRemote : undefined;
        // Never reserved (FR 0058): there is nothing to go on with, and the queue takes it as any other.
        if (state.failure?.was === 'unreserved') rmSync(frStateDir(repo, id), { recursive: true });
        else {
          updateFrState(
            repo,
            id,
            (s) => {
              const { failure: lifted, uatRemote, ...rest } = s;
              return { ...rest, ...(uatRemote?.ok ? { uatRemote } : {}), status: lifted?.was === 'blocked' || lifted?.was === 'complete' ? lifted.was : 'running' };
            },
            now,
          );
        }
        appendEvent(repo, now, { event: 'resumed', fr: id, detail: state.failure?.message ?? '' });
        return { failure: state.failure, redUat };
      });
      // Autonomous, the daemon picks it up; attended, a person starts the run.
      const next = operationOf(repo) === 'autonomous' ? "egon's daemon picks it up within a few minutes." : 'Start egon run to continue.';
      ctx.out.print(
        [
          liftedLine(id, failure?.was),
          ...(failure?.message ? [`  It had failed with: "${failure.message}"`] : []),
          ...(redUat ? [`uat runs again on the test system: its red result for ${redUat.sha.slice(0, 7)} is forgotten.`] : []),
          next,
        ].join('\n'),
      );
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
      if (still) throw still;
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

/** How an FR goes on once its Failed is lifted. */
function liftedLine(id: string, was: 'blocked' | 'complete' | 'unreserved' | undefined): string {
  if (was === 'unreserved') return `FR ${id} is no longer failed; it was never reserved, so egon takes it from ready/ like any other.`;
  if (was === 'complete') return `FR ${id} is no longer failed: it counts as finished again, and egon takes it from ready/ anew once nothing of its last build is left (egon cleanup shows what is).`;
  return `FR ${id} is no longer failed and continues where it left off; its attempt counters are unchanged.`;
}

/**
 * A person lets `verify` run on the same base commit again: the red result is forgotten, and the
 * next run starts over with the first try. Refused when there is nothing red to forget.
 */
export function verifyBaseAgain(ctx: Ctx, repo: Repo): string {
  const known = readBaseVerify(repo);
  const forgotten = forgetRedBase(repo);
  if (!forgotten) throw new Refused(`verify on the base is not red${known ? ` (it is green at ${known.sha.slice(0, 7)})` : ' (it has not run yet)'}; nothing to run again`);
  appendEvent(repo, ctx.now(), { event: 'resumed', detail: `verify on the base again at ${forgotten.sha.slice(0, 7)} (it was red: ${forgotten.ended})` });
  // Autonomous, the daemon picks it up; attended, a person starts the run.
  const next = operationOf(repo) === 'autonomous' ? "egon's daemon runs it within a few minutes." : 'Start egon run to run it.';
  return `verify on the base runs again at ${forgotten.sha.slice(0, 7)}, starting with the first try; it was red (${forgotten.ended}).\n${next}`;
}

/**
 * The person's decision about an FR in ready/ whose PR or blocking PR was closed without a merge;
 * anything else is refused, so that the command never undoes egon's own work in progress.
 */
export async function decideClosed(ctx: Ctx, repo: Repo, id: string, decision: 'rebuild' | 'block', github?: GitHub): Promise<string> {
  const state = readFrState(repo, id);
  const b = readBlockState(repo, id);
  if (!state && !b) throw new Refused(`FR ${id} has no run state; nothing to decide`);
  await fetchOrigin(ctx, repo);
  const { profile } = await loadBaseProfile(ctx, repo);
  const ref = `origin/${profile.base}`;
  const folders = await frFoldersAt(ctx, repo, ref, profile.paths.features, id);
  if (folders.length !== 1 || folders[0] !== 'ready') {
    const where = folders.length === 0 ? 'no folder' : folders.map((f) => `${f}/`).join(' and ');
    throw new Refused(`FR ${id} is in ${where} on ${ref}, not only in ready/; ${folders.length === 1 && folders[0] === 'done' ? 'egon run releases it by itself' : 'nothing to decide'}`);
  }
  const gh = github ?? (await connect(ctx, repo, profile));
  // Its reservation is gone on origin, or someone else's now (ADR-013 §2.4, §2.7): the FR cannot
  // go on here, with or without a pull request. Letting it go keeps its commits on a branch and
  // leaves a branch that is not this instance's where it is.
  const lost = state && !b && state.status !== 'complete' ? await reservationProblem(ctx, repo, gh, state) : undefined;
  if (lost && decision === 'rebuild') {
    const r = await releaseFr(ctx, repo, gh, id, `A person let FR ${id} go here (egon resume --rebuild): ${lost.split(':')[0]}.`);
    return `FR ${id} released here (run state kept as ${r.archive}${r.keptBranch ? `, its work on ${r.keptBranch}` : ''}); whoever holds fr/${id} on origin builds it, or the next egon run takes it once that branch is gone`;
  }
  const pr = b ? b.pr : state?.pr;
  if (!pr) throw new Refused(`FR ${id} has no pull request yet; nothing was closed`);
  const now = (await gh.pr(pr.number)).state;
  if (now !== 'CLOSED') throw new Refused(`${b ? 'the blocking PR' : 'PR'} #${pr.number} of FR ${id} is ${now.toLowerCase()}, not closed without a merge; nothing to decide`);
  if (decision === 'rebuild') {
    const r = await releaseFr(ctx, repo, gh, id, `A person decided to build FR ${id} anew (egon resume --rebuild).`);
    return `FR ${id} released (run state kept as ${r.archive}${r.keptBranch ? `, its work on ${r.keptBranch}` : ''}); the next egon run starts it again from ${profile.base}, with counters at zero`;
  }
  const fr = await readyFrAt(ctx, repo, ref, profile, id);
  const reason = b
    ? {
        condition: b.condition,
        evidence: `The blocking PR #${b.pr.number} was closed without a merge; a person blocked FR ${id} again (egon resume --block).`,
        needed: state?.stop?.needed ?? 'A person changes the FR and moves it back to ready/.',
      }
    : {
        condition: '12',
        evidence: `PR #${pr.number} was closed without a merge; a person chose to block FR ${id} (egon resume --block).`,
        needed: 'A person changes the FR or the project, then moves it back to ready/.',
      };
  // A closed blocking PR: its branch goes, and a new one is opened with the same stop. Where this
  // decision is recorded already, that branch is gone, and one of its name is the cut block's own.
  if (b && !sameStop(state?.stopping, reason)) await dropBlockBranch(ctx, repo, gh, b);
  const r = await block(ctx, repo, gh, profile, fr, reason);
  appendEvent(repo, ctx.now(), { event: 'resumed', fr: id, detail: `block: ${r.pr.url}` });
  return `FR ${id}: blocking PR #${r.pr.number} opened (${r.pr.url}); egon run merges it after its checks`;
}
