import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { awaitAnswer, ConsoleChannel, questionId, type AskedQuestion, type Channel, type ChannelAnswer } from '../core/channels.ts';
import { MESSAGES } from '../core/i18n.ts';
import { parseLocal } from '../core/local.ts';
import { locateRepo } from '../core/repo.ts';
import { KEYCHAIN } from '../core/secret.ts';
import { BotApi, openTelegram, TelegramChannel, type TgUpdate } from '../core/telegram.ts';
import { Http, type Fetch } from '../core/wrap/http.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { telegramCommand } from '../core/commands/telegram.ts';
import { EXIT, UsageError } from '../core/errors.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { makeRepo } from './helpers/repo.ts';
import { secretFile, secretsDir } from './helpers/secret.ts';
import { yourTurn } from '../core/text.ts';

const TOKEN = '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll';
const USER = '4242';

/** The Bot API as far as the core uses it: updates on the server until an offset confirms them. */
class FakeBot {
  updates: TgUpdate[] = [];
  readonly sent: { method: string; body: Record<string, unknown> }[] = [];
  readonly offsets: number[] = [];
  fail: 'network' | number | undefined;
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
    if (method === 'getMe') return answer(200, { ok: true, result: { id: 1, is_bot: true, username: 'sandbox_bot' } });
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

async function setup(t: TestContext) {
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
      m: MESSAGES.de,
      sleep: async (ms) => {
        clock.t += ms;
      },
    });
  const events = () => readFileSync(join(r.stateDir, 'events.jsonl'), 'utf8');
  return { bot, ctx, r, clock, channel, events };
}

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
  assert.match(String(first['text']), /Tippe eine Option an oder antworte auf diese Nachricht\. Frist: 2026-12-02T09:00:00Z$/);
  assert.deepEqual(first['reply_markup'], { inline_keyboard: [[{ text: '1. characters', callback_data: 'q:a1b2c3d4:0' }], [{ text: '2. bytes', callback_data: 'q:a1b2c3d4:1' }]] });
  await s.channel().ask({ ...QUESTION, options: [] });
  assert.deepEqual(s.bot.sent[1]?.body['reply_markup'], { force_reply: true });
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
  assert.deepEqual(s.bot.messages(), ['FR 0003 ist Failed. Details auf dem Rechner: egon status.\nhttps://github.com/o/r/pull/7', 'FR 0003 ist gemergt.']);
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
    'Der Lauf ist Failed. Details auf dem Rechner: egon host do status.',
    'Die Warteschlange ist angehalten. Details auf dem Rechner: egon host do status.',
    'Der Lauf ist Failed. Details auf dem Rechner: egon host do status. Gleich seit 2026-12-05 23:50 UTC.',
  ]);
});

test('the tools of the Mac (ADR-010 §2.10): names and versions go out, the line with its log path and account stays on the machine', async (t) => {
  const s = await setup(t);
  const channel = s.channel();
  await channel.notify({
    event: 'tools',
    line: "the nightly update of egon's tools failed: claude (brew upgrade); brew's output is in /var/egon/_tools/state/update.log",
    next: 'egon host list shows the tools and their last night',
    tools: { updated: [{ tool: 'git', from: '2.56.0', to: '2.56.1' }], failed: [{ tool: 'claude', step: 'upgrade' }] },
  });
  // A tools notice without its news says nothing.
  await channel.notify({ event: 'tools', line: 'x', next: 'x' });
  assert.deepEqual(s.bot.messages(), ['egons Werkzeuge auf diesem Mac sind aktualisiert: git 2.56.0 → 2.56.1. Das nächtliche Update von egons Werkzeugen schlug fehl: claude. Details auf dem Rechner: egon host list.']);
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
  const told = s.ctx.captured.stdout.filter((l) => /another process polls the bot @sandbox_bot \(HTTP 409\)/.test(l));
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
  assert.doesNotMatch(out, /Eve/);
  assert.match(out, /user_id: "4242"\n {4}bot: sandbox_bot/);
  assert.ok(!out.includes(TOKEN));
  assert.deepEqual(s.bot.offsets, [0], 'read without confirming');
  assert.deepEqual(reads[0], ['find-generic-password', '-a', 'o/r', '-s', 'egon-telegram-token', '-w']);
});

test('telegram link before anyone sent /start: the block "Your turn" says what to do in Telegram, then here', async (t) => {
  const s = await setup(t);
  await s.ctx.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: s.r.main });
  s.bot.updates = [];
  const keychain = new Keychain({}, fakeRunner(async () => result(`${TOKEN}\n`)).runner);
  assert.equal(await telegramCommand(() => keychain).run(s.ctx, ['link']), EXIT.refused);
  const turn = yourTurn({
    where: 'In Telegram, then in this terminal:',
    steps: [{ say: 'Open https://t.me/sandbox_bot and send /start to the bot.' }, { say: 'Then see who sent it, to confirm your user ID:', copy: ['egon telegram link'] }],
  });
  assert.ok(s.ctx.captured.stdout.join('\n').endsWith(turn.join('\n')), s.ctx.captured.stdout.join('\n'));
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
