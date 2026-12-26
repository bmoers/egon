// egon watch [<id>] [--raw]
//
// Follows what the sessions of an FR do, readable, from their logs (core/session-log.ts): how a
// session starts, its tool calls and text, how it ends; then the next session of the FR. With an
// ID it ends when that FR no longer runs or no run holds the lock. Without an ID it follows the FR
// in progress and then waits for the next one, until Ctrl-C (Boris, 2026-12-16: it ended after
// every FR); between two FRs it says what the run does or waits for. While no session of the FR
// runs, it says what the run does for it instead (core/activity.ts, FR 0054). A step reads in words
// (core/step-words.ts); --raw shows the tool and its input instead (FR 0055). Read-only: it never
// touches the run.
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { nowSince } from '../activity.ts';
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import type { Ctx } from '../context.ts';
import { EXIT, UsageError } from '../errors.ts';
import { parseProfile } from '../profile.ts';
import { locateRepo, type Repo } from '../repo.ts';
import { frStates } from '../run.ts';
import { readActivity, readLiveLock, readWatch } from '../runstate.ts';
import { describeEvent, runningSession, stepLine, type Step } from '../session-log.ts';
import { personWait, readFrState, readProfileSnapshot, waitStep, type FrState, type SessionRecord } from '../state.ts';
import { wrap } from '../text.ts';
import { shownRoot } from '../work.ts';

/** The widest a session's text gets in a terminal. */
const MAX_WIDTH = 100;

export interface FollowOptions {
  /** --raw: a tool call as the tool's name and its input. */
  readonly raw?: boolean;
  readonly sleep: (ms: number) => Promise<void>;
  /** Tests: true ends the following after the current look. */
  readonly stop?: () => boolean;
}

/** The new bytes of a file from `offset` on. */
function readFrom(path: string, offset: number): Buffer {
  const size = statSync(path).size;
  if (size <= offset) return Buffer.alloc(0);
  const buffer = Buffer.alloc(size - offset);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, buffer, 0, buffer.length, offset);
  } finally {
    closeSync(fd);
  }
  return buffer;
}

/** A step under its session; in a terminal, what the session says is wrapped between words. */
function stepLines(ctx: Ctx, step: Step): string[] {
  const { columns } = ctx.out;
  return step.kind === 'said' && columns ? wrap(step.text, '  ', Math.min(columns, MAX_WIDTH)) : [`  ${stepLine(step)}`];
}

function header(repo: Repo, id: string, s: SessionRecord): string {
  let effort = '';
  try {
    const snapshot = readProfileSnapshot(repo, id);
    if (snapshot) effort = `, effort ${parseProfile(snapshot.toString('utf8')).sessions[s.kind === 'pick' ? 'pick' : s.kind].effort}`;
  } catch {
    // Without the frozen profile the effort is unknown; the rest still holds.
  }
  return `FR ${id}: ${s.kind} session ${s.id.slice(0, 8)}, round ${s.round}${effort}`;
}

/** Where an FR that no longer runs stands; one that waits for a person on GitHub says for what (FR 0053). */
function standing(s: FrState): string {
  const wait = personWait(s);
  return wait ? `FR ${s.id} ${wait.blocking ? 'is blocked' : 'waits'}: ${waitStep(s, wait)}` : `FR ${s.id}: ${s.stage} / ${s.status}`;
}

/** Prints what the sessions of FR `id` do until the FR no longer runs. */
export async function follow(ctx: Ctx, repo: Repo, id: string, o: FollowOptions): Promise<void> {
  const root = shownRoot(ctx, repo, id);
  let current: string | undefined;
  let offset = 0;
  let rest = '';
  let saidNow: string | undefined;
  for (;;) {
    // Before the state: a session that has just begun is in the state by then.
    const activity = readActivity(repo);
    const state = readFrState(repo, id);
    const running = state ? runningSession(state) : undefined;
    if (running && running.id !== current) {
      current = running.id;
      offset = 0;
      rest = '';
      ctx.out.print(header(repo, id, running));
    }
    const log = current ? state?.sessions.find((s) => s.id === current)?.log : undefined;
    if (log && existsSync(log)) {
      const fresh = readFrom(log, offset);
      offset += fresh.length;
      const lines = (rest + fresh.toString('utf8')).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) for (const step of describeEvent(line, { root, raw: o.raw ?? false })) for (const text of stepLines(ctx, step)) ctx.out.print(text);
    }
    if (current && !running) {
      current = undefined;
      ctx.out.print('  — session ended');
    }
    // Without a session, what the run does for this FR; a session shows by its own lines.
    if (!running && activity?.fr === id && !activity.session) {
      const now = nowSince(activity);
      if (now !== saidNow) ctx.out.print(now);
      saidNow = now;
    }
    if (!running && (state?.status !== 'running' || !readLiveLock(repo))) {
      ctx.out.print(state ? standing(state) : `FR ${id}: no run state`);
      return;
    }
    if (o.stop?.()) return;
    await o.sleep(500);
  }
}

/**
 * What a run does between two FRs, in one line. Undefined where it is at work on something it does
 * not name (a fetch, a choice): it waits for the next FR only while it pauses.
 */
function between(repo: Repo): string | undefined {
  if (!readLiveLock(repo)) return 'no run is active; waiting for one';
  const activity = readActivity(repo);
  if (activity) return nowSince(activity);
  const waits = readWatch(repo)?.message;
  return waits === undefined ? undefined : `waiting for the next FR; the run says: ${waits}`;
}

/**
 * Follows the FR in progress, then the next one, until `stop` (Ctrl-C ends the process). Between
 * two FRs it prints what the run does or waits for, once, and again when that changes.
 */
export async function followAll(ctx: Ctx, repo: Repo, o: FollowOptions): Promise<void> {
  let said: string | undefined;
  for (;;) {
    // Without a living run that holds the lock, an FR left on `running` is followed by nobody.
    const id = readLiveLock(repo) ? frStates(repo).find((s) => s.status === 'running')?.id : undefined;
    if (id) {
      said = undefined;
      await follow(ctx, repo, id, o);
    } else {
      const now = between(repo);
      if (now !== undefined && now !== said) ctx.out.print(now);
      said = now ?? said;
    }
    if (o.stop?.()) return;
    await o.sleep(1000);
  }
}

export const watch: Command = {
  name: 'watch',
  usage: 'watch [<id>] [--raw]',
  summary: 'follow what the sessions of an FR do, in plain words, --raw with the commands themselves; without an ID one FR after the other, until Ctrl-C',
  writes: false,
  async run(ctx, args) {
    const { flags, positionals } = parse('watch', args, { raw: { type: 'boolean' } }, { min: 0, max: 1 });
    const repo = await locateRepo(ctx);
    const given = positionals[0];
    if (given !== undefined && !/^[0-9]{4}$/.test(given)) throw new UsageError(`watch: '${given}' is not an FR ID such as 0001`);
    const raw = flags['raw'] === true;
    const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    if (given === undefined) {
      ctx.out.print('following every FR; Ctrl-C ends it');
      await followAll(ctx, repo, { sleep, raw });
      return EXIT.ok;
    }
    await follow(ctx, repo, given, { sleep, raw });
    return EXIT.ok;
  },
};
