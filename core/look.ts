// "Look again now" on the local page (FR 0007): ends a watching run's pause early, so a person
// who has just approved or merged on GitHub need not wait up to two minutes for the next look.
// It approves, merges and answers nothing; the run looks at GitHub again as after a full pause.

/** A sleep that ends early when the signal aborts. */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export class LookAgain {
  readonly #minGapMs: number;
  #wake: (() => void) | undefined;
  #last = Number.NEGATIVE_INFINITY;

  /** Requests closer together than `minGapMs` count as one. */
  constructor(minGapMs = 10_000) {
    this.#minGapMs = minGapMs;
  }

  /** The run's watch pause: `sleep(ms)`, ended at once by `request`. */
  async pause(ms: number, sleep: Sleep): Promise<void> {
    const stop = new AbortController();
    const woken = new Promise<void>((resolve) => {
      this.#wake = resolve;
    });
    // A sleep that rejects on abort must not become an unhandled rejection after the race.
    const slept = sleep(ms, stop.signal).catch(() => undefined);
    try {
      await Promise.race([slept, woken]);
    } finally {
      this.#wake = undefined;
      stop.abort();
    }
  }

  /** True while the run pauses between two looks. */
  get pausing(): boolean {
    return this.#wake !== undefined;
  }

  /** Ends the pause; false when there is none, or when the last request was too recent. */
  request(nowMs: number): boolean {
    if (!this.#wake || nowMs - this.#last < this.#minGapMs) return false;
    this.#last = nowMs;
    this.#wake();
    return true;
  }
}
