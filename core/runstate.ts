// Run-level state under <git common dir>/egon/: the lock (one egon per repository,
// ADR-002 §2.3), the halt of the queue after stop condition 9 (ADR-005 §2.2), and the event
// log. The halt is one of the four values only the run state holds (ADR-001 §2).
import { appendFileSync, closeSync, openSync, readFileSync, readSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { Failure, Refused } from './errors.ts';
import { INSTANCE_NAME } from './local.ts';
import type { Repo } from './repo.ts';
import { stateDirOf, stateModes, writeAtomic, type Need } from './state.ts';

export interface LockInfo {
  readonly pid: number;
  readonly host: string;
  readonly command: string;
  readonly since: string;
}

function ensureStateDir(repo: Repo): void {
  stateDirOf(repo, repo.stateDir);
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to someone else; it still holds the lock.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function readLock(repo: Repo): LockInfo | undefined {
  try {
    return JSON.parse(readFileSync(join(repo.stateDir, 'lock'), 'utf8')) as LockInfo;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Failure(`cannot read the lock in ${repo.stateDir}: ${(error as Error).message}`);
  }
}

/** The lock while its process lives; one a killed run left holds nothing. */
export function readLiveLock(repo: Repo): LockInfo | undefined {
  const lock = readLock(repo);
  return lock && processAlive(lock.pid) ? lock : undefined;
}

/**
 * Takes the lock of the repository for `command`; returns the function that releases it. A
 * lock whose process is gone is taken over and logged. Refused while another process lives.
 */
export function acquireLock(repo: Repo, command: string, now: Date): () => void {
  ensureStateDir(repo);
  const path = join(repo.stateDir, 'lock');
  const mine: LockInfo = { pid: process.pid, host: hostname(), command, since: now.toISOString() };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(path, `${JSON.stringify(mine)}\n`, { flag: 'wx', mode: 0o600 });
      return () => {
        if (readLock(repo)?.pid === process.pid) unlinkSync(path);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const held = readLock(repo);
    if (held && held.pid !== process.pid && held.host === hostname() && processAlive(held.pid)) {
      throw new Refused(
        `another egon process holds this repository: '${held.command}', pid ${held.pid}, since ${held.since}`,
      );
    }
    appendEvent(repo, now, { event: 'lock_taken_over', detail: held ? JSON.stringify(held) : 'unreadable lock' });
    unlinkSync(path);
  }
  throw new Failure(`cannot take the lock ${path}`);
}

/** Removes the lock when this process holds it: on Ctrl-C, where no finally runs. */
export function releaseOwnLock(repo: Repo): void {
  if (readLock(repo)?.pid === process.pid) unlinkSync(join(repo.stateDir, 'lock'));
}

/** Runs `work` while holding the lock. */
export async function withLock<T>(repo: Repo, command: string, now: Date, work: () => Promise<T>): Promise<T> {
  const release = acquireLock(repo, command, now);
  try {
    return await work();
  } finally {
    release();
  }
}

export interface Halt {
  readonly fr: string;
  readonly reason: string;
  readonly at: string;
  readonly mergeSha?: string;
  /** checks: red checks on the merge commit, which resume looks at again; post_merge: the command. */
  readonly cause?: 'checks' | 'post_merge';
  /** The commands a person runs to re-run the failed GitHub Actions jobs, when there are any. */
  readonly rerun?: readonly string[];
}

export function readHalt(repo: Repo): Halt | undefined {
  try {
    return JSON.parse(readFileSync(join(repo.stateDir, 'halt.json'), 'utf8')) as Halt;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    // An unreadable halt is still a halt: never start the next FR on a guess.
    throw new Failure(`the halt file in ${repo.stateDir} cannot be read: ${(error as Error).message}`);
  }
}

export function setHalt(repo: Repo, halt: Halt): void {
  ensureStateDir(repo);
  writeAtomic(join(repo.stateDir, 'halt.json'), `${JSON.stringify(halt, null, 2)}\n`, stateModes(repo).file);
}

/**
 * The last time a run ended on an unexpected error. Autonomous, launchd starts the run again a
 * few minutes later, and it may end the same way: the error is said once and kept here, where
 * egon status shows it (second Mac, 2026-12-05: "Failed" every five minutes, and status said
 * nothing). Gone once a run gets as far as watching again.
 */
export interface LastFailure {
  readonly at: string;
  readonly fr?: string;
  readonly message: string;
  /** When this same end came first, and when it was last said to the channels. */
  readonly since?: string;
  readonly said?: string;
  /** How many runs in a row ended so on this FR (FR 0058); taken off the record while the next run goes. */
  readonly times?: number;
}

export function readLastFailure(repo: Repo): LastFailure | undefined {
  try {
    return JSON.parse(readFileSync(join(repo.stateDir, 'last-failure.json'), 'utf8')) as LastFailure;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Failure(`the last failure in ${repo.stateDir} cannot be read: ${(error as Error).message}`);
  }
}

export function setLastFailure(repo: Repo, failure: LastFailure): void {
  ensureStateDir(repo);
  writeAtomic(join(repo.stateDir, 'last-failure.json'), `${JSON.stringify(failure, null, 2)}\n`, stateModes(repo).file);
}

export function clearLastFailure(repo: Repo): void {
  rmSync(join(repo.stateDir, 'last-failure.json'), { force: true });
}

/** Lifts the halt; only `egon resume`, called by a person, does this. */
export function clearHalt(repo: Repo): Halt | undefined {
  const halt = readHalt(repo);
  if (halt) unlinkSync(join(repo.stateDir, 'halt.json'));
  return halt;
}

/**
 * While run watches (ADR-002 §2.3): why it waits and when it looks again. The local page shows
 * it; nothing decides on it. Gone when the run goes on or ends.
 */
export interface Watch {
  readonly since: string;
  readonly next: string;
  readonly end: string;
  readonly message: string;
}

export function readWatch(repo: Repo): Watch | undefined {
  try {
    return JSON.parse(readFileSync(join(repo.stateDir, 'watch.json'), 'utf8')) as Watch;
  } catch {
    return undefined;
  }
}

export function setWatch(repo: Repo, watch: Watch): void {
  ensureStateDir(repo);
  writeAtomic(join(repo.stateDir, 'watch.json'), `${JSON.stringify(watch, null, 2)}\n`, stateModes(repo).file);
}

export function clearWatch(repo: Repo): void {
  try {
    unlinkSync(join(repo.stateDir, 'watch.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/**
 * What `egon run` is doing now, in egon's words, and since when (FR 0054, core/activity.ts). For a
 * person to see; nothing decides on it. Gone when the work ends, whatever ends it.
 */
export interface Activity {
  /** The run that wrote it: what a killed one left counts for nobody. */
  readonly pid: number;
  readonly since: string;
  readonly what: string;
  readonly fr?: string;
  /** The checks without a result yet, for a wait for checks. */
  readonly open?: readonly string[];
  readonly limitSeconds?: number;
  /** A session, which egon watch shows by its own lines. */
  readonly session?: true;
}

const activityPath = (repo: Repo) => join(repo.stateDir, 'activity.json');

function storedActivity(repo: Repo): Activity | undefined {
  try {
    const a = JSON.parse(readFileSync(activityPath(repo), 'utf8')) as Partial<Record<keyof Activity, unknown>> | null;
    const sound =
      typeof a?.pid === 'number' &&
      typeof a.since === 'string' &&
      ISO_TIME.test(a.since) &&
      typeof a.what === 'string' &&
      (a.fr === undefined || (typeof a.fr === 'string' && /^[0-9]{4}$/.test(a.fr))) &&
      (a.open === undefined || (Array.isArray(a.open) && a.open.every((name) => typeof name === 'string'))) &&
      (a.limitSeconds === undefined || typeof a.limitSeconds === 'number');
    return sound ? (a as Activity) : undefined;
  } catch {
    return undefined;
  }
}

/** The activity of the run that holds the lock and is alive; what another run left is none. */
export function readActivity(repo: Repo): Activity | undefined {
  const activity = storedActivity(repo);
  if (!activity) return undefined;
  try {
    return readLiveLock(repo)?.pid === activity.pid ? activity : undefined;
  } catch {
    return undefined;
  }
}

export function setActivity(repo: Repo, activity: Activity): void {
  ensureStateDir(repo);
  writeAtomic(activityPath(repo), `${JSON.stringify(activity)}\n`, stateModes(repo).file);
}

export function clearActivity(repo: Repo): void {
  rmSync(activityPath(repo), { force: true });
}

/** Removes the activity unless another process wrote it: on a signal, and when the work ends. */
export function clearOwnActivity(repo: Repo): void {
  if (storedActivity(repo)?.pid === process.pid) clearActivity(repo);
}

/** A fr/<id> on origin that has no run state here, as the last run saw it (ADR-013 §2.5). */
export interface ElsewhereFr {
  readonly id: string;
  /** The instance its reservation commit names; absent for a branch without one. */
  readonly instance?: string;
  /** The reservation commit's date. */
  readonly since?: string;
  /** It names this instance: its run state was lost here, or another checkout has the same name. */
  readonly mine?: true;
  /** Left behind, as the last run saw it: older than 24 hours and no open pull request (ADR-013 §2.7). */
  readonly left?: true;
  /** A run of this checkout named it as left behind: said once per reservation, across starts (FR 0029). */
  readonly told?: true;
}

/** What `egon status` and the page show of origin without asking it: the run's last look. */
export interface Elsewhere {
  readonly lookedAt: string;
  readonly frs: readonly ElsewhereFr[];
}

const ISO_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$/;

export function readElsewhere(repo: Repo): Elsewhere | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(repo.stateDir, 'elsewhere.json'), 'utf8')) as { lookedAt?: unknown; frs?: unknown };
    if (typeof raw.lookedAt !== 'string' || !ISO_TIME.test(raw.lookedAt) || !Array.isArray(raw.frs)) return undefined;
    const frs: ElsewhereFr[] = [];
    for (const f of raw.frs as { id?: unknown; instance?: unknown; since?: unknown; mine?: unknown; left?: unknown; told?: unknown }[]) {
      if (typeof f !== 'object' || f === null || typeof f.id !== 'string' || !/^[0-9]{4}$/.test(f.id)) continue;
      frs.push({
        id: f.id,
        ...(typeof f.instance === 'string' && INSTANCE_NAME.test(f.instance) ? { instance: f.instance } : {}),
        ...(typeof f.since === 'string' && ISO_TIME.test(f.since) ? { since: f.since } : {}),
        ...(f.mine === true ? { mine: true as const } : {}),
        ...(f.left === true ? { left: true as const } : {}),
        ...(f.told === true ? { told: true as const } : {}),
      });
    }
    return { lookedAt: raw.lookedAt, frs };
  } catch {
    return undefined;
  }
}

/** Kept only while there is something to show: without such a branch the file goes. */
export function setElsewhere(repo: Repo, elsewhere: Elsewhere): void {
  const path = join(repo.stateDir, 'elsewhere.json');
  if (elsewhere.frs.length === 0) {
    rmSync(path, { force: true });
    return;
  }
  ensureStateDir(repo);
  writeAtomic(path, `${JSON.stringify(elsewhere, null, 2)}\n`, stateModes(repo).file);
}

export interface EventEntry {
  readonly event: string;
  readonly fr?: string;
  readonly detail?: string;
  /** A notice's next step and link, so the page can show it after a restart (FR 0003). */
  readonly next?: string;
  readonly link?: string;
  /** A notice said again: since when its state lasts, the time of the first one (ADR-008 §2.3). */
  readonly since?: string;
  /** What a pull request that waits needs from a person (FR 0053). */
  readonly needs?: Need;
}

/** How far back the page looks in events.jsonl for the notices of earlier runs (FR 0003). */
const NOTICE_TAIL = 512 * 1024;

/**
 * The last `limit` notices in events.jsonl (`notice:<event>`), oldest first, from its end only.
 * A line that is no JSON, or a line cut at the start of the end read, is left out.
 */
export function readNoticeEvents(repo: Repo, limit: number): (EventEntry & { readonly at: string })[] {
  let text: string;
  let fd: number | undefined;
  try {
    const path = join(repo.stateDir, 'events.jsonl');
    const size = statSync(path).size;
    const start = Math.max(0, size - NOTICE_TAIL);
    const buffer = Buffer.alloc(size - start);
    fd = openSync(path, 'r');
    readSync(fd, buffer, 0, buffer.length, start);
    text = buffer.toString('utf8');
    // A line cut at the start of what was read is left out.
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const found: (EventEntry & { readonly at: string })[] = [];
  for (const line of text.split('\n')) {
    try {
      const entry = JSON.parse(line) as Partial<EventEntry & { at: string }>;
      if (typeof entry.event === 'string' && entry.event.startsWith('notice:') && typeof entry.at === 'string') {
        found.push(entry as EventEntry & { at: string });
      }
    } catch {
      // A broken line: the page starts anyway.
    }
  }
  return found.slice(-limit);
}

/** Appends one line to events.jsonl: the log of everything the core did. */
export function appendEvent(repo: Repo, now: Date, entry: EventEntry): void {
  ensureStateDir(repo);
  appendFileSync(join(repo.stateDir, 'events.jsonl'), `${JSON.stringify({ at: now.toISOString(), ...entry })}\n`, {
    mode: stateModes(repo).file,
  });
}
