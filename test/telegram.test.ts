import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { awaitAnswer, ConsoleChannel, questionId, type AskedQuestion, type Channel, type ChannelAnswer } from '../core/channels.ts';
import { MESSAGES, type Messages } from '../core/i18n.ts';
import { parseLocal } from '../core/local.ts';
import { locateRepo } from '../core/repo.ts';
import { KEYCHAIN } from '../core/secret.ts';
import { initialFrState, readFrState, writeFrState } from '../core/state.ts';
import { BotApi, openTelegram, TelegramChannel, TelegramError, type TgUpdate } from '../core/telegram.ts';
import { Http, type Fetch } from '../core/wrap/http.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { telegramCommand } from '../core/commands/telegram.ts';
import type { Ctx } from '../core/context.ts';
import { EXIT, UsageError } from '../core/errors.ts';
import { coreLocal } from '../core/host/install.ts';
import { project, type HostSystem } from '../core/host/system.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { makeRepo } from './helpers/repo.ts';
import { secretFile, secretsDir } from './helpers/secret.ts';
import { yourTurn } from '../core/text.ts';

// The deadline in a question is in this machine's time zone: the same one wherever the tests run.
process.env['TZ'] = 'Europe/Zurich';

const TOKEN = '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll';
const USER = '4242';

/** The Bot API as far as the core uses it: updates on the server until an offset confirms them. */
class FakeBot {
  updates: TgUpdate[] = [];
  readonly sent: { method: string; body: Record<string, unknown> }[] = [];
  readonly offsets: number[] = [];
  fail: 'network' | number | undefined;
  /** What getMe says in `can_join_groups`; left out when undefined. */
  joinGroups: boolean | undefined;
  /** Methods that answer 400, as Telegram does for a callback query that is too old. */
  readonly refuse = new Set<string>();
  #nextMessage = 100;

