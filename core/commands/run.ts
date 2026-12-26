// egon run
//
// The loop of the core (ADR-002): works the queue until nothing can be taken or a state waits
// for a person. Holds the lock of the repository the whole time; a lock whose process is gone
// is taken over with a notice. Started by a person, or by launchd when autonomous (Phase 3).
// The channels come from .claude/egon.local.md; the terminal always gets every notice,
// in the language of the person (egon.local.md, else the profile).
import { parse } from '../args.ts';
import { ConsoleChannel, labelOf, type Channel } from '../channels.ts';
import type { Command } from '../cli.ts';
import type { Ctx } from '../context.ts';
import { EXIT } from '../errors.ts';
import { connect } from '../github/identity.ts';
import { MESSAGES, messages, type Messages } from '../i18n.ts';
import { loadLocal, type LocalSettings } from '../local.ts';
import { LocalChannel } from '../local-channel.ts';
import { LookAgain } from '../look.ts';
import { loadBaseProfile, type Repo, locateRepo } from '../repo.ts';
import { defaultDeps, runQueue, staleLock } from '../run.ts';
import { clearOwnActivity, clearWatch, processAlive, releaseOwnLock, withLock } from '../runstate.ts';
import { onShutdown } from '../shutdown.ts';
import { openTelegram } from '../telegram.ts';
import { busyClaim } from '../tools.ts';
import { Keychain } from '../wrap/keychain.ts';

/** The person's language: egon.local.md, else the profile on the base as it is now. */
export async function personMessages(ctx: Ctx, repo: Repo, settings: LocalSettings): Promise<Messages> {
  if (settings.language) return messages(settings.language);
  try {
    return messages((await loadBaseProfile(ctx, repo)).profile.language);
  } catch {
    return messages('en');
  }
}

/**
 * The catalogs of a run (ADR-008, FR 0005): the page and the terminal in English, the notices'
 * lines and next steps included; desktop notifications and Telegram, which reach the person away
 * from the terminal, in their language.
 */
export async function runCatalogs(ctx: Ctx, repo: Repo, settings: LocalSettings): Promise<{ readonly page: Messages; readonly person: Messages }> {
  return { page: MESSAGES.en, person: await personMessages(ctx, repo, settings) };
}

/** What a signal's cleanup takes away of this run: its claim, its watch, its activity and its lock. */
export function leaveNothing(ctx: Pick<Ctx, 'config'>, repo: Repo): void {
  busyClaim(repo, ctx.config.hostRoot)?.clearOwn();
  clearWatch(repo);
  try {
    clearOwnActivity(repo);
  } catch {
    // It is for a person to see only; the lock below still has to go.
  }
  releaseOwnLock(repo);
}

export const run: Command = {
  name: 'run',
  usage: 'run [--once]',
  summary: 'work the queue FR by FR, then wait for more (watch: false or --once: end instead)',
  writes: true,
  async run(ctx, args) {
    const { flags } = parse('run', args, { once: { type: 'boolean' } }, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    const stale = staleLock(repo, processAlive);
    const settings = loadLocal(repo).settings;
    const { page: m, person } = await runCatalogs(ctx, repo, settings);
    // While watching, the page can end the pause between two looks (FR 0007).
    const look = flags['once'] !== true && settings.watch ? new LookAgain() : undefined;
    const channels: Channel[] = [new ConsoleChannel(ctx, m)];
    let local: LocalChannel | undefined;
    if (settings.localChannel) {
      local = new LocalChannel(ctx, repo, { ...(settings.localChannel.port === undefined ? {} : { port: settings.localChannel.port }), notify: settings.localChannel.notify, m, notifyM: person, ...(look ? { look } : {}) });
      channels.push(local);
    }
    // A missing token or a wrong bot stops the run before it starts, not at the first question.
    if (settings.telegram) channels.push(await openTelegram(ctx, repo, settings.telegram, person, new Keychain(ctx.config.env)));
    // Ctrl-C is how a watching run ends.
    onShutdown(() => leaveNothing(ctx, repo));
    try {
      const result = await withLock(repo, 'run', ctx.now(), async () => {
        if (local) {
          // The URL holds the key: the terminal and the one `open location` on stdin get it.
          ctx.out.print(`${m.localPage}: ${await local.start()}`);
          await local.openPage().catch(() => undefined);
        }
        const deps = { ...defaultDeps(ctx, repo, channels, (profile) => connect(ctx, repo, profile), m), ...(look ? { look } : {}) };
        return runQueue(ctx, repo, flags['once'] === true ? { ...deps, once: true } : deps, stale);
      });
      ctx.out.print(`run ended: ${labelOf(result.end, result.needs)}: ${result.message}`);
      return result.end === 'idle' || result.end === 'waiting_approval' || result.end === 'updated' || result.end === 'conversation' ? EXIT.ok : result.end === 'refused' ? EXIT.refused : EXIT.failed;
    } finally {
      await local?.close();
    }
  },
};
