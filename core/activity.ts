// What a run is doing right now, and since when (FR 0054, spec channels/run-activity). Work that
// lasts and has no output of its own goes through `during`: the run state holds what it is until it
// ends, and the terminal of the run says it once it has lasted five seconds, and how it ended.
// egon watch, egon status and the local page read that record; none of them guesses from a stage
// or a log.
//
// Information only: nothing decides on it, it is no notice, and a record that cannot be written
// changes nothing else about the run. Only `egon run` keeps one (Ctx.activities); for any other
// command `during` is the work alone.
import type { Ctx } from './context.ts';
import { duration, look, outcome } from './form.ts';
import type { Repo } from './repo.ts';
import { clearOwnActivity, setActivity, type Activity } from './runstate.ts';
import { oneLine } from './text.ts';

/** From here on the terminal says it: a look that finds nothing new is shorter. */
const SHOWN_AFTER_S = 5;

export type Doing = Omit<Activity, 'pid' | 'since'>;

/** Names what is still open, for a wait for checks; each call replaces the names before. */
export type SayOpen = (names: readonly string[]) => void;

const words = (a: Doing) => `${a.what}${a.open && a.open.length > 0 ? `, open: ${a.open.join(', ')}` : ''}`;

/** What the run does, with its FR: `FR 0001: verify`. */
export const activityWords = (a: Doing) => `${a.fr === undefined ? '' : `FR ${a.fr}: `}${words(a)}`;
const nowLine = (a: Doing) => `now: ${activityWords(a)}${a.limitSeconds === undefined ? '' : `, at most ${duration(a.limitSeconds)}`}`;
/** The line of egon watch and egon status. */
export const nowSince = (a: Activity) => `${nowLine(a)}, since ${a.since}`;

/** Runs `work` as what the run is doing; `passed` says of its result whether it ended well. */
export function during<T>(ctx: Ctx, doing: Doing, work: (open: SayOpen) => Promise<T>, passed: (result: T) => boolean = () => true): Promise<T> {
  return ctx.activities ? ctx.activities.during(doing, work, passed) : work(() => undefined);
}

export class RunActivities {
  readonly #ctx: Pick<Ctx, 'out' | 'config' | 'now'>;
  readonly #repo: Repo;
  #busy = false;

  constructor(ctx: Pick<Ctx, 'out' | 'config' | 'now'>, repo: Repo) {
    this.#ctx = ctx;
    this.#repo = repo;
  }

  async during<T>(doing: Doing, work: (open: SayOpen) => Promise<T>, passed: (result: T) => boolean = () => true): Promise<T> {
    // A part of what the run says already, as `uat` within the cycle of its instance.
    if (this.#busy) return work(() => undefined);
    this.#busy = true;
    const { out } = this.#ctx;
    const began = this.#ctx.now();
    let now: Activity = { pid: process.pid, since: began.toISOString(), ...clean(doing) };
    let shown = false;
    const elapsed = () => Math.max(0, Math.floor((this.#ctx.now().getTime() - began.getTime()) / 1000));
    const show = () => {
      if (!shown) out.print(`  ${nowLine(now)}`);
      shown = true;
    };
    this.#keep(now);
    const timer = setTimeout(show, SHOWN_AFTER_S * 1000);
    let ok = false;
    try {
      const result = await work((open) => {
        // Also what the timer had no time for: a busy process, a Mac that slept.
        if (elapsed() >= SHOWN_AFTER_S) show();
        const next = { ...now, ...clean({ ...doing, open }) };
        if (words(next) === words(now)) return;
        now = next;
        this.#keep(now);
      });
      ok = passed(result);
      return result;
    } finally {
      clearTimeout(timer);
      this.#busy = false;
      attempt(() => clearOwnActivity(this.#repo));
      if (elapsed() >= SHOWN_AFTER_S) show();
      if (shown) out.print(`  ${outcome(ok ? 'ok' : 'fail', `${words(now)} (${duration(elapsed())})`, look(this.#ctx))[0]}`);
    }
  }

  #keep(activity: Activity): void {
    attempt(() => setActivity(this.#repo, activity));
  }
}

/** A check's name is GitHub's, not egon's: one line without control characters, each name once. */
function clean(doing: Doing): Doing {
  return doing.open === undefined ? doing : { ...doing, open: [...new Set(doing.open.map((name) => oneLine(name)))] };
}

function attempt(write: () => void): void {
  try {
    write();
  } catch {
    // The run goes on without it; whoever looks sees no activity, or an older one of this run.
  }
}