  readonly fetch: Fetch = async (url, init) => {
    const method = url.split('/').pop() ?? '';
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    if (this.fail === 'network') throw new Error(`connect ECONNREFUSED ${url}`);
    const answer = (status: number, data: unknown) => ({ status, text: async () => JSON.stringify(data) });
    if (typeof this.fail === 'number') return answer(this.fail, { ok: false, error_code: this.fail, description: `Conflict: terminated by other getUpdates request; bot${TOKEN}` });
    if (this.refuse.has(method)) {
      this.sent.push({ method, body });
      return answer(400, { ok: false, error_code: 400, description: 'Bad Request: query is too old and response timeout expired or query ID is invalid' });
    }
    if (method === 'getUpdates') {
      const offset = Number(body['offset'] ?? 0);
      this.offsets.push(offset);
      // Confirming n confirms everything before it.
      if (offset > 0) this.updates = this.updates.filter((u) => u.update_id >= offset);
      return answer(200, { ok: true, result: this.updates });
    }
    this.sent.push({ method, body });
    if (method === 'sendMessage') return answer(200, { ok: true, result: { message_id: this.#nextMessage++, chat: { id: Number(USER), type: 'private' } } });
    if (method === 'getMe') return answer(200, { ok: true, result: { id: 1, is_bot: true, username: 'sandbox_bot', ...(this.joinGroups === undefined ? {} : { can_join_groups: this.joinGroups }) } });
    if (method === 'getWebhookInfo') return answer(200, { ok: true, result: { url: '' } });
    return answer(200, { ok: true, result: true });
  };

  messages(): string[] {
    return this.sent.filter((s) => s.method === 'sendMessage').map((s) => String(s.body['text']));
  }
}

const QUESTION: AskedQuestion = {
  id: 'a1b2c3d4',
  refs: {},
  fr: '0003',
  stage: 'build',
  text: 'Should truncate count characters or bytes?',
  context: 'The FR says "length".',
  options: ['characters', 'bytes'],
  askedAt: '2026-12-01T09:00:00Z',
  deadline: '2026-12-02T09:00:00Z',
};

const private_ = { id: Number(USER), type: 'private' };
const me = { id: Number(USER), first_name: 'Bo' };
const stranger = { id: 999, first_name: 'Eve' };

async function setup(t: TestContext, m: Messages = MESSAGES.de) {
  const repo = await makeRepo(t);
  const bot = new FakeBot();
  const clock = { t: Date.parse('2026-12-01T09:00:00Z') };
  const ctx = testCtx({ cwd: repo.work, env: repo.env, http: bot.fetch });
  Object.assign(ctx, { now: () => new Date(clock.t) });
  const r = await locateRepo(ctx);
  const channel = () =>
    new TelegramChannel(ctx, r, {
      api: new BotApi(ctx.http, TOKEN),
      userId: USER,
      bot: 'sandbox_bot',
      m,
      sleep: async (ms) => {
        clock.t += ms;
      },
    });
  // A group (ADR-008 §2.2): two people may answer there.
  const groupChannel = () =>
    new TelegramChannel(ctx, r, {
      api: new BotApi(ctx.http, TOKEN),
      group: { chatId: GROUP, people: { bo: USER, anna: ANNA } },
      bot: 'sandbox_bot',
      m: MESSAGES.de,
      sleep: async (ms) => {
        clock.t += ms;
      },
    });
  const events = () => readFileSync(join(r.stateDir, 'events.jsonl'), 'utf8');
  return { bot, ctx, r, clock, channel, groupChannel, events };
}

const GROUP = '-1005';
const ANNA = '77';
const team = { id: Number(GROUP), type: 'supergroup', title: 'egon team' };
const anna = { id: Number(ANNA), first_name: 'Anna' };
/** A prompt for an own answer as Telegram gives it back in reply_to_message. */
const promptOf = (qid: string, name: string, userId: number, from = { id: 1, is_bot: true, username: 'sandbox_bot' }) => ({
  message_id: 101,
  from,
  text: MESSAGES.de.tg.prompt(name, '0003', qid),
  entities: [{ type: 'text_mention', offset: 0, length: name.length, user: { id: userId } }],
});

test('the token never leaves the HTTP wrapper: not in a network error, not in a refusal', async () => {
  const http = new Http(async (url) => {
    throw new Error(`getaddrinfo ENOTFOUND for ${url}`, { cause: new Error(`socket to ${url}`) });
  });
  await assert.rejects(http.telegram(TOKEN, 'getMe', {}), (error: Error) => {
    assert.match(error.message, /telegram getMe: getaddrinfo ENOTFOUND/);
    assert.ok(!error.message.includes(TOKEN) && !error.message.includes('AAAbbb'), error.message);
    return true;
  });
  const bot = new FakeBot();
  bot.fail = 409;
  await assert.rejects(new BotApi(new Http(bot.fetch), TOKEN).getMe(), (error: Error) => {
    assert.match(error.message, /HTTP 409: Conflict/);
    assert.ok(!error.message.includes(TOKEN), error.message);
    return true;
  });
});

test('ask: catalog header, text, context and options, a button per option with the question ID; without options a forced reply', async (t) => {
  const s = await setup(t);
  const ref = await s.channel().ask(QUESTION);
  assert.equal(ref, '100');
  const first = s.bot.sent[0]?.body ?? {};
  assert.equal(first['chat_id'], USER);
  assert.match(String(first['text']), /^Frage zu FR 0003 \(build\)\n\nShould truncate/);
  assert.match(String(first['text']), /Tippe eine Option an oder antworte auf diese Nachricht\. Frist: Mi 2\.12\. 10:00 MEZ$/);
  assert.deepEqual(first['reply_markup'], { inline_keyboard: [[{ text: '1. characters', callback_data: 'q:a1b2c3d4:0' }], [{ text: '2. bytes', callback_data: 'q:a1b2c3d4:1' }]] });
  await s.channel().ask({ ...QUESTION, options: [] });
  assert.deepEqual(s.bot.sent[1]?.body['reply_markup'], { force_reply: true });
});

test('a deadline reads as weekday, date and time with the zone, in both languages and every place; an unreadable one stays as it is', () => {
  const at = '2026-12-02T09:00:00Z';
  assert.equal(MESSAGES.de.answerBefore(at), 'Antwort bis Mi 2.12. 10:00 MEZ');
  assert.equal(MESSAGES.en.answerBefore(at), 'answer before Wed 2 Dec, 10:00 CET');
  assert.equal(MESSAGES.de.answerInChannelBefore(at), 'in einem Kanal antworten bis Mi 2.12. 10:00 MEZ');
  assert.equal(MESSAGES.en.answerInChannelBefore(at), 'answer in a channel before Wed 2 Dec, 10:00 CET');
  assert.match(MESSAGES.en.tg.howToAnswer(at, true), /Deadline: Wed 2 Dec, 10:00 CET$/);
  assert.match(MESSAGES.en.tg.howToAnswerGroup(at, false), /Deadline: Wed 2 Dec, 10:00 CET$/);
  // Summer time has its own name.
  assert.equal(MESSAGES.de.answerBefore('2026-07-01T09:00:00Z'), 'Antwort bis Mi 1.7. 11:00 MESZ');
  assert.equal(MESSAGES.de.answerBefore('not a time'), 'Antwort bis not a time');
});

test('only the registered user in a private chat counts, for buttons and replies; others get no answer', async (t) => {
  const s = await setup(t);
  const q = { ...QUESTION, refs: { telegram: '100' } };
  s.bot.updates = [
    { update_id: 1, callback_query: { id: 'c1', from: stranger, data: 'q:a1b2c3d4:1', message: { message_id: 100, chat: { id: 999, type: 'private' } } } },
    { update_id: 2, message: { message_id: 5, from: stranger, chat: { id: 999, type: 'private' }, text: 'bytes', reply_to_message: { message_id: 100 } } },
    { update_id: 3, message: { message_id: 6, from: me, chat: { id: -1, type: 'group' }, text: 'bytes', reply_to_message: { message_id: 100 } } },
  ];
  const channel = s.channel();
  assert.equal(await channel.poll(q), undefined);
  assert.deepEqual(s.bot.sent, [], 'nothing goes back to anyone');
  assert.equal(channel.offset, 4, 'dropped updates are confirmed');

  s.bot.updates.push({ update_id: 4, callback_query: { id: 'c2', from: me, data: 'q:a1b2c3d4:1', message: { message_id: 100, chat: private_ } } });
  assert.deepEqual(await channel.poll(q), { text: 'bytes', sender: USER, at: '2026-12-01T09:00:00.000Z' });
  assert.deepEqual(s.bot.sent.at(-1), { method: 'answerCallbackQuery', body: { callback_query_id: 'c2', text: 'Antwort erhalten.' } });
});

test('a reply to the question message is the answer; a loose message gets a hint, /start nothing; a button of another question is refused', async (t) => {
  const s = await setup(t);
  const q = { ...QUESTION, refs: { telegram: '100' } };
  s.bot.updates = [
    { update_id: 1, message: { message_id: 7, from: me, chat: private_, text: '/start' } },
    { update_id: 2, message: { message_id: 8, from: me, chat: private_, text: 'bytes please' } },
    { update_id: 3, callback_query: { id: 'c3', from: me, data: 'q:ffffffff:0', message: { message_id: 90, chat: private_ } } },
    { update_id: 4, message: { message_id: 9, from: me, chat: private_, text: ' count bytes ', reply_to_message: { message_id: 100 } } },
  ];
  const channel = s.channel();
  const answer = await channel.poll(q);
  assert.equal(answer?.text, 'count bytes');
  // The confirmation comes once the core has taken it (accepted), not twice.
  assert.deepEqual(s.bot.messages(), [MESSAGES.de.tg.loose]);
  assert.deepEqual(s.bot.sent.find((x) => x.method === 'answerCallbackQuery')?.body, { callback_query_id: 'c3', text: MESSAGES.de.tg.alreadyAnswered });
});

test('an accepted answer is confirmed in the chat as a reply to the question, and its buttons go', async (t) => {
  const s = await setup(t);
  const q = { ...QUESTION, refs: { telegram: '100' } };
  s.bot.updates = [{ update_id: 1, callback_query: { id: 'c1', from: me, data: 'q:a1b2c3d4:1', message: { message_id: 100, chat: private_ } } }];
  const channel = s.channel();
  assert.equal((await channel.poll(q))?.text, 'bytes');
  // The press is confirmed at once, briefly (live, 2026-12-04: it looked as if it got lost).
  assert.deepEqual(s.bot.sent.map((x) => x.method), ['answerCallbackQuery']);
  await channel.accepted(q);
  assert.deepEqual(s.bot.sent.slice(1), [
    { method: 'sendMessage', body: { chat_id: USER, text: 'Antwort übernommen: bytes. FR 0003 geht weiter.', reply_parameters: { message_id: 100, allow_sending_without_reply: true } } },
    { method: 'editMessageReplyMarkup', body: { chat_id: USER, message_id: 100, reply_markup: { inline_keyboard: [] } } },
  ]);

  // Neither failing ends the run: logged, and the answer stays taken.
  const t2 = await setup(t);
  t2.bot.refuse.add('sendMessage');
  t2.bot.refuse.add('editMessageReplyMarkup');
  t2.bot.updates = [{ update_id: 1, callback_query: { id: 'c1', from: me, data: 'q:a1b2c3d4:0', message: { message_id: 100, chat: private_ } } }];
  const other = t2.channel();
  await other.poll(q);
  await other.accepted(q);
  assert.equal(other.offset, 2);
  assert.match(t2.events(), /channel-failed/);

  // A second answer of the same round, while another channel's was taken: let go, not confirmed;
  // answered() says so and takes the buttons off.
  const t3 = await setup(t);
  t3.bot.updates = [{ update_id: 1, callback_query: { id: 'c1', from: me, data: 'q:a1b2c3d4:0', message: { message_id: 100, chat: private_ } } }];
  const late = t3.channel();
  await late.poll(q);
  await late.accepted(q, false);
  await late.answered(q);
  assert.equal(late.offset, 2);
  assert.deepEqual(t3.bot.sent.slice(1).map((x) => [x.method, x.body['text'] ?? '']), [['sendMessage', MESSAGES.de.tg.alreadyAnswered], ['editMessageReplyMarkup', '']]);
});

test('the offset never passes an answer that is not accepted: answer as update 4, a foreign message as 5, the run ends before accepted; the next run gets the answer again', async (t) => {
  const s = await setup(t);
  const q = { ...QUESTION, refs: { telegram: '100' } };
  s.bot.updates = [
    { update_id: 3, message: { message_id: 6, from: me, chat: private_, text: '/start' } },
    { update_id: 4, message: { message_id: 9, from: me, chat: private_, text: 'bytes', reply_to_message: { message_id: 100 } } },
    { update_id: 5, message: { message_id: 10, from: stranger, chat: { id: 999, type: 'private' }, text: 'hi' } },
  ];
  const first = s.channel();
  assert.equal((await first.poll(q))?.text, 'bytes');
  assert.equal(first.offset, 4, 'up to the answer, not past it');
  // Polled again before acceptance: 4 and 5 come again and are skipped by update_id.
  s.bot.updates.push({ update_id: 6, message: { message_id: 11, from: stranger, chat: { id: 999, type: 'private' }, text: 'hi again' } });
  assert.equal(await first.poll(q), undefined);
  assert.equal(first.offset, 4);
  assert.deepEqual(s.bot.updates.map((u) => u.update_id), [4, 5, 6], 'nothing from 4 on is confirmed');

  // The run ends here. The next run's channel starts at 0 and gets the answer again.
  const next = s.channel();
  assert.equal((await next.poll(q))?.text, 'bytes');
  await next.accepted(q);
  assert.equal(next.offset, 5, 'past the answer once it is accepted');
  await next.poll(q);
  assert.equal(next.offset, 7, 'the foreign messages after it are dropped and confirmed');
  await next.poll(q);
  assert.deepEqual(s.bot.updates, [], 'nothing left on the server');
});

test('notices: catalog text, FR and PR link only; error and stop details stay on the machine; info is not sent', async (t) => {
  const s = await setup(t);
  const channel = s.channel();
  await channel.notify({ event: 'failed', fr: '0003', line: 'secret detail: /Users/x/.ssh', next: 'egon resume 0003', detail: 'diff --git a/x', path: '/tmp/log', link: 'https://github.com/o/r/pull/7' });
  await channel.notify({ event: 'info', line: 'nothing to take', next: 'x' });
  await channel.notify({ event: 'merged', fr: '0003', line: 'merged d56cf48', next: 'nothing' });
  assert.deepEqual(s.bot.messages(), ['FR 0003 ist Failed. Details auf test-mac: egon status\nhttps://github.com/o/r/pull/7', 'FR 0003 ist gemergt.']);
});

test('FR 0058 R6.8: a working copy that stayed goes out as catalog text: the FR, the Mac, what stayed, the command, egon cleanup', async (t) => {
  const s = await setup(t);
  const line = 'FR 0004 is finished; /var/egon/p/work/0004:  D package.json';
  const notice = { event: 'info' as const, fr: '0004', line, next: 'a next step' };
  await s.channel().notify({ ...notice, stayed: { worktree: false, clone: true, command: 'post_merge' } });
  // An info without it stays on the machine (R6.1).
  await s.channel().notify(notice);
  assert.deepEqual(s.bot.messages(), [MESSAGES.de.tg.stayed('0004', { worktree: false, clone: true, command: 'post_merge' }, 'test-mac', false)]);
  for (const m of [MESSAGES.en, MESSAGES.de]) {
    const text = m.tg.stayed('0004', { worktree: false, clone: true, command: 'post_merge' }, 'studio', true);
    for (const part of ['FR 0004', 'studio', 'post_merge', 'egon host do cleanup']) assert.ok(text.includes(part), text);
    assert.doesNotMatch(text, /package\.json|\/var|worktree/i);
  }
  assert.match(MESSAGES.en.tg.stayed('0004', { worktree: false, clone: true }, 'studio', true), /the agent's clone/);
  assert.match(MESSAGES.de.tg.stayed('0004', { worktree: false, clone: true }, 'studio', true), /Klon des Agents/);
  const both = MESSAGES.en.tg.stayed('0004', { worktree: true, clone: true }, 'studio', false);
  assert.match(both, /worktree.*agent's clone/);
  assert.match(both, /egon cleanup/);
  assert.doesNotMatch(both, /host do|undefined/);
});

test('FR 0029 R2: a reservation left behind goes out as catalog text with the FR, the instance, the date, the ways on and where the details are', async (t) => {
  const s = await setup(t);
  const mona = { id: '0015', instance: 'mona', since: '2026-11-30T03:00:00.000Z', left: true as const };
  const ben = { id: '0016', instance: 'ben', since: '2026-11-29T03:00:00.000Z', left: true as const };
  const channel = s.channel();
  // R2.3: German, attended. Nothing of the notice's own line or next step is in it.
  await channel.notify({ event: 'info', line: 'a line with /Users/x and a token', next: 'a next step', left: [mona] });
  // R2.5: the other notices of the kind info send nothing.
  await channel.notify({ event: 'info', line: 'FR 0015 is built elsewhere: mona', next: 'x' });
  await channel.notify({ event: 'info', line: 'FR 0016 waits for FR 0015, built elsewhere: their touches overlap in src/price.ts', next: 'x' });
  await channel.notify({ event: 'info', line: 'x', next: 'x', left: [] });
  assert.deepEqual(s.bot.messages(), [
    'Vor mehr als 24 Stunden reserviert und ohne offenen Pull Request: FR 0015 (mona, Mo 30.11. 04:00 MEZ). Vielleicht arbeitet niemand mehr daran. Auf dem Rechner, der ihn hält: egon resume 0015 --rebuild oder egon implement cancel 0015. Gibt es den Rechner nicht mehr: den Branch fr/0015 auf GitHub löschen. Details auf test-mac: egon status',
  ]);
  // R2.1: English.
  assert.equal(
    MESSAGES.en.tg.leftBehind([mona], undefined, 'test-mac'),
    'Reserved more than 24 hours ago and without an open pull request: FR 0015 (mona, Mon 30 Nov, 04:00 CET). Nobody may be working on it. On the machine that holds it: egon resume 0015 --rebuild, or egon implement cancel 0015. If that machine is gone: delete the branch fr/0015 on GitHub. Details on test-mac: egon status',
  );
  // R2.4: two in one message, the commands with a placeholder.
  assert.equal(
    MESSAGES.en.tg.leftBehind([mona, ben], 'egon host do status', 'Mac-mini'),
    'Reserved more than 24 hours ago and without an open pull request: FR 0015 (mona, Mon 30 Nov, 04:00 CET), FR 0016 (ben, Sun 29 Nov, 04:00 CET). Nobody may be working on them. On the machine that holds one: egon resume <id> --rebuild, or egon implement cancel <id>. If that machine is gone: delete the branch fr/<id> on GitHub. Details on Mac-mini: egon host do status',
  );
  assert.match(MESSAGES.de.tg.leftBehind([mona, ben], undefined, 'test-mac'), /^Vor mehr als 24 Stunden reserviert und ohne offenen Pull Request: FR 0015 \(mona, Mo 30\.11\. 04:00 MEZ\), FR 0016 \(ben, So 29\.11\. 04:00 MEZ\)\. Vielleicht arbeitet niemand mehr daran\. Auf dem Rechner, der einen hält: egon resume <id> --rebuild oder egon implement cancel <id>\./);
  // A name that reads as a domain is not sent: Telegram would make a link of it, with a preview
  // (security review of FR 0029). A login's form is sent as it is, `_` included.
  const domain = { ...mona, instance: 'gh-reauth.app' };
  assert.match(MESSAGES.en.tg.leftBehind([domain, { ...ben, instance: 'mona_corp' }], undefined, 'test-mac'), /^Reserved more than 24 hours ago and without an open pull request: FR 0015 \(an instance whose name is not shown here, Mon 30 Nov, 04:00 CET\), FR 0016 \(mona_corp, Sun 29 Nov, 04:00 CET\)\. /);
  assert.doesNotMatch(MESSAGES.de.tg.leftBehind([domain], undefined, 'test-mac'), /reauth/);
  assert.match(MESSAGES.de.tg.leftBehind([domain], undefined, 'test-mac'), /FR 0015 \(eine Instanz, deren Name hier nicht steht, Mo 30\.11\. 04:00 MEZ\)/);
  // At most ten reservations are listed, so a long list stays within Telegram's limit.
  const many = Array.from({ length: 60 }, (_, i) => ({ ...mona, id: String(1000 + i) }));
  const long = MESSAGES.en.tg.leftBehind(many, 'egon host do status', 'Mac-mini');
  assert.match(long, /FR 1009 \(mona, Mon 30 Nov, 04:00 CET\), and 50 more\. Nobody may be working on them\./);
  assert.doesNotMatch(long, /FR 1010/);
  assert.ok(long.length < 1000, `${long.length} characters`);
  assert.match(MESSAGES.de.tg.leftBehind(many, undefined, 'test-mac'), /FR 1009 \(mona, Mo 30\.11\. 04:00 MEZ\) und 50 weitere\. /);
  // R2.2: autonomous, the details are reached with egon host do status.
  mkdirSync(join(s.r.main, '.claude'), { recursive: true });
  writeFileSync(join(s.r.main, '.claude', 'egon.local.md'), '---\noperation: autonomous\n---\n');
  await s.channel().notify({ event: 'info', line: 'x', next: 'x', left: [mona] });
  assert.match(s.bot.messages().at(-1) ?? '', /Details auf test-mac: egon host do status$/);
});

test('the start of an FR: its title, this Mac\'s name and the FR\'s file on GitHub; the name where the details lie, in both languages', async (t) => {
  const s = await setup(t);
  const link = 'https://github.com/o/r/blob/abc/docs/features/ready/0013-specs.md';
  await s.channel().notify({ event: 'started', fr: '0013', title: 'The pages describe the specs', line: 'work begins: The pages describe the specs', next: 'follow it with egon watch 0013', link });
  assert.deepEqual(s.bot.messages(), [`egon arbeitet auf test-mac an FR 0013: The pages describe the specs\n${link}`]);
  // Without a title, the sentence still ends.
  assert.equal(MESSAGES.en.tg.started('0013', '', 'Mac-mini'), 'egon is working on FR 0013 on Mac-mini.');
  assert.equal(MESSAGES.en.tg.started('0013', 'Specs', 'Mac-mini'), 'egon is working on FR 0013 on Mac-mini: Specs');
  assert.equal(MESSAGES.en.tg.notice('stopped', '0013', 'egon host do status', 'Mac-mini'), 'FR 0013 stopped. Details on Mac-mini: egon host do status');
  assert.equal(MESSAGES.en.tg.notice('report', undefined, undefined, 'Mac-mini'), 'A report is ready on Mac-mini.');
  assert.equal(MESSAGES.en.tg.notice('stopped', '0013'), 'FR 0013 stopped. Details on the machine: egon status');
});

test('verify red on the base: the notice names the base branch and that the run waits for a new commit, not that it failed', async (t) => {
  const s = await setup(t);
  const channel = s.channel();
  const red = { event: 'waiting', line: 'verify is red on origin/main at abc1234 (verify: exit code 1); no FR starts', next: 'fix main; a new commit there runs verify again', path: '/tmp/base-verify.log', waiting: { for: 'base', base: 'main', tries: 1, then: 'again' } } as const;
  await channel.notify(red);
  await channel.notify({ ...red, since: '2026-12-15T20:51:00.000Z' });
  // With every try on the commit used, the run says that it no longer tries by itself.
  await channel.notify({ ...red, line: 'verify stayed red on origin/main at abc1234 in 3 tries (verify: exit code 1); no FR starts', waiting: { for: 'base', base: 'main', tries: 3, then: 'commit' } });
  const said = 'verify ist auf main rot. egon prüft verify von selbst erneut, startet aber so lange keinen neuen FR, bis verify dort besteht. Details auf test-mac: egon status';
  assert.deepEqual(s.bot.messages(), [
    said,
    `${said} Gleich seit 2026-12-15 20:51 UTC.`,
    'verify ist auf main nach 3 Versuchen rot. egon prüft nicht mehr von selbst und startet keinen FR, bis ein neuer Commit auf main verify besteht. Details auf test-mac: egon status',
  ]);
  assert.equal(
    MESSAGES.en.tg.waiting({ for: 'base', base: 'main', tries: 1, then: 'again' }, 'egon host do status', 'Mac-mini'),
    'verify is red on main. egon runs verify again by itself, but starts no new FR until verify passes there. Details on Mac-mini: egon host do status',
  );
  // A run that ends here does not try again by itself: the next one does.
  assert.equal(
    MESSAGES.en.tg.waiting({ for: 'base', base: 'main', tries: 1, then: 'run' }),
    'verify is red on main. egon starts no FR until verify passes there; the next egon run tries again. Details on the machine: egon status',
  );
  assert.equal(
    MESSAGES.de.tg.waiting({ for: 'base', base: 'main', tries: 1, then: 'run' }),
    'verify ist auf main rot. egon startet keinen FR, bis verify dort besteht; der nächste egon run prüft erneut. Details auf dem Rechner: egon status',
  );
  assert.equal(
    MESSAGES.en.tg.waiting({ for: 'base', base: 'main', tries: 3, then: 'commit' }, 'egon host do status', 'Mac-mini'),
    'verify is still red on main after 3 tries. egon no longer runs it again by itself and starts no FR until a new commit on main passes verify. Details on Mac-mini: egon host do status',
  );
});

test('a run that takes no FR and waits says what it waits for, not that it failed; file names and error text stay on the machine', async (t) => {
  const s = await setup(t);
  const channel = s.channel();
  const failed = { event: 'waiting', next: 'x' } as const;
  await channel.notify({ ...failed, line: 'main pins egon v0.40.0; this run is egon v0.39.4', waiting: { for: 'pin', base: 'main', pinned: 'v0.40.0', running: 'v0.39.4' } });
  await channel.notify({ ...failed, line: 'the pin requires egon v0.40.0, but installing it failed: secret detail', waiting: { for: 'install', pinned: 'v0.40.0', running: 'v0.39.4' } });
  await channel.notify({ ...failed, line: 'local_env names .env.secret, which is not in /var/egon/p/env', waiting: { for: 'local_env' } });
  await channel.notify({ ...failed, line: '.env.secret is not ignored by git in /var/egon/p/work/base', waiting: { for: 'ignore' } });
  await channel.notify({ ...failed, line: 'FR 0005 has been Failed since 2026-12-15: secret detail', waiting: { for: 'failed_frs', frs: ['0005'] } });
  await channel.notify({ ...failed, line: 'FR 0005 has been Failed since 2026-12-15: secret detail', waiting: { for: 'failed_frs', frs: ['0005', '0007'] } });
  const details = 'Details auf test-mac: egon status';
  assert.deepEqual(s.bot.messages(), [
    `main pinnt egon v0.40.0, hier läuft v0.39.4. egon startet keinen FR, bis v0.40.0 installiert ist. ${details}`,
    `egon konnte v0.40.0 nicht installieren und läuft weiter mit v0.39.4. egon startet keinen FR, bis v0.40.0 installiert ist. ${details}`,
    `Eine lokale Env-Datei fehlt, ist nicht lesbar oder enthält einen Namen, den das Profil nicht zulässt. egon startet keinen FR, bis sie korrigiert ist. ${details}`,
    `Eine lokale Env-Datei steht nicht in .gitignore. egon startet keinen FR, bis ein Pull Request sie dort aufnimmt. ${details}`,
    `FR 0005 ist Failed. egon startet keinen FR, bis er mit resume wieder freigegeben ist. ${details}`,
    `FR 0005, 0007 sind Failed. egon startet keinen FR, bis sie mit resume wieder freigegeben sind. ${details}`,
  ]);
  const en = (w: Parameters<typeof MESSAGES.en.tg.waiting>[0]) => MESSAGES.en.tg.waiting(w, 'egon host do status', 'Mac-mini');
  const on = 'Details on Mac-mini: egon host do status';
  assert.equal(en({ for: 'pin', base: 'main', pinned: 'v0.40.0', running: 'v0.39.4' }), `main pins egon v0.40.0, and v0.39.4 is running here. egon starts no FR until v0.40.0 is installed. ${on}`);
  assert.equal(en({ for: 'install', pinned: 'v0.40.0', running: 'v0.39.4' }), `egon could not install v0.40.0 and keeps running v0.39.4. egon starts no FR until v0.40.0 is installed. ${on}`);
  assert.equal(en({ for: 'local_env' }), `A local env file is missing, cannot be read or has a name the profile does not allow. egon starts no FR until it is fixed. ${on}`);
  assert.equal(en({ for: 'ignore' }), `A local env file is not in .gitignore. egon starts no FR until a pull request adds it there. ${on}`);
  assert.equal(en({ for: 'failed_frs', frs: ['0005'] }), `FR 0005 is Failed. egon starts no FR until it is resumed. ${on}`);
  assert.equal(en({ for: 'failed_frs', frs: ['0005', '0007'] }), `FR 0005, 0007 are Failed. egon starts no FR until they are resumed. ${on}`);
});

test('notices of an autonomous project name egon host do status: the run state lies in /var/egon, not in the person\'s checkout', async (t) => {
  const s = await setup(t);
  mkdirSync(join(s.r.main, '.claude'), { recursive: true });
  writeFileSync(join(s.r.main, '.claude', 'egon.local.md'), '---\noperation: autonomous\n---\n');
  const channel = s.channel();
  await channel.notify({ event: 'failed', line: 'the pick session failed twice', next: 'x' });
  await channel.notify({ event: 'halted', line: 'red on main', next: 'x' });
  // A reminder of the same failure names since when: a time, no command output.
  await channel.notify({ event: 'failed', line: 'the run still ends …', next: 'x', since: '2026-12-05T23:50:00.000Z' });
  assert.deepEqual(s.bot.messages(), [
    'Der Lauf ist Failed. Details auf test-mac: egon host do status',
    'Die Warteschlange ist angehalten. Details auf test-mac: egon host do status',
    'Der Lauf ist Failed. Details auf test-mac: egon host do status Gleich seit 2026-12-05 23:50 UTC.',
  ]);
});

test('the tools of the Mac (ADR-010 §2.10): names and versions go out, the line with its log path and account stays on the machine', async (t) => {
  const s = await setup(t);
  const channel = s.channel();
  await channel.notify({
    event: 'tools',
    line: "the nightly update of egon's tools failed: claude (brew upgrade); brew's output is in /var/egon/_tools/state/update.log",
    next: 'egon host list shows the tools and the last nightly update',
    tools: { updated: [{ tool: 'git', from: '2.56.0', to: '2.56.1' }], failed: [{ tool: 'claude', step: 'upgrade' }] },
  });
  // A tools notice without its news says nothing.
  await channel.notify({ event: 'tools', line: 'x', next: 'x' });
  assert.deepEqual(s.bot.messages(), ['egons Werkzeuge auf diesem Mac sind aktualisiert: git 2.56.0 → 2.56.1. Das nächtliche Update von egons Werkzeugen schlug fehl: claude. Details auf test-mac: egon host list']);

  // A Mac set up below this release's level: the person's own egon comes first, which only
  // egon update raises, while the daemon follows the pin itself (live, 2026-12-11).
  await channel.notify({ event: 'tools', line: 'x', next: 'x', tools: { updated: [], failed: [], host: { level: 1, need: 3 } } });
  assert.equal(s.bot.messages().at(-1), 'egon host install --yes muss auf diesem Mac noch einmal laufen, nach egon update im Checkout des Projekts (eingerichtet auf Stufe 1, dieses egon braucht 3). Details auf test-mac: egon host list');
});

// FR 0048
test('R3.6: a night that waited goes out in the person\'s language, without the line and without another project\'s name', async (t) => {
  const s = await setup(t);
  await s.channel().notify({
    event: 'tools',
    line: 'nothing-of-the-line',
    next: 'x',
    tools: { updated: [], failed: [], waited: { tools: ['claude', 'git'], minutes: 180, own: true, others: 1 } },
  });
  assert.deepEqual(s.bot.messages(), [
    'Das nächtliche Update von egons Werkzeugen hat nichts aktualisiert und claude, git für die nächste Nacht gelassen: Es wartete 180 Minuten, und dieses Projekt und ein weiteres auf diesem Mac waren noch beschäftigt. Details auf test-mac: egon host list',
  ]);
  const en = MESSAGES.en.tg.tools({ updated: [], failed: [], waited: { tools: ['claude', 'git'], minutes: 180, own: true, others: 1 } });
  assert.equal(en, "The nightly update of egon's tools upgraded nothing and left claude, git to the next night: it waited 180 minutes, and this project and one other on this Mac were still busy. Details on the machine: egon host list");
});

// FR 0045
test('FR 0045 R2.2: a git that failed its check goes out in the person\'s language, without the reason', async (t) => {
  const s = await setup(t);
  const tools = { updated: [], failed: [], check: { tool: 'git' as const, version: '2.98.0' } };
  await s.channel().notify({
    event: 'tools',
    line: 'git 2.98.0 failed: git fetch origin failed: egon ended the call after 120 seconds, its time limit',
    next: 'x',
    tools,
  });
  assert.deepEqual(s.bot.messages(), ['git 2.98.0 hat egons Prüfung eines neuen git nicht bestanden; kein FR geht weiter, bis sie besteht. Details auf test-mac: egon host list']);
  assert.equal(MESSAGES.en.tg.tools(tools), "git 2.98.0 failed egon's check for a new git; no FR continues until it passes. Details on the machine: egon host list");
});

test('a network error or a second poller never ends the run: logged without the token, then a growing pause; 409 is said once', async (t) => {
  const s = await setup(t);
  const channel = s.channel();
  s.bot.fail = 'network';
  assert.equal(await channel.poll(QUESTION), undefined);
  assert.ok(!s.events().includes(TOKEN) && !s.events().includes('AAAbbb'));
  assert.match(s.events(), /telegram getUpdates: connect ECONNREFUSED https:\/\/api\.telegram\.org\/bot<token>\/getUpdates; next try in 5 s/);
  s.bot.fail = undefined;
  const calls = s.bot.offsets.length;
  assert.equal(await channel.poll(QUESTION), undefined);
  assert.equal(s.bot.offsets.length, calls, 'no call during the pause');
  s.clock.t += 5_000;
  s.bot.fail = 409;
  await channel.poll(QUESTION);
  s.clock.t += 10_000;
  await channel.poll(QUESTION);
  const told = s.ctx.captured.stdout.filter((l) => /another process is polling the bot @sandbox_bot \(HTTP 409\)/.test(l));
  assert.equal(told.length, 1);
});

test('awaitAnswer: a failed send is tried again, the message reference goes with the question, accepted comes after the run state', async (t) => {
  const calls: string[] = [];
  let asks = 0;
  const channel: Channel = {
    name: 'telegram',
    tracksMessages: true,
    async notify() {},
    async ask() {
      asks += 1;
      calls.push(`ask ${asks}`);
      if (asks === 1) throw new Error('network');
      return '77';
    },
    async poll(q: AskedQuestion): Promise<ChannelAnswer | undefined> {
      calls.push(`poll ${q.refs['telegram'] ?? '-'}`);
      return q.refs['telegram'] === '77' ? { text: 'bytes', sender: USER, at: 'now' } : undefined;
    },
    async accepted(q, taken) {
      calls.push(`accepted ${q.id}${taken ? '' : ' (not taken)'}`);
    },
    async answered() {},
  };
  const s = await setup(t);
  const out = await awaitAnswer(s.ctx, s.r, [channel, new ConsoleChannel(s.ctx, MESSAGES.en)], { fr: '0003', session: 's', stage: 'build', askedAt: '2026-12-01T09:00:00Z', text: 'q', context: '', options: [] }, 24, {
    sleep: async () => {},
    pollSeconds: 1,
    repeatMinutes: 60,
  });
  assert.equal(out.answered, true);
  assert.deepEqual(calls, ['ask 1', 'ask 2', 'poll 77', `accepted ${questionId('0003', 's', '2026-12-01T09:00:00Z')}`]);
  assert.match(s.events(), /channel-failed.*telegram: network/);
  // The terminal, and with it the daemon's run.log, says that it came and what it was.
  assert.match(s.ctx.captured.stdout.join('\n'), /^\[answered\] FR 0003: bytes \(telegram\)$/m);
});

test('local settings: channels.telegram needs the numeric user ID as a string; the bot name is optional', () => {
  const ok = parseLocal('---\nchannels:\n  telegram:\n    user_id: "4242"\n    bot: "@sandbox_bot"\n---\n');
  assert.deepEqual(ok.telegram, { userId: '4242', bot: 'sandbox_bot', token: { kind: 'keychain' } });
  assert.throws(() => parseLocal('---\nchannels:\n  telegram:\n    user_id: "me"\n---\n'), /channels\.telegram\.user_id must be the numeric Telegram user ID/);
});

test('local settings for a group: chat_id and people by name; each ID once; not with user_id; people needs chat_id', () => {
  const ok = parseLocal('---\nchannels:\n  telegram:\n    chat_id: "-1005"\n    people:\n      bo: "4242"\n      anna: "77"\n---\n');
  assert.deepEqual(ok.telegram, { chatId: '-1005', people: { bo: '4242', anna: '77' }, token: { kind: 'keychain' } });
  const fails = (body: string, pattern: RegExp) => assert.throws(() => parseLocal(`---\nchannels:\n  telegram:\n${body}---\n`), pattern);
  fails('    chat_id: "1005"\n    people:\n      bo: "4242"\n', /chat_id must be the numeric chat ID of a group/);
  fails('    chat_id: "-1005"\n', /people must name who may answer in the group/);
  fails('    chat_id: "-1005"\n    people:\n      bo: "4242"\n      bob: "4242"\n', /people\.bob has the same user ID as bo/);
  fails('    chat_id: "-1005"\n    people:\n      bo: "me"\n', /people\.bo must be the numeric Telegram user ID/);
  fails('    chat_id: "-1005"\n    people:\n      "b o": "4242"\n', /must be a short name/);
  fails('    user_id: "4242"\n    chat_id: "-1005"\n    people:\n      bo: "4242"\n', /user_id is for the private chat/);
  fails('    user_id: "4242"\n    people:\n      bo: "4242"\n', /people is for a group/);
});

test("an autonomous project takes the person's group: chat_id and people in the core's settings, no user_id", () => {
  const p = project({ config: { hostRoot: '/var/egon' } } as Ctx, { launchDaemons: '/Library/LaunchDaemons', sudoersDir: '/etc/sudoers.d' } as HostSystem, 'o-r', 'o/r');
  const mine = parseLocal('---\nclaude_token: keychain\nclaude_token_created: 2026-12-01\napp_id: "123"\napp_key: keychain\nchannels:\n  telegram:\n    chat_id: "-1005"\n    people:\n      bo: "4242"\n      anna: "77"\n    bot: sandbox_bot\n---\n');
  const core = parseLocal(coreLocal(p, mine));
  assert.deepEqual(core.telegram, { chatId: '-1005', people: { bo: '4242', anna: '77' }, bot: 'sandbox_bot', token: { kind: 'file', path: '/var/egon/o-r/secrets/telegram-token' } });
});

test('a group: everything goes there; a button per option and one for an own answer, also without options', async (t) => {
  const s = await setup(t);
  const channel = s.groupChannel();
  assert.equal(await channel.ask(QUESTION), '100');
  const first = s.bot.sent[0]?.body ?? {};
  assert.equal(first['chat_id'], GROUP);
  assert.match(String(first['text']), /Zum Antworten eine Option oder „Eigene Antwort…“ antippen\. Nur eine Antwort zählt\. Frist: Mi 2\.12\. 10:00 MEZ$/);
  assert.deepEqual(first['reply_markup'], {
    inline_keyboard: [[{ text: '1. characters', callback_data: 'q:a1b2c3d4:0' }], [{ text: '2. bytes', callback_data: 'q:a1b2c3d4:1' }], [{ text: 'Eigene Antwort…', callback_data: 't:a1b2c3d4' }]],
  });
  await channel.ask({ ...QUESTION, options: [] });
  assert.deepEqual(s.bot.sent[1]?.body['reply_markup'], { inline_keyboard: [[{ text: 'Eigene Antwort…', callback_data: 't:a1b2c3d4' }]] });
  await channel.notify({ event: 'merged', fr: '0003', line: 'merged', next: '' });
  assert.equal(s.bot.sent[2]?.body['chat_id'], GROUP);
  await channel.registerCommands();
  assert.deepEqual(s.bot.sent[3], { method: 'setMyCommands', body: { commands: [{ command: 'open', description: MESSAGES.de.tg.openCommand }], scope: { type: 'chat', chat_id: GROUP } } });
});

test('a group: only people answer, by button; anyone else gets a short message; talk, a reply to the question and the group itself never count', async (t) => {
  const s = await setup(t);
  const q = { ...QUESTION, refs: { telegram: '100' } };
  s.bot.updates = [
    { update_id: 1, callback_query: { id: 'c1', from: stranger, data: 'q:a1b2c3d4:1', message: { message_id: 100, chat: team } } },
    { update_id: 2, callback_query: { id: 'c2', from: anna, data: 'q:a1b2c3d4:1', message: { message_id: 100, chat: { id: -9, type: 'group' } } } },
    { update_id: 3, message: { message_id: 5, from: anna, chat: team, text: 'bytes, I think', reply_to_message: { message_id: 100 } } },
    { update_id: 4, message: { message_id: 6, from: { id: 1087968824, first_name: 'Group' }, sender_chat: { id: Number(GROUP) }, chat: team, text: 'bytes', reply_to_message: promptOf('a1b2c3d4', 'Group', 1087968824) } },
    { update_id: 5, message: { message_id: 7, from: me, chat: team, text: 'what do you all think?' } },
    { update_id: 6, message: { message_id: 8, from: me, chat: team, text: '/start@sandbox_bot' } },
  ];
  const channel = s.groupChannel();
  assert.equal(await channel.poll(q), undefined);
  assert.deepEqual(s.bot.sent, [{ method: 'answerCallbackQuery', body: { callback_query_id: 'c1', text: 'Nur registrierte Personen können antworten.' } }], 'only the stranger hears back, and only they see it');
  assert.equal(channel.offset, 7, 'all of it is confirmed');

  s.bot.updates.push({ update_id: 7, callback_query: { id: 'c3', from: anna, data: 'q:a1b2c3d4:1', message: { message_id: 100, chat: team } } });
  assert.deepEqual(await channel.poll(q), { text: 'bytes', sender: ANNA, by: 'anna', at: '2026-12-01T09:00:00.000Z' });
  assert.deepEqual(s.bot.sent.at(-1), { method: 'answerCallbackQuery', body: { callback_query_id: 'c3', text: 'Antwort erhalten.' } });
});

test('a group: own answer sends a prompt naming the person; only their reply to it answers this question', async (t) => {
  const s = await setup(t);
  const q = { ...QUESTION, refs: { telegram: '100' } };
  s.bot.updates = [{ update_id: 1, callback_query: { id: 'c1', from: anna, data: 't:a1b2c3d4', message: { message_id: 100, chat: team } } }];
  const channel = s.groupChannel();
  assert.equal(await channel.poll(q), undefined);
  assert.deepEqual(s.bot.sent, [
    { method: 'answerCallbackQuery', body: { callback_query_id: 'c1', text: MESSAGES.de.tg.writeBelow } },
    {
      method: 'sendMessage',
      body: {
        chat_id: GROUP,
        text: 'anna, deine Antwort auf die Frage zu FR 0003: antworte auf diese Nachricht. (a1b2c3d4)',
        entities: [{ type: 'text_mention', offset: 0, length: 4, user: { id: 77 } }],
        reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'Deine Antwort' },
        reply_parameters: { message_id: 100, allow_sending_without_reply: true },
      },
    },
  ]);
  s.bot.updates.push(
    // Bo replies to Anna's prompt; a prompt of another question; another bot's look-alike.
    { update_id: 2, message: { message_id: 9, from: me, chat: team, text: 'bytes', reply_to_message: promptOf('a1b2c3d4', 'anna', 77) } },
    { update_id: 3, message: { message_id: 10, from: anna, chat: team, text: 'bytes', reply_to_message: promptOf('ffffffff', 'anna', 77) } },
    { update_id: 4, message: { message_id: 11, from: anna, chat: team, text: 'bytes', reply_to_message: promptOf('a1b2c3d4', 'anna', 77, { id: 8, is_bot: true, username: 'other_bot' }) } },
  );
  assert.equal(await channel.poll(q), undefined);
  assert.equal(s.bot.sent.length, 2, 'nothing said to any of them');
  s.bot.updates.push({ update_id: 5, message: { message_id: 12, from: anna, chat: team, text: ' count bytes, not characters ', reply_to_message: promptOf('a1b2c3d4', 'anna', 77) } });
  assert.deepEqual(await channel.poll(q), { text: 'count bytes, not characters', sender: ANNA, by: 'anna', at: '2026-12-01T09:00:00.000Z' });
});

test('a group: /open sends the question again; the answer is said with the name, the buttons go from every copy, a later press names who answered', async (t) => {
  const s = await setup(t);
  const q = { ...QUESTION, refs: { telegram: '90' } };
  const at = (minutesAgo: number) => Math.floor(s.clock.t / 1000) - minutesAgo * 60;
  s.bot.updates = [
    { update_id: 1, message: { message_id: 20, date: at(1), from: stranger, chat: team, text: '/open' } },
    { update_id: 2, message: { message_id: 21, date: at(30), from: me, chat: team, text: '/open@sandbox_bot' } },
    { update_id: 3, message: { message_id: 22, date: at(0), from: me, chat: team, text: '/open@other_bot' } },
    { update_id: 4, message: { message_id: 23, date: at(0), from: me, chat: team, text: '/open@Sandbox_Bot' } },
  ];
  const channel = s.groupChannel();
  assert.equal(await channel.poll(q), undefined);
  const copies = s.bot.sent.filter((x) => x.method === 'sendMessage');
  assert.equal(copies.length, 2, 'the fresh ones only, for anyone in the group, for this bot');
  assert.match(String(copies[0]?.body['text']), /^Frage zu FR 0003 \(build\)/);

  s.bot.updates.push({ update_id: 5, callback_query: { id: 'c1', from: me, data: 'q:a1b2c3d4:0', message: { message_id: 101, chat: team } } });
  assert.equal((await channel.poll(q))?.by, 'bo');
  await channel.accepted(q);
  // The question was 90; /open's copies came as 100 and 101.
  const after = s.bot.sent.slice(s.bot.sent.findIndex((x) => x.body['callback_query_id'] === 'c1') + 1);
  assert.deepEqual(
    after.map((x) => [x.method, x.method === 'sendMessage' ? x.body['text'] : x.body['message_id']]),
    [
      ['sendMessage', 'Antwort von bo übernommen: characters. FR 0003 geht weiter.'],
      ['editMessageReplyMarkup', 90],
      ['editMessageReplyMarkup', 100],
      ['editMessageReplyMarkup', 101],
    ],
  );

  // Anna presses a button of the answered question.
  s.bot.updates.push({ update_id: 6, callback_query: { id: 'c2', from: anna, data: 'q:a1b2c3d4:1', message: { message_id: 100, chat: team } } });
  assert.equal(await channel.poll({ ...q, id: 'bbbbbbbb' }), undefined);
  assert.deepEqual(s.bot.sent.at(-1), { method: 'answerCallbackQuery', body: { callback_query_id: 'c2', text: 'Diese Frage ist schon beantwortet, von bo.' } });
});

test('a group that became a supergroup: said once on the machine with the new ID; a refusal names it too', async (t) => {
  const s = await setup(t);
  s.bot.updates = [
    { update_id: 1, message: { message_id: 1, from: me, chat: team, migrate_to_chat_id: -100999 } },
    { update_id: 2, message: { message_id: 2, from: me, chat: team, migrate_to_chat_id: -100999 } },
  ];
  await s.groupChannel().poll({ ...QUESTION, refs: { telegram: '100' } });
  const said = s.ctx.captured.stdout.filter((l) => /supergroup/.test(l));
  assert.deepEqual(said, ['telegram: the group is a supergroup now, with the chat ID -100999: set channels.telegram.chat_id to "-100999" in .claude/egon.local.md']);
  const refused = new TelegramError('sendMessage', 400, 'Bad Request: group chat was upgraded to a supergroup chat', '-100999');
  assert.match(refused.message, /upgraded to a supergroup chat; the group is a supergroup now, with the chat ID -100999/);
});

test('awaitAnswer: who answered goes into the run state, the event and the other channels', async (t) => {
  const s = await setup(t);
  const channel: Channel = {
    name: 'telegram',
    async notify() {},
    async ask() {},
    async poll(): Promise<ChannelAnswer | undefined> {
      return { text: 'bytes', sender: ANNA, by: 'anna', at: 'now' };
    },
    async answered() {},
  };
  const asked = { session: 's', stage: 'build' as const, askedAt: '2026-12-01T09:00:00Z', text: 'q', context: '', options: [] };
  writeFrState(s.r, { ...initialFrState({ id: '0003', base: 'main', baseSha: 'b', worktree: '/w', startedAt: '2026-12-01T08:00:00Z' }), questions: [asked] });
  await awaitAnswer(s.ctx, s.r, [channel, new ConsoleChannel(s.ctx, MESSAGES.en)], { fr: '0003', session: 's', stage: 'build', askedAt: '2026-12-01T09:00:00Z', text: 'q', context: '', options: [] }, 24, { sleep: async () => {}, pollSeconds: 1, repeatMinutes: 60 });
  assert.deepEqual(readFrState(s.r, '0003')?.questions[0]?.answer, { text: 'bytes', sender: ANNA, by: 'anna', channel: 'telegram', at: 'now' });
  assert.match(s.events(), /"answered".*telegram, anna 77/);
  assert.match(s.ctx.captured.stdout.join('\n'), /^\[answered\] FR 0003: bytes \(telegram, anna\)$/m);
});

test('telegram link: names who sent /start in a private chat, with the user ID, and confirms nothing', async (t) => {
  const s = await setup(t);
  await s.ctx.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: s.r.main });
  s.bot.updates = [
    { update_id: 1, message: { message_id: 1, from: { id: 4242, first_name: 'Bo', last_name: 'M', username: 'bo' }, chat: private_, text: '/start' } },
    { update_id: 2, message: { message_id: 2, from: stranger, chat: { id: -5, type: 'group' }, text: '/start' } },
  ];
  const reads: string[][] = [];
  const keychain = new Keychain({}, fakeRunner(async (call) => {
    reads.push([...call.args]);
    return result(`${TOKEN}\n`);
  }).runner);
  const code = await telegramCommand(() => keychain).run(s.ctx, ['link']);
  assert.equal(code, EXIT.ok);
  const out = s.ctx.captured.stdout.join('\n');
  assert.match(out, /bot @sandbox_bot of o\/r/);
  assert.match(out, /\/start from Bo M \(@bo\), user ID 4242/);
  assert.doesNotMatch(out, /\/start from Eve/, 'a /start in a group is not the private chat');
  assert.match(out, /group "\(no title\)", chat ID -5\n {2}\/start@sandbox_bot from Eve, user ID 999/);
  assert.match(out, /user_id: "4242"\n {4}bot: sandbox_bot/);
  assert.match(out, /or, for the group, in \.claude\/egon\.local\.md:\nchannels:\n {2}telegram:\n {4}chat_id: "-5"\n {4}people:\n {6}eve: "999"\n {4}bot: sandbox_bot/);
  assert.ok(!out.includes(TOKEN));
  assert.deepEqual(s.bot.offsets, [0], 'read without confirming');
  assert.deepEqual(reads[0], ['find-generic-password', '-a', 'o/r', '-s', 'egon-telegram-token', '-w']);
});

test('telegram link before anyone sent /start: the block "Your turn" says what to do in Telegram, then here', async (t) => {
  const s = await setup(t);
  await s.ctx.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: s.r.main });
  s.bot.updates = [];
  const keychain = new Keychain({}, fakeRunner(async () => result(`${TOKEN}\n`)).runner);
  const together = 'add @sandbox_bot to a private group of yours as a member, not an administrator, and each person who may answer sends /start@sandbox_bot there once.';
  const turn = (group: string) =>
    yourTurn({
      where: 'In Telegram, then in this terminal:',
      steps: [
        { say: 'Alone: open https://t.me/sandbox_bot and send /start to the bot.' },
        { say: group },
        { say: 'Then see who sent it, to confirm the IDs:', copy: ['egon telegram link'] },
      ],
    }).join('\n');
  s.bot.joinGroups = true;
  assert.equal(await telegramCommand(() => keychain).run(s.ctx, ['link']), EXIT.refused);
  assert.ok(s.ctx.captured.stdout.join('\n').endsWith(turn(`Several people: ${together}`)), s.ctx.captured.stdout.join('\n'));

  // A bot kept out of groups was never added to one, and Telegram said nothing (live,
  // 2026-12-09): the group way allows it first.
  s.ctx.captured.stdout.length = 0;
  s.bot.joinGroups = false;
  assert.equal(await telegramCommand(() => keychain).run(s.ctx, ['link']), EXIT.refused);
  assert.ok(
    s.ctx.captured.stdout.join('\n').endsWith(turn(`Several people: in @BotFather, allow groups first (send /setjoingroups, choose @sandbox_bot, then Enable); then ${together}`)),
    s.ctx.captured.stdout.join('\n'),
  );
});

