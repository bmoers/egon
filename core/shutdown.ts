// Stopping egon with Ctrl-C (SIGINT) or SIGTERM. Since run watches instead of ending (ADR-002
// §2.3), Ctrl-C is how a person ends it. Without this, Node ends at once: the process groups
// egon started (a Claude session, a profile command) run on in their own groups, and the lock
// and watch.json stay behind (live, 2026-12-02). Installed once, by bin/egon's entry only.
import { killAll } from './wrap/proc.ts';

const cleanups: (() => void)[] = [];
let installed = false;

/** Runs on SIGINT and SIGTERM, after the child process groups got SIGTERM; last added first. */
export function onShutdown(cleanup: () => void): void {
  cleanups.push(cleanup);
}

export function installShutdown(say: (text: string) => void = (text) => process.stderr.write(`${text}\n`)): void {
  if (installed) return;
  installed = true;
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    process.once(signal, () => {
      killAll('SIGTERM');
      for (const cleanup of [...cleanups].reverse()) {
        try {
          cleanup();
        } catch {
          // One cleanup that fails must not keep the others from running.
        }
      }
      say(`egon: stopped (${signal})`);
      process.exit(code);
    });
  }
}
