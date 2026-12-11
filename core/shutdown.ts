// Stopping egon with Ctrl-C (SIGINT) or SIGTERM. Since run watches instead of ending (ADR-002
// §2.3), Ctrl-C is how a person ends it. Without this, Node ends at once: the process groups
// egon started (a Claude session, a profile command) run on in their own groups, and the lock
// and watch.json stay behind (live, 2026-12-02). Installed once, by bin/egon's entry only.
//
// With the test stage local, an instance may be up: its `down` runs before egon ends, for at
// most 60 seconds (ADR-004 §2.2); under launchd the daemon's ExitTimeOut is 90 (ADR-010 §2.6).
// Meanwhile nothing new starts (proc.ts), and a second Ctrl-C ends egon at once.
import { killAll, stopStarting } from './wrap/proc.ts';

/** How long cleanups that take time get on a signal, in all (ADR-004 §2.2). */
export const LASTING_MS = 60_000;

const cleanups: (() => void)[] = [];
const lasting = new Map<string, () => Promise<unknown>>();
let installed = false;

/** Runs on SIGINT and SIGTERM, after the child process groups got SIGTERM; last added first. */
export function onShutdown(cleanup: () => void): void {
  cleanups.push(cleanup);
}

/**
 * Runs on SIGINT and SIGTERM before the cleanups above, all together within LASTING_MS: a
 * `down` of the stage local. One per key, so an instance is cleaned up once; returns a function
 * that removes it again. A second registration under a key that has one changes nothing.
 */
export function onShutdownLasting(key: string, cleanup: () => Promise<unknown>): () => void {
  // Registered already, by the run around a cycle: that one stays, and so does its removal.
  if (lasting.has(key)) return () => undefined;
  lasting.set(key, cleanup);
  return () => {
    if (lasting.get(key) === cleanup) lasting.delete(key);
  };
}

/** What a signal does; exported for tests, which call it without ending the process. */
export async function stopOn(signal: string, say: (text: string) => void, limitMs = LASTING_MS): Promise<void> {
  stopStarting(signal);
  killAll('SIGTERM');
  if (lasting.size > 0) {
    say(`egon: stopping (${signal}); cleaning up first, at most ${Math.round(limitMs / 1000)} s`);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...lasting.values()].map((cleanup) => cleanup())), new Promise((resolve) => (timer = setTimeout(resolve, limitMs)))]);
    clearTimeout(timer);
    // A cleanup still running does not outlive egon.
    killAll('SIGKILL');
  }
  for (const cleanup of [...cleanups].reverse()) {
    try {
      cleanup();
    } catch {
      // One cleanup that fails must not keep the others from running.
    }
  }
  say(`egon: stopped (${signal})`);
}

export function installShutdown(say: (text: string) => void = (text) => process.stderr.write(`${text}\n`)): void {
  if (installed) return;
  installed = true;
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.once(signal, () => {
      void stopOn(signal, say).finally(() => process.exit(code));
    });
  }
}
