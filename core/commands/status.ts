// egon status [--json]
//
// Where egon stands in this repository, from the run state only (no fetch, no
// GitHub): lock, halt, verify on the base, every FR with its stage and status, what it waits
// for and how to go on. Read-only.
import { nowSince } from '../activity.ts';
import { parse } from '../args.ts';
import { MAX_TRIES, nextTryAt, readBaseVerify, triesOf, type BaseVerify } from '../base-verify.ts';
import type { Command } from '../cli.ts';
import { elsewhereLine } from '../elsewhere.ts';
import { EXIT } from '../errors.ts';
import { operationOf } from '../local.ts';
import { letGoCommand } from '../i18n.ts';
import { locateRepo } from '../repo.ts';
import { frStates } from '../run.ts';
import { processAlive, readActivity, readElsewhere, readHalt, readLastFailure, readLock, readWatch, type LastFailure } from '../runstate.ts';
import { handedIn, openQuestion, personWait, waitStep, type FrState } from '../state.ts';

function frLines(s: FrState): string[] {
  const lines = [`FR ${s.id}${s.area ? ` (${s.area})` : ''}: ${s.stage} / ${s.status}, fix round ${s.fixRound}${s.pr ? `, PR #${s.pr.number} ${s.pr.url}` : ''}`];
  // Its reservation gone or someone else's (ADR-013 §2.4): resuming would fail again; the FR is let go here.
  if (s.status === 'failed') lines.push(`  failed: ${s.failure?.message ?? ''}`, s.failure?.lost ? `  next: ${letGoCommand(s.id, s.conversation !== undefined)} lets the FR go here and keeps its commits on a branch` : `  next: fix the cause, then egon resume ${s.id}`);
  const open = openQuestion(s);
  if (open) lines.push(`  question since ${open.askedAt}: ${open.text}`, '  next: answer in a channel; egon run waits for it');
  const wait = personWait(s);
  if (wait) lines.push(`  next: ${waitStep(s, wait)}`);
  // Built in a person's conversation (ADR-012): who, and whether the round waits for their hand-over.
  if (s.conversation) {
    lines.push(`  built in conversation by ${s.conversation.by}, from ${s.conversation.local ?? s.conversation.path}`);
    if (s.status === 'running' && !handedIn(s)) lines.push(`  next: in the conversation, egon implement finish ${s.id}`);
  }
  const last = s.sessions.at(-1);
  if (last) lines.push(`  last session: ${last.kind} ${last.id}, round ${last.round}, ${last.outcome ?? 'running or interrupted'}`);
  return lines;
}

/** How a red base goes on: the next try by itself, or what a person does once every try is used. */
function baseNext(base: BaseVerify, autonomous: boolean): string {
  const next = nextTryAt(base);
  return next
    ? `egon tries this commit again from ${next.toISOString()}; a new commit on the base is checked at once`
    : `fix the base (a new commit is checked at once); if the cause was on the machine, start over with ${autonomous ? 'egon host do resume' : 'egon resume'} --verify-base`;
}

export const status: Command = {
  name: 'status',
  usage: 'status [--json]',
  summary: 'show lock, halt, verify on the base and every FR in progress',
  writes: false,
  async run(ctx, args) {
    const { flags } = parse('status', args, { json: { type: 'boolean' } }, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    const lock = readLock(repo);
    const halt = readHalt(repo);
    // Only for a person to read: a file that cannot be read is said, never the end of status.
    let lastFailure: LastFailure | string | undefined;
    try {
      lastFailure = readLastFailure(repo);
    } catch (error) {
      lastFailure = (error as Error).message;
    }
    const base = readBaseVerify(repo);
    // A lock whose process is gone (killed, or a version before 0.1.3 stopped with Ctrl-C) holds
    // nothing: the next run takes it over. Its watch file is left over too: not watching.
    const alive = lock !== undefined && processAlive(lock.pid);
    const watch = alive ? readWatch(repo) : undefined;
    const activity = readActivity(repo);
    const frs = frStates(repo).filter((s) => s.status !== 'complete');
    // What the last run saw on origin (ADR-013 §2.5): status itself asks nobody.
    const elsewhere = readElsewhere(repo);
    if (flags['json'] === true) {
      ctx.out.print(JSON.stringify({ lock, halt, watch, activity, baseVerify: base, frs, ...(elsewhere ? { elsewhere } : {}) }, null, 2));
      return EXIT.ok;
    }
    const lines = [
      `lock: ${lock ? `'${lock.command}', pid ${lock.pid}, since ${lock.since}${alive ? '' : '; that process no longer exists, and the next run takes over the lock'}` : 'free'}`,
      `halt: ${halt ? `since ${halt.at}: ${halt.reason} (egon resume)` : 'none'}`,
      ...(typeof lastFailure === 'string'
        ? [`last failure: ${lastFailure}`]
        : lastFailure
          ? [`last run ended at ${lastFailure.at}${lastFailure.fr ? ` (FR ${lastFailure.fr})` : ''} with an unexpected error${lastFailure.since && lastFailure.since !== lastFailure.at ? `, the same since ${lastFailure.since}` : ''}: ${lastFailure.message}`]
          : []),
      ...(halt?.rerun?.length ? [`  next: fix the cause, re-run the failed jobs (${halt.rerun.join('; ')}), then egon resume`] : []),
      ...(watch ? [`watching since ${watch.since}: ${watch.message}; next check ${watch.next}`] : []),
      ...(activity ? [nowSince(activity)] : []),
      `verify on the base: ${base ? `${base.sha.slice(0, 7)} ${base.ok ? 'green' : `red (${base.ended}), try ${triesOf(base)} of ${MAX_TRIES}, ${base.log}`}` : 'not run yet'}`,
      ...(base && !base.ok ? [`  next: ${baseNext(base, operationOf(repo) === 'autonomous')}`] : []),
      ...(frs.length === 0 ? ['no FR in progress'] : frs.flatMap(frLines)),
      ...(elsewhere ? [`reserved elsewhere, as the last run saw on origin at ${elsewhere.lookedAt}:`, ...elsewhere.frs.map((f) => `  FR ${elsewhereLine(f)}${f.mine ? '; restore the run state, or delete the branch' : ''}`)] : []),
    ];
    ctx.out.print(lines.join('\n'));
    return EXIT.ok;
  },
};
