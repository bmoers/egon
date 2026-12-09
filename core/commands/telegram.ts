// egon telegram link
//
// Shows who has sent /start to this repository's bot in a private chat, with name and user ID,
// and the groups it was added to with who sent /start@<bot> there (ADR-008 §2.2),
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
import { botApi, telegramAccount, type TgChat, type TgUser } from '../telegram.ts';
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
      // A group (ADR-008 §2.2): where the bot was added, and who sent /start@<bot> there.
      const groups = new Map<number, { title: string; people: Map<number, TgUser> }>();
      const moved = new Map<number, number>();
      const group = (chat: TgChat) => {
        const known = groups.get(chat.id);
        if (known) return known;
        const made = { title: chat.title ?? '(no title)', people: new Map<number, TgUser>() };
        groups.set(chat.id, made);
        return made;
      };
      const startFor = new RegExp(`^/start(?:@${me.username ?? ''})?(?:\\s|$)`, 'i');
      for (const u of updates) {
        const msg = u.message;
        if (!msg) continue;
        if (msg.chat.type === 'private') {
          if (msg.from && /^\/start\b/.test(msg.text ?? '')) people.set(msg.from.id, msg.from);
          continue;
        }
        if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') continue;
        if (msg.migrate_to_chat_id !== undefined) moved.set(msg.chat.id, msg.migrate_to_chat_id);
        if (msg.new_chat_members?.some((m) => m.id === me.id)) group(msg.chat);
        // Never on behalf of the group: an anonymous administrator is no person.
        if (msg.from && msg.sender_chat === undefined && !msg.from.is_bot && startFor.test(msg.text ?? '')) group(msg.chat).people.set(msg.from.id, msg.from);
      }
      // A group that became a supergroup: its people under the new ID.
      for (const [from, to] of moved) {
        const old = groups.get(from);
        if (!old) continue;
        groups.delete(from);
        const now = groups.get(to) ?? { title: old.title, people: new Map() };
        for (const [id, p] of old.people) now.people.set(id, p);
        groups.set(to, now);
      }
      ctx.out.print(`bot @${me.username} of ${account} (token ${token.kind === 'file' ? `in ${token.path}` : `in the Keychain as ${TELEGRAM_TOKEN_SERVICE}`}, not shown)`);
      if (people.size === 0 && groups.size === 0) {
        ctx.out.print(
          ['nobody has sent /start yet.', ...yourTurn({
            where: 'In Telegram, then in this terminal:',
            steps: [
              { say: `Open https://t.me/${me.username ?? ''} and send /start to the bot.` },
              { say: `For a group instead: add @${me.username ?? ''} to it, and each person who may answer sends /start@${me.username ?? ''} there once.` },
              { say: 'Then see who sent it, to confirm the IDs:', copy: ['egon telegram link'] },
            ],
          })].join('\n'),
        );
        return EXIT.refused;
      }
      const full = (p: TgUser) => [p.first_name, p.last_name].filter((s) => s).join(' ') || '(no name)';
      for (const p of people.values()) ctx.out.print(`/start from ${full(p)}${p.username ? ` (@${p.username})` : ''}, user ID ${p.id}`);
      for (const [id, g] of groups) {
        ctx.out.print(`group "${g.title}", chat ID ${id}${moved.has(id) ? ' (it became a supergroup; this ID is gone)' : ''}`);
        for (const p of g.people.values()) ctx.out.print(`  /start@${me.username ?? ''} from ${full(p)}${p.username ? ` (@${p.username})` : ''}, user ID ${p.id}`);
      }
      const tokenLine = token.kind === 'file' ? `\n    token: file:${token.path}` : '';
      // Both ways when both are there: the person chooses one.
      if (people.size > 0) {
        const first = [...people.values()][0];
        ctx.out.print(`after the person confirms the name, in ${LOCAL_PATH}:\nchannels:\n  telegram:\n    user_id: "${first?.id ?? ''}"\n    bot: ${me.username ?? ''}${tokenLine}`);
      }
      const [groupId, chosen] = [...groups].find(([id]) => !moved.has(id)) ?? [];
      if (groupId !== undefined && chosen) {
        // A name of the person's choice; proposed from their username or first name.
        const used = new Set<string>();
        const nameOf = (p: TgUser) => {
          const base = (p.username ?? p.first_name ?? '').toLowerCase().replace(/[^a-z0-9._-]/g, '').replace(/^[^a-z]+/, '').slice(0, 32) || 'person';
          let name = base;
          for (let n = 2; used.has(name); n++) name = `${base}${n}`;
          used.add(name);
          return name;
        };
        const lines = [...chosen.people.values()].map((p) => `      ${nameOf(p)}: "${p.id}"`);
        ctx.out.print(
          `${people.size > 0 ? 'or, for the group' : 'after the people confirm the names'}, in ${LOCAL_PATH}:\nchannels:\n  telegram:\n    chat_id: "${groupId}"\n    people:\n${lines.length > 0 ? lines.join('\n') : `      # nobody sent /start@${me.username ?? ''} there yet`}\n    bot: ${me.username ?? ''}${tokenLine}`,
        );
      }
      return EXIT.ok;
    },
  };
}
