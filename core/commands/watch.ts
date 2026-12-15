// egon watch [<id>]
//
// Follows what the sessions of an FR do, readable, from their logs (core/session-log.ts): how a
// session starts, its tool calls and text, how it ends; then the next session of the FR. Without
// an ID, the FR in progress. Ends when the FR no longer runs, when no run holds the lock, or with
// Ctrl-C. Read-only: it never touches the run.
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import type { Ctx } from '../context.ts';
import { EXIT, UsageError } from '../errors.ts';
import { parseProfile } from '../profile.ts';
import { locateRepo, type Repo } from '../repo.ts';
import { frStates } from '../run.ts';
import { readLock } from '../runstate.ts';
import { describeEvent, runningSession } from '../session-log.ts';
import { readFrState, readProfileSnapshot, type SessionRecord } from '../state.ts';

export interface FollowOptions {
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

/** Prints what the sessions of FR `id` do until the FR no longer runs. */
export async function follow(ctx: Ctx, repo: Repo, id: string, o: FollowOptions): Promise<void> {
  let current: string | undefined;
  let offset = 0;
  let rest = '';
  for (;;) {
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
      for (const line of lines) for (const text of describeEvent(line)) ctx.out.print(`  ${text}`);
    }
    if (current && !running) {
      current = undefined;
      ctx.out.print('  — session ended');
    }
    if (!running && (state?.status !== 'running' || !readLock(repo))) {
      ctx.out.print(state ? `FR ${id}: ${state.stage} / ${state.status}` : `FR ${id}: no run state`);
      return;
    }
    if (o.stop?.()) return;
    await o.sleep(500);
  }
}

export const watch: Command = {
  name: 'watch',
  usage: 'watch [<id>]',
  summary: 'follow what the sessions of an FR do, in readable form; Ctrl-C ends it',
  writes: false,
  async run(ctx, args) {
    const { positionals } = parse('watch', args, {}, { min: 0, max: 1 });
    const repo = await locateRepo(ctx);
    const given = positionals[0];
    if (given !== undefined && !/^[0-9]{4}$/.test(given)) throw new UsageError(`watch: '${given}' is not an FR ID such as 0001`);
    const id = given ?? frStates(repo).find((s) => s.status === 'running')?.id;
    if (!id) {
      ctx.out.print('no FR is running now; egon status shows where egon stands');
      return EXIT.ok;
    }
    await follow(ctx, repo, id, { sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) });
    return EXIT.ok;
  },
};
