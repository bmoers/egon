// egon notify-test
//
// Sends one test notification the way `run` would (channels.local.notify in
// egon.local.md, auto when not set) and says which way it took; with channels.telegram,
// also a real message to the registered person. Read-only.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { LOCAL_PATH, loadLocal } from '../local.ts';
import { LocalChannel, LSREGISTER } from '../local-channel.ts';
import { locateRepo } from '../repo.ts';
import { personMessages } from './run.ts';
import { openTelegram, TelegramError } from '../telegram.ts';
import { Keychain } from '../wrap/keychain.ts';

/** What to do when macOS does not let terminal-notifier notify. */
export const TERMINAL_NOTIFIER_HELP = [
  'Notifications are not authorized for terminal-notifier.',
  'Run `terminal-notifier -diagnose` for details.',
  'If it was installed with Homebrew and does not appear in System Settings > Notifications, register the bundled app with LaunchServices and send one notification:',
  `\`${LSREGISTER} -f "$(realpath "$(brew --prefix terminal-notifier)")/terminal-notifier.app"\``,
  '`terminal-notifier -title egon -message "Permission test"`',
  'Then allow notifications in System Settings, with the alert style Banners.',
  `If macOS still does not ask, set channels.local.notify: osascript in ${LOCAL_PATH}.`,
].join('\n');

/** What a person sees when a Focus is on: the notice only in Notification Center. */
export const FOCUS_HINT = 'If it shows only in Notification Center, without a banner or a sound, a Focus is on: turn it off, or allow the notifier in the Focus.';

export const notifyTest: Command = {
  name: 'notify-test',
  usage: 'notify-test',
  summary: 'send a test notification and show how notifications are delivered',
  writes: false,
  async run(ctx, args) {
    parse('notify-test', args, {}, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    const settings = loadLocal(repo).settings;
    const m = await personMessages(ctx, repo, settings);
    const local = new LocalChannel(ctx, repo, { notify: settings.localChannel?.notify ?? 'auto', notifyM: m });
    await local.start();
    let failed: string | undefined;
    try {
      try {
        await local.notifyTest();
      } catch (error) {
        failed = (error as Error).message;
      }
      ctx.out.print(`notifications: ${local.notifier}${settings.localChannel || settings.telegram ? '' : ' (channels.local is not set in .claude/egon.local.md; run uses only the terminal)'}`);
      // The notifier ended badly: nothing showed (live: macOS refused terminal-notifier).
      if (failed) ctx.out.print(`notifications: ${failed}; set channels.local.notify to another value in ${LOCAL_PATH} (osascript, terminal, off)`);
      // terminal-notifier failed, also when auto went on with osascript: macOS has usually never
      // asked for its permission (terminal-notifier -diagnose: "not requested yet", live
      // 2026-12-02). Launching its app once makes macOS ask.
      if (/terminal-notifier failed/.test(failed ?? local.notifier)) ctx.out.print(TERMINAL_NOTIFIER_HELP);
      // A Focus delivers silently, and nothing a notifier can read says so (live, 2026-12-02).
      if (!failed && !/^off$|not installed/.test(local.notifier)) ctx.out.print(FOCUS_HINT);
    } finally {
      await local.close();
    }
    if (settings.telegram) {
      const telegram = await openTelegram(ctx, repo, settings.telegram, m, new Keychain(ctx.config.env));
      try {
        await telegram.test();
        ctx.out.print(`telegram: a test message went to ${settings.telegram.chatId !== undefined ? `the group ${settings.telegram.chatId}` : `user ${settings.telegram.userId}`}`);
      } catch (error) {
        // 403: the person blocked the bot (live, 01.12.2026), or never started a chat with it.
        const forbidden = error instanceof TelegramError && error.status === 403;
        const bot = `@${settings.telegram.bot ?? 'the bot'}`;
        ctx.out.print(`telegram: ${(error as Error).message}${forbidden ? `; in Telegram, unblock ${bot}, or send it /start if you never did` : ''}`);
        return EXIT.failed;
      }
    }
    return failed ? EXIT.failed : EXIT.ok;
  },
};