test('telegram link for a group: the group the bot was added to, who sent /start@<bot>, never a bot or the group itself; a supergroup under its new ID', async (t) => {
  const s = await setup(t);
  await s.ctx.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: s.r.main });
  const old = { id: -5, type: 'group', title: 'egon team' };
  const team = { id: -1005, type: 'supergroup', title: 'egon team' };
  s.bot.updates = [
    { update_id: 1, message: { message_id: 1, from: me, chat: old, new_chat_members: [{ id: 1, is_bot: true, username: 'sandbox_bot' }] } },
    { update_id: 2, message: { message_id: 2, from: { id: 4242, first_name: 'Bo', username: 'bo' }, chat: old, text: '/start@sandbox_bot' } },
    { update_id: 3, message: { message_id: 3, from: me, chat: old, migrate_to_chat_id: -1005 } },
    { update_id: 4, message: { message_id: 4, from: { id: 77, first_name: 'Anna Lena' }, chat: team, text: '/start@sandbox_bot' } },
    { update_id: 5, message: { message_id: 5, from: { id: 1087968824, first_name: 'Group' }, sender_chat: { id: -1005 }, chat: team, text: '/start@sandbox_bot' } },
    { update_id: 6, message: { message_id: 6, from: { id: 8, is_bot: true, username: 'other_bot' }, chat: team, text: '/start@sandbox_bot' } },
    { update_id: 7, message: { message_id: 7, from: stranger, chat: team, text: '/start@other_bot' } },
  ];
  const keychain = new Keychain({}, fakeRunner(async () => result(`${TOKEN}\n`)).runner);
  assert.equal(await telegramCommand(() => keychain).run(s.ctx, ['link']), EXIT.ok);
  const out = s.ctx.captured.stdout.join('\n');
  assert.match(out, /group "egon team", chat ID -1005\n {2}\/start@sandbox_bot from Anna Lena, user ID 77\n {2}\/start@sandbox_bot from Bo \(@bo\), user ID 4242\n/);
  assert.doesNotMatch(out, /chat ID -5\b/, 'the old ID is gone');
  assert.doesNotMatch(out, /Group|other_bot|Eve/);
  assert.match(out, /after the people confirm the names, in \.claude\/egon\.local\.md:\nchannels:\n {2}telegram:\n {4}chat_id: "-1005"\n {4}people:\n {6}annalena: "77"\n {6}bo: "4242"\n {4}bot: sandbox_bot/);
  assert.doesNotMatch(out, /user_id:/);
  assert.deepEqual(s.bot.offsets, [0], 'read without confirming');
});

