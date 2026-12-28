// The channel `telegram` (ADR-008 §2.2): a bot of this repository on this machine, Long Polling
// over core/wrap/http.ts, no public URL. Rules (Boris, 01.12.2026):
// - The token is in every Bot API URL. It never goes into an argument, a log, the run state or
//   an error text: the HTTP wrapper blacks out every text, and so does this adapter.
// - Only `from.id` equal to the registered user ID, in a private chat, counts, for messages and
//   button presses alike. Everything else is dropped without an answer to its sender.
// - An answer belongs to exactly one question: a button with the question's ID, or a reply to
//   the question's message. A loose message gets a hint back and is not taken.
// - The offset is one counter: confirming update n confirms all before it. It moves at most to
//   the first answer the core has not accepted (in the run state); until then getUpdates
//   delivers seen updates again, and they are skipped by update_id.
// - What goes out leaves the machine: notices are catalog text with the FR and the PR link;
//   questions carry text, options and context, shortened. Never a diff, a log or command output.
// A group instead of the private chat (ADR-008 §2.2, Boris, 2026-12-09):
// - Everything goes to the group. The bot keeps privacy mode and is no administrator, so it
//   never gets the people's talk; what it gets besides is dropped without a word.
// - An answer is a button of the open question: an option, or "own answer", which sends a prompt
//   that names the person; their reply to it is the answer. Only from someone in `people`, never
//   on behalf of the group (sender_chat). Anyone else's press gets a short message only they see.
// - A reply to the question itself is talk, never an answer. /open sends the question again.
import { labelOf, type AskedQuestion, type Channel, type ChannelAnswer, type Notice } from './channels.ts';
import type { Ctx } from './context.ts';
import { Failure, runIt, step, UsageError } from './errors.ts';
import { originRepoName, type RepoName } from './github/client.ts';
import type { Messages } from './i18n.ts';
import { LOCAL_PATH, operationOf, TELEGRAM_TOKEN_SERVICE, type TelegramSettings } from './local.ts';
import type { Repo } from './repo.ts';
import { appendEvent } from './runstate.ts';
import { readSecret, type SecretSource } from './secret.ts';
import { redact, type Http } from './wrap/http.ts';
import type { Keychain } from './wrap/keychain.ts';

/** Seconds a getUpdates call waits for news (Long Polling). */
export const LONG_POLL_SECONDS = 25;
const BACKOFF_FIRST_MS = 5_000;
const BACKOFF_MAX_MS = 300_000;
/** Telegram's limit for a message is 4096 characters; the parts are shortened below it. */
const MAX_TEXT = 4000;
const MAX_OPTIONS = 8;

/** The Keychain account of a repository's bot token: one bot per repository and machine. */
export function telegramAccount(repo: RepoName): string {
  return `${repo.owner}/${repo.name}`;
}

/** The two ways to set the bot up, for `egon secret` and `egon telegram link` alike (ADR-008 §2.2). */
export function setupSteps(bot: string, canJoinGroups: boolean | undefined): { alone: string; together: string } {
  // A bot kept out of groups cannot be added to one, and Telegram says nothing (live, 2026-12-09).
  const allow = canJoinGroups === false ? `in @BotFather, allow groups first (send /setjoingroups, choose @${bot}, then Enable); then ` : '';
  return {
    alone: `Alone: open https://t.me/${bot} and send /start to the bot.`,
    together: `Several people: ${allow}add @${bot} to a private group of yours as a member, not an administrator, and each person who may answer sends /start@${bot} there once.`,
  };
}

export async function readBotToken(keychain: Keychain, account: string, source: SecretSource): Promise<string> {
  const token = await readSecret(source, keychain, TELEGRAM_TOKEN_SERVICE, account);
  if (token === undefined || token.trim() === '') {
    throw new UsageError(
      `the Keychain has no Telegram bot token for ${account}`,
      runIt('Store it; it asks for the token, hidden, and checks it with Telegram:', 'egon secret telegram-token', 'In your own terminal:'),
    );
  }
  return token.trim();
}

/** The bot API of this repository, with its token from the Keychain or its file. */
export async function botApi(ctx: Ctx, repo: Repo, keychain: Keychain, token: SecretSource, name?: RepoName): Promise<BotApi> {
  const account = telegramAccount(name ?? (await originRepoName(ctx, repo)));
  return new BotApi(ctx.http, await readBotToken(keychain, account, token));
}

