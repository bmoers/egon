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
import type { AskedQuestion, Channel, ChannelAnswer, Notice } from './channels.ts';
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
  constructor(method: string, status: number, description: string) {
    super(`telegram ${method}: HTTP ${status}: ${description}`);
    this.status = status;
  }
}

export interface TgUser {
  readonly id: number;
  readonly first_name?: string;
  readonly last_name?: string;
  readonly username?: string;
}
export interface TgMessage {
  readonly message_id: number;
  readonly from?: TgUser;
  readonly chat: { readonly id: number; readonly type: string };
  readonly text?: string;
  readonly reply_to_message?: { readonly message_id: number };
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
    const data = r.data as { ok?: boolean; result?: T; description?: string } | string | undefined;
    if (typeof data === 'object' && data !== null && data.ok === true) return data.result as T;
    const description = typeof data === 'object' && data !== null ? (data.description ?? 'no description') : String(data ?? '').slice(0, 200);
    throw new TelegramError(method, r.status, redact(description, this.#token));
  }

  /** The bot; since Bot API 10.5 a BotFullInfo, with can_join_groups among its settings. */
  getMe(): Promise<TgUser & { readonly is_bot: boolean; readonly can_join_groups?: boolean }> {
    return this.call('getMe', {});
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

export interface TelegramOptions {
  readonly api: BotApi;
  readonly userId: string;
  readonly bot: string;
  readonly m: Messages;
  /** Waits out a pause after a failed poll; real time by default. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export class TelegramChannel implements Channel {
  readonly name = 'telegram';
  readonly tracksMessages = true;
  readonly longPolls = true;
  readonly #ctx: Ctx;
  readonly #repo: Repo;
  readonly #api: BotApi;
  readonly #user: string;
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
  readonly #pending = new Map<string, { update: number; text: string }>();
  #backoffMs = 0;
  #retryAt = 0;
  #conflictTold = false;

  constructor(ctx: Ctx, repo: Repo, options: TelegramOptions) {
    this.#ctx = ctx;
    this.#repo = repo;
    this.#api = options.api;
    this.#user = options.userId;
    this.#bot = options.bot;
    this.#m = options.m;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** The offset getUpdates gets next; for tests and the event log. */
  get offset(): number {
    return this.#offset;
  }

  async notify(n: Notice): Promise<void> {
    // Autonomous the details lie in the core user's run state, which only egon host do reaches.
    const line =
      n.event === 'updated' && n.release
        ? this.#m.tg.updated(n.release)
        : n.event === 'tools'
          ? n.tools && this.#m.tg.tools(n.tools)
          : this.#m.tg.notice(n.event, n.fr, operationOf(this.#repo) === 'autonomous' ? this.#m.hostStatus : undefined);
    if (line === undefined) return;
    const text = n.since ? `${line} ${this.#m.tg.sameSince(n.since)}` : line;
    await this.#api.sendMessage(this.#user, n.link ? `${text}\n${n.link}` : text);
  }

  async ask(q: AskedQuestion): Promise<string> {
    const m = this.#m;
    const options = q.options.slice(0, MAX_OPTIONS);
    const parts = [
      m.tg.question(q.fr, q.stage),
      '',
      cut(q.text, 1500),
      ...(q.context ? ['', `${m.context}: ${cut(q.context, 1500)}`] : []),
      ...(options.length > 0 ? ['', `${m.options}:`, ...options.map((o, i) => `${i + 1}. ${cut(o, 200)}`)] : []),
      '',
      m.tg.howToAnswer(q.deadline, options.length > 0),
    ];
    const markup =
      options.length > 0
        ? { inline_keyboard: options.map((o, i) => [{ text: cut(`${i + 1}. ${o}`, 60), callback_data: `q:${q.id}:${i}` }]) }
        : { force_reply: true };
    const sent = await this.#api.sendMessage(this.#user, cut(parts.join('\n'), MAX_TEXT), { reply_markup: markup });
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
      answer = await this.#handle(u, q);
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
    const ref = q.refs[this.name];
    await this.#quietly(() => this.#api.sendMessage(this.#user, this.#m.tg.accepted(cut(pending.text, 200), q.fr), ref ? { reply_parameters: { message_id: Number(ref), allow_sending_without_reply: true } } : {}));
    if (ref && q.options.length > 0) await this.#quietly(() => this.#api.removeButtons(this.#user, Number(ref)));
  }

  async answered(q: AskedQuestion): Promise<void> {
    const ref = q.refs[this.name];
    await this.#api.sendMessage(this.#user, this.#m.tg.alreadyAnswered, ref ? { reply_parameters: { message_id: Number(ref), allow_sending_without_reply: true } } : {});
    // The question is closed here too: its buttons go.
    if (ref && q.options.length > 0) await this.#quietly(() => this.#api.removeButtons(this.#user, Number(ref)));
  }

  /** Sends one message to the registered person: `egon notify-test`. */
  async test(): Promise<void> {
    await this.#api.sendMessage(this.#user, this.#m.tg.test);
  }

  /** One update: an answer to `q`, or handled (dropped, hinted, refused) and marked seen. */
  async #handle(u: TgUpdate, q: AskedQuestion): Promise<ChannelAnswer | undefined> {
    const mine = (from: TgUser | undefined, chat: TgMessage['chat'] | undefined) => from !== undefined && String(from.id) === this.#user && chat?.type === 'private';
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
      this.#pending.set(q.id, { update: u.update_id, text: option });
      try {
        await this.#api.answerCallbackQuery(cq.id, this.#m.tg.taken);
      } catch (error) {
        // Too late to confirm the press (it reached the core after Telegram's short window):
        // say it as a plain message instead.
        appendEvent(this.#repo, this.#ctx.now(), { event: 'channel-failed', detail: `telegram: ${(error as Error).message}` });
        await this.#quietly(() => this.#api.sendMessage(this.#user, this.#m.tg.taken, cq.message ? { reply_parameters: { message_id: cq.message.message_id, allow_sending_without_reply: true } } : {}));
      }
      return { text: option, sender: this.#user, at };
    }
    const msg = u.message;
    if (!msg || !mine(msg.from, msg.chat)) return this.#drop(u);
    const ref = q.refs[this.name];
    const text = (msg.text ?? '').trim();
    if (ref !== undefined && msg.reply_to_message?.message_id === Number(ref) && text !== '') {
      // Confirmed once the core has taken it (accepted).
      this.#pending.set(q.id, { update: u.update_id, text });
      return { text, sender: this.#user, at };
    }
    // /start is how the person began the chat (setup); it needs no answer.
    if (!/^\/start\b/.test(text)) {
      await this.#quietly(() => this.#api.sendMessage(this.#user, this.#m.tg.loose, { reply_parameters: { message_id: msg.message_id } }));
    }
    return this.#drop(u);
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
      const line = `telegram: another process polls the bot @${this.#bot} (HTTP 409): one bot per repository and machine; answers over Telegram wait until it stops`;
      appendEvent(this.#repo, this.#ctx.now(), { event: 'channel-failed', detail: line });
      if (!this.#conflictTold) this.#ctx.out.print(line);
      this.#conflictTold = true;
      return;
    }
    appendEvent(this.#repo, this.#ctx.now(), { event: 'channel-failed', detail: `telegram: ${message}; next try in ${this.#backoffMs / 1000} s` });
  }
}