test('telegram link with the token in a file: read there before user_id is known; the lines to copy name it', async (t) => {
  const s = await setup(t);
  await s.ctx.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: s.r.main });
  const path = secretFile(secretsDir(t), 'telegram', `${TOKEN}\n`);
  mkdirSync(join(s.r.main, '.claude'), { recursive: true });
  writeFileSync(join(s.r.main, '.claude', 'egon.local.md'), `---\nchannels:\n  telegram:\n    token: file:${path}\n---\n`);
  s.bot.updates = [{ update_id: 1, message: { message_id: 1, from: { id: 4242, first_name: 'Bo' }, chat: private_, text: '/start' } }];
  const { runner, calls } = fakeRunner(async () => result('', 44));
  assert.equal(await telegramCommand(() => new Keychain({}, runner)).run(s.ctx, ['link']), EXIT.ok);
  const out = s.ctx.captured.stdout.join('\n');
  assert.ok(out.includes(`bot @sandbox_bot of o/r (token in ${path}, not shown)`), out);
  assert.ok(out.includes(`    user_id: "4242"\n    bot: sandbox_bot\n    token: file:${path}`), out);
  assert.ok(!out.includes(TOKEN));
  assert.deepEqual(calls, [], 'the Keychain is not asked');
});

test('the channel without user_id: refused before anything is sent, with the command that finds it', async (t) => {
  const s = await setup(t);
  const keychain = new Keychain({}, fakeRunner(async () => result(`${TOKEN}\n`)).runner);
  // The command that finds the ID stands apart in the turn, then where it goes (2026-12-06).
  await assert.rejects(openTelegram(s.ctx, s.r, { token: KEYCHAIN }, MESSAGES.de, keychain), (e: unknown) => {
    assert.ok(e instanceof UsageError);
    assert.equal(e.message, 'channels.telegram has no user_id');
    assert.deepEqual(e.turn?.steps[0]?.copy, ['egon telegram link']);
    assert.equal(e.turn?.steps[1]?.say, 'Note that ID as user_id under channels.telegram in .claude/egon.local.md.');
    return true;
  });
  assert.deepEqual(s.bot.sent, []);
});