/** The channel of `channels.telegram`, ready for `run` and `notify-test`. */
export async function openTelegram(ctx: Ctx, repo: Repo, settings: TelegramSettings, m: Messages, keychain: Keychain): Promise<TelegramChannel> {
  if (settings.chatId !== undefined) {
    const api = await botApi(ctx, repo, keychain, settings.token);
    // The bot's own name: a prompt counts only when the bot sent it.
    const me = await api.getMe();
    const channel = new TelegramChannel(ctx, repo, { api, group: { chatId: settings.chatId, people: settings.people ?? {} }, bot: me.username ?? settings.bot ?? 'bot', m });
    await channel.registerCommands();
    return channel;
  }
  if (settings.userId === undefined) {
    throw new UsageError('channels.telegram has no user_id', {
      steps: [step('See who sent /start to the bot, with the user ID:', 'egon telegram link'), step(`Note that ID as user_id under channels.telegram in ${LOCAL_PATH}.`)],
    });
  }
  return new TelegramChannel(ctx, repo, { api: await botApi(ctx, repo, keychain, settings.token), userId: settings.userId, bot: settings.bot ?? 'bot', m });
}

/** A refusal of the Bot API, with its HTTP status and description (never the token). */
export class TelegramError extends Failure {
  readonly status: number;
  /** A group that became a supergroup: its new chat ID, which Telegram names in the refusal. */
  readonly migrateTo?: string;
  constructor(method: string, status: number, description: string, migrateTo?: string) {
    super(`telegram ${method}: HTTP ${status}: ${description}${migrateTo ? `; ${migratedLine(migrateTo)}` : ''}`);
    this.status = status;
    if (migrateTo) this.migrateTo = migrateTo;
  }
}

/** What to change once a group became a supergroup; egon changes no settings itself. */
export function migratedLine(chatId: string): string {
  return `the group is a supergroup now, with the chat ID ${chatId}: set channels.telegram.chat_id to "${chatId}" in ${LOCAL_PATH}`;
}

export interface TgUser {
  readonly id: number;
  readonly is_bot?: boolean;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly username?: string;
}
export interface TgEntity {
  readonly type: string;
  readonly offset: number;
  readonly length: number;
  readonly user?: TgUser;
}
export interface TgChat {
  readonly id: number;
  readonly type: string;
  readonly title?: string;
  /** Only a public chat has one. */
  readonly username?: string;
}
export interface TgMessage {
  readonly message_id: number;
  /** Unix time in seconds. */
  readonly date?: number;
  readonly from?: TgUser;
  /** Set when the message was sent on behalf of a chat: an anonymous administrator. */
  readonly sender_chat?: { readonly id: number };
  readonly chat: TgChat;
  readonly text?: string;
  readonly entities?: readonly TgEntity[];
  readonly reply_to_message?: { readonly message_id: number; readonly from?: TgUser; readonly text?: string; readonly entities?: readonly TgEntity[] };
  readonly new_chat_members?: readonly TgUser[];
  readonly migrate_to_chat_id?: number;
}
export interface TgUpdate {
  readonly update_id: number;
  readonly message?: TgMessage;
  readonly callback_query?: { readonly id: string; readonly from: TgUser; readonly data?: string; readonly message?: TgMessage };
}

/** The few Bot API methods the core uses; every text it gives back is free of the token. */
export class BotApi {
  readonly #http: Http;
  readonly #token: string;

  constructor(http: Http, token: string) {
    this.#http = http;
    this.#token = token;
  }

