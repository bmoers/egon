// egon telegram link
//
// Shows who has sent /start to this repository's bot in a private chat, with name and user ID,
// so the person can confirm the ID before it goes into .claude/egon.local.md (ADR-008;
// Boris, 01.12.2026). Reads updates without confirming any (offset 0, no long wait), so the
// next run still sees them. The token comes from the Keychain, or from the file
// channels.telegram.token names, and is never shown; the setup skill runs this and never sees it
// either. Read-only.
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT, step, UsageError } from '../errors.ts';
import { originRepoName } from '../github/client.ts';
import { loadLocal, LOCAL_PATH, TELEGRAM_TOKEN_SERVICE } from '../local.ts';
import { locateRepo } from '../repo.ts';
import { KEYCHAIN } from '../secret.ts';
import { botApi, telegramAccount, type TgUser } from '../telegram.ts';
import { yourTurn } from '../text.ts';
import { Keychain } from '../wrap/keychain.ts';

export function telegramCommand(keychainOf: (env: Readonly<Record<string, string>>) => Keychain = (env) => new Keychain(env)): Command {
  return {
    name: 'telegram',
    usage: 'telegram link',
    summary: "show who sent /start to this repository's bot, to confirm the user ID",
    writes: false,
    async run(ctx, args) {
      const { positionals } = parse('telegram', args, {}, { min: 1, max: 1 });
      if (positionals[0] !== 'link') throw new UsageError('telegram knows one action: link');
      const repo = await locateRepo(ctx);
      const name = await originRepoName(ctx, repo);
      const account = telegramAccount(name);
      // Before user_id is known: channels.telegram may hold only the token.
      const token = loadLocal(repo).settings.telegram?.token ?? KEYCHAIN;
      const api = await botApi(ctx, repo, keychainOf(ctx.config.env), token, name);
      const me = await api.getMe();
      if ((await api.getWebhookInfo()).url !== '') {
        throw new UsageError(`the bot @${me.username} has a webhook; getUpdates does not work while one is set`, {
          steps: [step("Delete the webhook with the Bot API's deleteWebhook.")],
          again: true,
        });
      }
      const updates = await api.getUpdates(0, 0);
      const people = new Map<number, TgUser>();
      for (const u of updates) {
        const msg = u.message;
        if (msg?.from && msg.chat.type === 'private' && /^\/start\b/.test(msg.text ?? '')) people.set(msg.from.id, msg.from);
      }
      ctx.out.print(`bot @${me.username} of ${account} (token ${token.kind === 'file' ? `in ${token.path}` : `in the Keychain as ${TELEGRAM_TOKEN_SERVICE}`}, not shown)`);
      if (people.size === 0) {
        ctx.out.print(
          ['nobody has sent /start yet.', ...yourTurn({
            where: 'In Telegram, then in this terminal:',
            steps: [{ say: `Open https://t.me/${me.username ?? ''} and send /start to the bot.` }, { say: 'Then see who sent it, to confirm your user ID:', copy: ['egon telegram link'] }],
          })].join('\n'),
        );
        return EXIT.refused;
      }
      for (const p of people.values()) {
        const full = [p.first_name, p.last_name].filter((s) => s).join(' ');
        ctx.out.print(`/start from ${full || '(no name)'}${p.username ? ` (@${p.username})` : ''}, user ID ${p.id}`);
      }
      const first = [...people.values()][0];
      const tokenLine = token.kind === 'file' ? `\n    token: file:${token.path}` : '';
      ctx.out.print(`after the person confirms the name, in ${LOCAL_PATH}:\nchannels:\n  telegram:\n    user_id: "${first?.id ?? ''}"\n    bot: ${me.username ?? ''}${tokenLine}`);
      return EXIT.ok;
    },
  };
}