test('a button press too old to confirm: the answer counts, and "received" goes as a plain message', async (t) => {
  const s = await setup(t);
  s.bot.refuse.add('answerCallbackQuery');
  s.bot.updates = [{ update_id: 1, callback_query: { id: 'c1', from: me, data: 'q:a1b2c3d4:0', message: { message_id: 100, chat: private_ } } }];
  const answer = await s.channel().poll({ ...QUESTION, refs: { telegram: '100' } });
  assert.equal(answer?.text, 'characters');
  assert.deepEqual(s.bot.messages(), [MESSAGES.de.tg.taken]);
  assert.match(s.events(), /query is too old/);
});

test('awaitAnswer with a long-polling channel: no pause of its own, every channel polled at once', async (t) => {
  const s = await setup(t);
  let sleeps = 0;
  let inFlight = 0;
  let together = 0;
  const slow = (name: string, answerAt: number): Channel => {
    let polls = 0;
    return {
      name,
      longPolls: name === 'telegram',
      async notify() {},
      async ask() {},
      async poll() {
        inFlight += 1;
        together = Math.max(together, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
        polls += 1;
        return polls >= answerAt ? { text: name, sender: 'x', at: 'now' } : undefined;
      },
      async answered() {},
    };
  };
  const out = await awaitAnswer(s.ctx, s.r, [slow('telegram', 99), slow('local', 3)], { fr: '0003', session: 's', stage: 'build', askedAt: '2026-12-01T09:00:00Z', text: 'q', context: '', options: [] }, 24, {
    sleep: async () => {
      sleeps += 1;
    },
    pollSeconds: 30,
    repeatMinutes: 60,
  });
  assert.equal(out.answered && out.channel, 'local');
  assert.equal(sleeps, 0);
  assert.equal(together, 2, 'both channels polled at the same time');
});

test('FR 0034 R4.4: a repeat of an approval says since when, with the link on its own line and nothing of the notice\'s line', async (t) => {
  const s = await setup(t, MESSAGES.en);
  await s.channel().notify({ event: 'waiting_approval', fr: '0004', line: 'contracts/api.md has a code owner', next: 'approve it', since: '2026-12-02T09:00:00.000Z', link: 'https://github.com/o/r/pull/7' });
  const [text = ''] = s.bot.messages();
  assert.match(text, /^FR 0004 is waiting for approval\. Unchanged since 2026-12-02 09:00 UTC\.\nhttps:\/\/github\.com\/o\/r\/pull\/7$/);
  assert.ok(!text.includes('contracts'));
});

test('FR 0034 R4.5: a repeat of a halt in German: the halt, where the details are, and since when', async (t) => {
  const s = await setup(t);
  await s.channel().notify({ event: 'halted', line: 'red on main', next: 'x', since: '2026-12-02T09:00:00.000Z' });
  assert.deepEqual(s.bot.messages(), ['Die Warteschlange ist angehalten. Details auf test-mac: egon status Gleich seit 2026-12-02 09:00 UTC.']);
});

test('FR 0053 R3.4: a repeat that needs an approval says approval', async (t) => {
  const s = await setup(t, MESSAGES.en);
  await s.channel().notify({ event: 'waiting_approval', needs: 'approval', fr: '0004', line: 'contracts/api.md has a code owner', next: 'approve it', since: '2026-12-02T09:00:00.000Z', link: 'https://github.com/o/r/pull/7' });
  assert.deepEqual(s.bot.messages(), ['FR 0004 is waiting for approval. Unchanged since 2026-12-02 09:00 UTC.\nhttps://github.com/o/r/pull/7']);
});

test('FR 0053 R3.6: a wait for a merge says merge, with the link below, and no approval, in both languages', async (t) => {
  for (const [m, text] of [[MESSAGES.en, 'FR 0004 is waiting for a merge.'], [MESSAGES.de, 'FR 0004 wartet auf einen Merge.']] as const) {
    const s = await setup(t, m);
    await s.channel().notify({ event: 'waiting_approval', needs: 'merge', fr: '0004', line: 'merge: manual', next: 'x', link: 'https://github.com/o/r/pull/7' });
    assert.deepEqual(s.bot.messages(), [`${text}\nhttps://github.com/o/r/pull/7`]);
  }
});