  async call<T>(method: string, body: unknown, timeoutMs?: number): Promise<T> {
    const r = await this.#http.telegram(this.#token, method, body, timeoutMs);
    const data = r.data as { ok?: boolean; result?: T; description?: string; parameters?: { migrate_to_chat_id?: number } } | string | undefined;
    if (typeof data === 'object' && data !== null && data.ok === true) return data.result as T;
    const description = typeof data === 'object' && data !== null ? (data.description ?? 'no description') : String(data ?? '').slice(0, 200);
    const migrateTo = typeof data === 'object' && data !== null && Number.isSafeInteger(data.parameters?.migrate_to_chat_id) ? String(data.parameters?.migrate_to_chat_id) : undefined;
    throw new TelegramError(method, r.status, redact(description, this.#token), migrateTo);
  }

  /**
   * The bot; since Bot API 10.5 a BotFullInfo, with can_join_groups among its settings, and
   * can_read_all_group_messages true when privacy mode is off.
   */
  getMe(): Promise<TgUser & { readonly is_bot: boolean; readonly can_join_groups?: boolean; readonly can_read_all_group_messages?: boolean }> {
    return this.call('getMe', {});
  }

  getChat(chatId: string): Promise<TgChat> {
    return this.call('getChat', { chat_id: chatId });
  }

  /** `creator`, `administrator`, `member`, `restricted`, `left` or `kicked`. */
  getChatMember(chatId: string, userId: number): Promise<{ readonly status: string }> {
    return this.call('getChatMember', { chat_id: chatId, user_id: userId });
  }

  getChatMemberCount(chatId: string): Promise<number> {
    return this.call('getChatMemberCount', { chat_id: chatId });
  }

  /** The commands Telegram offers in one chat. */
  setMyCommands(chatId: string, commands: readonly { readonly command: string; readonly description: string }[]): Promise<boolean> {
    return this.call('setMyCommands', { commands, scope: { type: 'chat', chat_id: chatId } });
  }

  getWebhookInfo(): Promise<{ readonly url: string }> {
    return this.call('getWebhookInfo', {});
  }

  getUpdates(offset: number, timeout: number): Promise<TgUpdate[]> {
    return this.call('getUpdates', { offset, timeout, allowed_updates: ['message', 'callback_query'] }, (timeout + 15) * 1000);
  }

  sendMessage(chatId: string, text: string, extra: Record<string, unknown> = {}): Promise<TgMessage> {
    return this.call('sendMessage', { chat_id: chatId, text, ...extra });
  }

  answerCallbackQuery(id: string, text: string): Promise<boolean> {
    return this.call('answerCallbackQuery', { callback_query_id: id, text });
  }

  /** Takes the buttons off a message: the question is answered. */
  removeButtons(chatId: string, messageId: number): Promise<unknown> {
    return this.call('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
  }
}

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

/** A group instead of the private chat (ADR-008 §2.2): its chat ID, and who may answer. */
export interface TelegramGroup {
  readonly chatId: string;
  /** A name of the person's choice to their user ID. */
  readonly people: Readonly<Record<string, string>>;
}

export interface TelegramOptions {
  readonly api: BotApi;
  /** The one person of the private chat; without `group`. */
  readonly userId?: string;
  readonly group?: TelegramGroup;
  readonly bot: string;
  readonly m: Messages;
  /** Waits out a pause after a failed poll; real time by default. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** A /open older than this is skipped: the run read the chat only later. */
const OPEN_FRESH_MS = 10 * 60_000;

export class TelegramChannel implements Channel {
  readonly name = 'telegram';
  readonly tracksMessages = true;
  readonly longPolls = true;
  readonly #ctx: Ctx;
  readonly #repo: Repo;
  readonly #api: BotApi;
  /** Where everything goes: the person's private chat, or the group. */
  readonly #chat: string;
  /** In a group, who may answer: user ID to name. */
  readonly #people: ReadonlyMap<string, string> | undefined;
  readonly #bot: string;
  readonly #m: Messages;
  readonly #sleep: (ms: number) => Promise<void>;
  /** The offset sent with the next getUpdates: every update below it is confirmed. */
  #offset = 0;
  /** Update IDs received at or above the offset, in order. */
  #ids: number[] = [];
  /** Updates handled (dropped, hinted, refused); skipped when delivered again. */
  readonly #seen = new Set<number>();
  /** Answers given to the core and not accepted yet: question ID to update ID and the answer. */
  readonly #pending = new Map<string, { update: number; text: string; by?: string }>();
  /** A group's copies of a question that /open sent, whose buttons go with the answer. */
  readonly #copies = new Map<string, number[]>();
  /** Questions answered in this run, and by whom; a later press says so. */
  readonly #closed = new Map<string, string>();
  #backoffMs = 0;
  #retryAt = 0;
  #conflictTold = false;
  #migratedTold = false;

  constructor(ctx: Ctx, repo: Repo, options: TelegramOptions) {
    const chat = options.group?.chatId ?? options.userId;
    if (chat === undefined) throw new UsageError('channels.telegram needs user_id, or chat_id and people');
    this.#ctx = ctx;
    this.#repo = repo;
    this.#api = options.api;
    this.#chat = chat;
    this.#people = options.group ? new Map(Object.entries(options.group.people).map(([name, id]) => [id, name])) : undefined;
    this.#bot = options.bot;
    this.#m = options.m;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** The offset getUpdates gets next; for tests and the event log. */
  get offset(): number {
    return this.#offset;
  }

  /** In a group, Telegram offers /open there (as /open@<bot>); a failure stops nothing. */
  async registerCommands(): Promise<void> {
    if (this.#people === undefined) return;
    await this.#quietly(() => this.#api.setMyCommands(this.#chat, [{ command: 'open', description: this.#m.tg.openCommand }]));
  }

  async notify(n: Notice): Promise<void> {
    // Autonomous the details lie in the core user's run state, which only egon host do reaches.
    // The Mac's name: with several, the person knows where the details lie (Boris, 2026-12-10).
    const machine = this.#ctx.config.machine;
    const status = operationOf(this.#repo) === 'autonomous' ? this.#m.hostStatus : undefined;
    // A run that takes no FR and waits has not failed: it says what it waits for (live,
    // 2026-12-15: "Der Lauf ist Failed" while the run waited for a new commit on a red base).
    const line =
      n.event === 'updated' && n.release
        ? this.#m.tg.updated(n.release)
        : n.event === 'started' && n.fr
          ? this.#m.tg.started(n.fr, n.title ?? '', machine)
          : n.event === 'tools'
            ? n.tools && this.#m.tg.tools(n.tools, machine)
            : n.event === 'info' && n.fr && n.closedPr !== undefined
              ? this.#m.tg.closedPr(n.fr, n.closedPr, machine, operationOf(this.#repo) === 'autonomous')
              : n.event === 'info' && n.left !== undefined
                ? n.left.length > 0
                  ? this.#m.tg.leftBehind(n.left, status, machine)
                  : undefined
              : n.event === 'info' && n.fr && n.stayed !== undefined
                ? this.#m.tg.stayed(n.fr, n.stayed, machine, operationOf(this.#repo) === 'autonomous')
              : n.event === 'waiting' && n.waiting !== undefined
                ? this.#m.tg.waiting(n.waiting, status, machine)
                : this.#m.tg.notice(labelOf(n.event, n.needs), n.fr, status, machine);
    if (line === undefined) return;
    const text = n.since ? `${line} ${this.#m.tg.sameSince(n.since)}` : line;
    await this.#api.sendMessage(this.#chat, n.link ? `${text}\n${n.link}` : text);
  }

  async ask(q: AskedQuestion): Promise<string> {
    const sent = await this.#sendQuestion(q);
    return String(sent.message_id);
  }

  async poll(q: AskedQuestion): Promise<ChannelAnswer | undefined> {
    const now = this.#ctx.now().getTime();
    // During a pause the poll still takes its time: the core adds no pause of its own.
    if (now < this.#retryAt) {
      await this.#sleep(Math.min(this.#retryAt - now, LONG_POLL_SECONDS * 1000));
      return undefined;
    }
    let updates: TgUpdate[];
    try {
      updates = await this.#api.getUpdates(this.#offset, LONG_POLL_SECONDS);
    } catch (error) {
      this.#failed(error, now);
      return undefined;
    }
    this.#backoffMs = 0;
    let answer: ChannelAnswer | undefined;
    for (const u of [...updates].sort((a, b) => a.update_id - b.update_id)) {
      if (u.update_id < this.#offset) continue;
      if (!this.#ids.includes(u.update_id)) this.#ids.push(u.update_id);
      if (this.#seen.has(u.update_id) || [...this.#pending.values()].some((p) => p.update === u.update_id)) continue;
      answer = this.#people ? await this.#handleGroup(u, q, this.#people) : await this.#handle(u, q);
      if (answer) break;
    }
    this.#ids.sort((a, b) => a - b);
    this.#advance();
    return answer;
  }

  async accepted(q: AskedQuestion, taken = true): Promise<void> {
    const pending = this.#pending.get(q.id);
    if (pending === undefined) return;
    this.#pending.delete(q.id);
    this.#seen.add(pending.update);
    this.#advance();
    // Said in the chat, as a reply to the question, and its buttons go: a button's own
    // confirmation shows only for a moment (live, 2026-12-04: it looked as if it got lost).
    // A second answer of the same round is let go: answered() says another one was taken.
    if (!taken) return;
    if (pending.by) this.#closed.set(q.id, pending.by);
    const ref = q.refs[this.name];
    const said = pending.by ? this.#m.tg.acceptedFrom(pending.by, cut(pending.text, 200), q.fr) : this.#m.tg.accepted(cut(pending.text, 200), q.fr);
    await this.#quietly(() => this.#api.sendMessage(this.#chat, said, this.#replyTo(ref)));
    await this.#closeButtons(q);
  }

  async answered(q: AskedQuestion): Promise<void> {
    const ref = q.refs[this.name];
    await this.#api.sendMessage(this.#chat, this.#m.tg.alreadyAnswered, this.#replyTo(ref));
    // The question is closed here too: its buttons go.
    await this.#closeButtons(q);
  }

  /** Sends one message to the registered person, or the group: `egon notify-test`. */
  async test(): Promise<void> {
    await this.#api.sendMessage(this.#chat, this.#m.tg.test);
  }

  /** The question as a message: text, options and, in a group, a button for an own answer. */
  async #sendQuestion(q: AskedQuestion): Promise<TgMessage> {
    const m = this.#m;
    const options = q.options.slice(0, MAX_OPTIONS);
    const group = this.#people !== undefined;
    const parts = [
      m.tg.question(q.fr, q.stage),
      '',
      cut(q.text, 1500),
      ...(q.context ? ['', `${m.context}: ${cut(q.context, 1500)}`] : []),
      ...(options.length > 0 ? ['', `${m.options}:`, ...options.map((o, i) => `${i + 1}. ${cut(o, 200)}`)] : []),
      '',
      group ? m.tg.howToAnswerGroup(q.deadline, options.length > 0) : m.tg.howToAnswer(q.deadline, options.length > 0),
    ];
    const buttons = options.map((o, i) => [{ text: cut(`${i + 1}. ${o}`, 60), callback_data: `q:${q.id}:${i}` }]);
    // In a group a reply to the question is talk: an own answer goes through its own button.
    const markup = group
      ? { inline_keyboard: [...buttons, [{ text: m.tg.ownAnswer, callback_data: `t:${q.id}` }]] }
      : options.length > 0
        ? { inline_keyboard: buttons }
        : { force_reply: true };
    return this.#api.sendMessage(this.#chat, cut(parts.join('\n'), MAX_TEXT), { reply_markup: markup });
  }

  /** One update: an answer to `q`, or handled (dropped, hinted, refused) and marked seen. */
  async #handle(u: TgUpdate, q: AskedQuestion): Promise<ChannelAnswer | undefined> {
    const mine = (from: TgUser | undefined, chat: TgMessage['chat'] | undefined) => from !== undefined && String(from.id) === this.#chat && chat?.type === 'private';
    const at = this.#ctx.now().toISOString();
    const cq = u.callback_query;
    if (cq) {
      if (!mine(cq.from, cq.message?.chat)) return this.#drop(u);
      const match = /^q:([0-9a-f]{8}):([0-9]+)$/.exec(cq.data ?? '');
      const option = match && match[1] === q.id ? q.options[Number(match[2])] : undefined;
      if (option === undefined) {
        await this.#quietly(() => this.#api.answerCallbackQuery(cq.id, this.#m.tg.alreadyAnswered));
        return this.#drop(u);
      }
      await this.#take(u, q, cq, option);
      return { text: option, sender: this.#chat, at };
    }
    const msg = u.message;
    if (!msg || !mine(msg.from, msg.chat)) return this.#drop(u);
    const ref = q.refs[this.name];
    const text = (msg.text ?? '').trim();
    if (ref !== undefined && msg.reply_to_message?.message_id === Number(ref) && text !== '') {
      // Confirmed once the core has taken it (accepted).
      this.#pending.set(q.id, { update: u.update_id, text });
      return { text, sender: this.#chat, at };
    }
    // /start is how the person began the chat (setup); it needs no answer.
    if (!/^\/start\b/.test(text)) {
      await this.#quietly(() => this.#api.sendMessage(this.#chat, this.#m.tg.loose, { reply_parameters: { message_id: msg.message_id } }));
    }
    return this.#drop(u);
  }

  /** One update in a group (ADR-008 §2.2): only buttons and replies to a prompt can answer. */
  async #handleGroup(u: TgUpdate, q: AskedQuestion, people: ReadonlyMap<string, string>): Promise<ChannelAnswer | undefined> {
    const m = this.#m;
    const here = (chat: TgChat | undefined) => chat !== undefined && String(chat.id) === this.#chat;
    const at = this.#ctx.now().toISOString();
    const cq = u.callback_query;
    if (cq) {
      if (!here(cq.message?.chat)) return this.#drop(u);
      const name = people.get(String(cq.from.id));
      if (name === undefined) {
        await this.#quietly(() => this.#api.answerCallbackQuery(cq.id, m.tg.onlyRegistered));
        return this.#drop(u);
      }
      const option = /^q:([0-9a-f]{8}):([0-9]+)$/.exec(cq.data ?? '');
      const own = /^t:([0-9a-f]{8})$/.exec(cq.data ?? '');
      const id = option?.[1] ?? own?.[1];
      const text = option && id === q.id ? q.options[Number(option[2])] : undefined;
      if (own && id === q.id) {
        await this.#quietly(() => this.#api.answerCallbackQuery(cq.id, m.tg.writeBelow));
        await this.#quietly(() => this.#sendPrompt(q, name, cq.from.id));
        return this.#drop(u);
      }
      if (text === undefined) {
        const by = id === undefined ? undefined : this.#closed.get(id);
        await this.#quietly(() => this.#api.answerCallbackQuery(cq.id, by ? m.tg.alreadyAnsweredBy(by) : m.tg.alreadyAnswered));
        return this.#drop(u);
      }
      await this.#take(u, q, cq, text, name);
      return { text, sender: String(cq.from.id), by: name, at };
    }
    const msg = u.message;
    if (!msg || !here(msg.chat)) return this.#drop(u);
    if (msg.migrate_to_chat_id !== undefined) {
      this.#migrated(String(msg.migrate_to_chat_id));
      return this.#drop(u);
    }
    // On behalf of the group (an anonymous administrator): no person, never an answer.
    if (msg.sender_chat !== undefined || msg.from === undefined) return this.#drop(u);
    const text = (msg.text ?? '').trim();
    const open = /^\/open(?:@([A-Za-z0-9_]+))?$/i.exec(text);
    if (open && (open[1] === undefined || open[1].toLowerCase() === this.#bot.toLowerCase())) {
      const fresh = msg.date === undefined || this.#ctx.now().getTime() - msg.date * 1000 <= OPEN_FRESH_MS;
      if (fresh) await this.#quietly(() => this.#sendCopy(q));
      return this.#drop(u);
    }
    const name = people.get(String(msg.from.id));
    if (name !== undefined && text !== '' && this.#promptOf(msg.reply_to_message) === `${q.id}:${msg.from.id}`) {
      this.#pending.set(q.id, { update: u.update_id, text, by: name });
      return { text, sender: String(msg.from.id), by: name, at };
    }
    // Talk, a reply to the question, /start@<bot>, someone joining: not egon's.
    return this.#drop(u);
  }

  /** A button press taken as the answer: confirmed at once, briefly. */
  async #take(u: TgUpdate, q: AskedQuestion, cq: NonNullable<TgUpdate['callback_query']>, text: string, by?: string): Promise<void> {
    this.#pending.set(q.id, { update: u.update_id, text, ...(by ? { by } : {}) });
    try {
      await this.#api.answerCallbackQuery(cq.id, this.#m.tg.taken);
    } catch (error) {
      // Too late to confirm the press (it reached the core after Telegram's short window):
      // say it as a plain message instead.
      appendEvent(this.#repo, this.#ctx.now(), { event: 'channel-failed', detail: `telegram: ${(error as Error).message}` });
      await this.#quietly(() => this.#api.sendMessage(this.#chat, this.#m.tg.taken, cq.message ? { reply_parameters: { message_id: cq.message.message_id, allow_sending_without_reply: true } } : {}));
    }
  }

  /**
   * The prompt for an own answer: it starts with the person's name as a mention, so Telegram
   * opens the reply for them alone, and ends with the question's ID.
   */
  async #sendPrompt(q: AskedQuestion, name: string, userId: number): Promise<void> {
    await this.#api.sendMessage(this.#chat, this.#m.tg.prompt(name, q.fr, q.id), {
      entities: [{ type: 'text_mention', offset: 0, length: name.length, user: { id: userId } }],
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: this.#m.tg.placeholder },
      ...this.#replyTo(q.refs[this.name]),
    });
  }

  /** `<question ID>:<user ID>` of a prompt the bot sent, or undefined for any other message. */
  #promptOf(reply: TgMessage['reply_to_message']): string | undefined {
    if (reply?.from?.is_bot !== true || reply.from.username?.toLowerCase() !== this.#bot.toLowerCase()) return undefined;
    const id = /\(([0-9a-f]{8})\)$/.exec(reply.text ?? '')?.[1];
    const person = reply.entities?.find((e) => e.type === 'text_mention' && e.offset === 0)?.user?.id;
    return id !== undefined && person !== undefined ? `${id}:${person}` : undefined;
  }

  /** /open: the question again, at the end of the chat, with its buttons. */
  async #sendCopy(q: AskedQuestion): Promise<void> {
    const sent = await this.#sendQuestion(q);
    this.#copies.set(q.id, [...(this.#copies.get(q.id) ?? []), sent.message_id]);
  }

  /** The buttons go from the question and from every copy /open sent. */
  async #closeButtons(q: AskedQuestion): Promise<void> {
    const ref = q.refs[this.name];
    const ids = [...(ref ? [Number(ref)] : []), ...(this.#copies.get(q.id) ?? [])];
    this.#copies.delete(q.id);
    // In a private chat without options the question had none.
    if (this.#people === undefined && q.options.length === 0) return;
    for (const id of ids) await this.#quietly(() => this.#api.removeButtons(this.#chat, id));
  }

  #replyTo(ref: string | undefined): Record<string, unknown> {
    return ref ? { reply_parameters: { message_id: Number(ref), allow_sending_without_reply: true } } : {};
  }

  /** The group became a supergroup: said once, on the machine; the settings are the person's. */
  #migrated(chatId: string): void {
    const line = `telegram: ${migratedLine(chatId)}`;
    appendEvent(this.#repo, this.#ctx.now(), { event: 'channel-failed', detail: line });
    if (!this.#migratedTold) this.#ctx.out.print(line);
    this.#migratedTold = true;
  }

  #drop(u: TgUpdate): undefined {
    this.#seen.add(u.update_id);
    return undefined;
  }

  /** Moves the offset over handled updates, never past one that waits for acceptance. */
  #advance(): void {
    const waiting = new Set([...this.#pending.values()].map((p) => p.update));
    let next = this.#offset;
    for (const id of this.#ids) {
      if (waiting.has(id) || !this.#seen.has(id)) break;
      next = id + 1;
    }
    this.#offset = next;
    this.#ids = this.#ids.filter((id) => id >= next);
    for (const id of [...this.#seen]) if (id < next) this.#seen.delete(id);
  }

  /** A reply to the person that may fail without stopping anything. */
  async #quietly(send: () => Promise<unknown>): Promise<void> {
    try {
      await send();
    } catch (error) {
      appendEvent(this.#repo, this.#ctx.now(), { event: 'channel-failed', detail: `telegram: ${(error as Error).message}` });
    }
  }

  /** A failed poll never ends the run: logged without the token, then a growing pause. */
  #failed(error: unknown, now: number): void {
    this.#backoffMs = this.#backoffMs === 0 ? BACKOFF_FIRST_MS : Math.min(this.#backoffMs * 2, BACKOFF_MAX_MS);
    this.#retryAt = now + this.#backoffMs;
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof TelegramError && error.status === 409) {
      const line = `telegram: another process is polling the bot @${this.#bot} (HTTP 409): one bot per repository and machine; answers over Telegram wait until it stops`;
      appendEvent(this.#repo, this.#ctx.now(), { event: 'channel-failed', detail: line });
      if (!this.#conflictTold) this.#ctx.out.print(line);
      this.#conflictTold = true;
      return;
    }
    appendEvent(this.#repo, this.#ctx.now(), { event: 'channel-failed', detail: `telegram: ${message}; next try in ${this.#backoffMs / 1000} s` });
  }
}
