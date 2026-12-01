// egon notify-test
//
// Sends one test notification the way `run` would (channels.local.notify in
// egon.local.md, auto when not set) and says which way it took; with channels.telegram,
// also a real message to the registered person. Read-only.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT } from '../errors.ts';
import { loadLocal } from '../local.ts';
import { LocalChannel } from '../local-channel.ts';
import { locateRepo } from '../repo.ts';
import { personMessages } from './run.ts';
import { openTelegram, TelegramError } from '../telegram.ts';
import { Keychain } from '../wrap/keychain.ts';

export const notifyTest: Command = {
  name: 'notify-test',
  usage: 'notify-test',
  summary: 'send a test notification and show which way notifications take',
  writes: false,
  async run(ctx, args) {
    parse('notify-test', args, {}, { min: 0, max: 0 });
    const repo = await locateRepo(ctx);
    const settings = loadLocal(repo).settings;
    const m = await personMessages(ctx, repo, settings);
    const local = new LocalChannel(ctx, repo, { notify: settings.localChannel?.notify ?? 'auto', m });
    await local.start();
    try {
      await local.notifyTest();
      ctx.out.print(`notifications: ${local.notifier}${settings.localChannel || settings.telegram ? '' : ' (channels.local is not set in .claude/egon.local.md; run uses only the terminal)'}`);
    } finally {
      await local.close();
    }
    if (settings.telegram) {
      const telegram = await openTelegram(ctx, repo, settings.telegram, m, new Keychain(ctx.config.env));
      try {
        await telegram.test();
        ctx.out.print(`telegram: a test message went to user ${settings.telegram.userId}`);
      } catch (error) {
        // 403: the person blocked the bot (live, 01.12.2026), or never started a chat with it.
        const forbidden = error instanceof TelegramError && error.status === 403;
        const bot = `@${settings.telegram.bot ?? 'the bot'}`;
        ctx.out.print(`telegram: ${(error as Error).message}${forbidden ? `; in Telegram, unblock ${bot}, or send it /start if you never did` : ''}`);
        return EXIT.failed;
      }
    }
    return EXIT.ok;
  },
};
