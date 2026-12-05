// egon secret claude-token|telegram-token (Boris, 2026-12-05): the person's own way to put a token
// into the Keychain. Asked once and hidden, checked before it is stored, never an argument and
// never shown. It replaces `security add-generic-password … -w`, which asks twice, shows nothing
// and says nothing when it worked.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { keyInput, secretCommand } from '../core/commands/secret.ts';
import { EXIT } from '../core/errors.ts';
import { yourTurn } from '../core/text.ts';
import type { Fetch } from '../core/wrap/http.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';
import { secretFile, secretsDir } from './helpers/secret.ts';

const CLAUDE = 'sk-ant-oat01-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCd';
const BOT = '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll';

/** A Keychain that keeps what `security -i` is given and gives it back to find-generic-password. */
function memoryKeychain() {
  const items = new Map<string, string>();
  const { runner, calls } = fakeRunner(async (call) => {
    if (call.args[0] === '-i') {
      const m = /^add-generic-password -U -a (\S+) -s (\S+) -w (\S+)\n$/.exec(call.options.input ?? '');
      if (!m) return result('', 1, 'bad input');
      items.set(`${m[2]} ${m[1]}`, m[3] ?? '');
      return result('');
    }
    const value = items.get(`${call.args[call.args.indexOf('-s') + 1]} ${call.args[call.args.indexOf('-a') + 1]}`);
    return value === undefined ? result('', 44) : result(`${value}\n`);
  });
  return { keychain: new Keychain({}, runner), items, calls };
}

async function world(t: TestContext, local = '---\noperation: attended\n---\n') {
  const repo = await makeRepo(t);
  await repo.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: repo.work });
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), local);
  const asked: string[] = [];
  const fetch: Fetch = async (url) => {
    asked.push(`http ${url.includes(BOT) ? url.replace(BOT, '<token>') : url}`);
    const ok = url.includes(BOT);
    return { status: ok ? 200 : 401, text: async () => JSON.stringify(ok ? { ok: true, result: { id: 1, is_bot: true, username: 'sandbox_bot' } } : { ok: false, error_code: 401, description: 'Unauthorized' }) };
  };
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'bo' }, http: fetch, now: new Date('2026-12-05T10:00:00Z') });
  const kc = memoryKeychain();
  const run = (args: string[], value: string) =>
    secretCommand({
      keychainOf: () => kc.keychain,
      readValue: async (prompt) => {
        asked.push(`prompt ${prompt}`);
        return value;
      },
    }).run(ctx, args);
  return { ctx, kc, run, asked, out: () => ctx.captured.stdout.join('\n') };
}

test('secret claude-token: asked once and hidden, stored through stdin, read back; then what goes into the settings', async (t) => {
  const w = await world(t);
  assert.equal(await w.run(['claude-token'], `${CLAUDE}\n`), EXIT.ok);
  assert.deepEqual(w.asked, ['prompt Paste the token from claude setup-token and press Enter (nothing shows while you paste): ']);
  assert.equal(w.kc.items.get('egon-claude-token bo'), CLAUDE);
  assert.ok(w.kc.calls.every((c) => !c.args.join(' ').includes(CLAUDE)), 'never an argument');
  assert.deepEqual(w.kc.calls.map((c) => c.args[0]), ['-i', 'find-generic-password'], 'stored, then read back');
  const turn = yourTurn({
    where: 'In .claude/egon.local.md; /egon:setup does it after a yes:',
    steps: [{ say: 'Note that the token is in the Keychain and when it was made, so egon warns before it expires:', copy: ['claude_token: keychain', 'claude_token_created: "2026-12-05"'] }],
  });
  assert.equal(w.out(), [`Got ${CLAUDE.length} characters (not shown).`, 'Stored the Claude token in the Keychain (egon-claude-token, account bo).', ...turn].join('\n'));
  assert.ok(!w.out().includes(CLAUDE));
});

test('secret claude-token: settings that say it already leave only the new date, or nothing', async (t) => {
  const older = await world(t, '---\noperation: attended\nclaude_token: keychain\nclaude_token_created: "2025-12-01"\n---\n');
  await older.run(['claude-token'], CLAUDE);
  assert.ok(older.out().endsWith(yourTurn({ where: 'In .claude/egon.local.md; /egon:setup does it after a yes:', steps: [{ say: 'Note when the token was made, so egon warns before it expires:', copy: ['claude_token_created: "2026-12-05"'] }] }).join('\n')), older.out());

  const today = await world(t, '---\noperation: attended\nclaude_token: keychain\nclaude_token_created: "2026-12-05"\n---\n');
  await today.run(['claude-token'], CLAUDE);
  assert.doesNotMatch(today.out(), /Your turn/);
  assert.match(today.out(), /egon doctor checks it\.$/);
});

test('secret: what is no token is refused before anything is stored', async (t) => {
  const w = await world(t);
  await assert.rejects(w.run(['claude-token'], ''), /nothing was pasted; nothing stored/);
  await assert.rejects(w.run(['claude-token'], 'claude setup-token printed this: sk-ant-oat01-x'), /that is no token from claude setup-token \(one word, it begins with sk-ant-\); nothing stored/);
  await assert.rejects(w.run(['telegram-token'], 'sandbox_bot'), /that is no bot token from @BotFather \(digits, a colon, then letters\); nothing stored/);
  assert.deepEqual(w.kc.calls, []);
  await assert.rejects(w.run(['app-key'], CLAUDE), /egon secret takes claude-token or telegram-token; the app's key: egon app-key import <file>/);
});

test('secret telegram-token: checked with Telegram first, stored for this repository, then /start', async (t) => {
  const w = await world(t);
  assert.equal(await w.run(['telegram-token'], BOT), EXIT.ok);
  assert.deepEqual(w.asked, ['prompt Paste the bot token from @BotFather and press Enter (nothing shows while you paste): ', 'http https://api.telegram.org/bot<token>/getMe']);
  assert.equal(w.kc.items.get('egon-telegram-token o/r'), BOT);
  const turn = yourTurn({
    where: 'In Telegram, then in this terminal:',
    steps: [{ say: 'Open https://t.me/sandbox_bot and send /start to the bot.' }, { say: 'Then see who sent it, to confirm your user ID:', copy: ['egon telegram link'] }],
  });
  assert.equal(w.out(), [`Got ${BOT.length} characters (not shown).`, 'Stored the token of the bot @sandbox_bot for o/r in the Keychain (egon-telegram-token).', ...turn].join('\n'));
  assert.ok(!w.out().includes(BOT));

  // A token Telegram does not know is not stored; the token shows nowhere.
  const other = BOT.replace('123456789', '987654321');
  await assert.rejects(w.run(['telegram-token'], other), (error: Error) => {
    assert.match(error.message, /Telegram did not confirm this token .*HTTP 401.*; nothing stored/);
    assert.ok(!error.message.includes(other));
    return true;
  });
  assert.equal(w.kc.items.size, 1);
});

test('secret telegram-token: with user_id known, nothing is left to do', async (t) => {
  const w = await world(t, '---\noperation: attended\nchannels:\n  telegram:\n    user_id: "4242"\n---\n');
  await w.run(['telegram-token'], BOT);
  assert.doesNotMatch(w.out(), /Your turn/);
  assert.match(w.out(), /egon doctor checks it\.$/);
});

test('secret: settings that keep the token in a file are refused; the file is the place', async (t) => {
  const path = secretFile(secretsDir(t), 'claude-token', `${CLAUDE}\n`);
  const w = await world(t, `---\noperation: attended\nclaude_token: file:${path}\nclaude_token_created: "2026-12-05"\n---\n`);
  await assert.rejects(w.run(['claude-token'], CLAUDE), new RegExp(`claude_token names the file ${path}; put the token there \\(chmod 600, in a folder with chmod 700\\)`));
  assert.deepEqual(w.asked, [], 'nothing asked');
});

test('keyInput: typing and pasting, Backspace, the paste markers, Enter; Ctrl-C stops', () => {
  assert.deepEqual(keyInput('', 'abc'), { value: 'abc' });
  assert.deepEqual(keyInput('abc', 'de\r'), { value: 'abcde', end: 'enter' });
  assert.deepEqual(keyInput('', '\x1b[200~sk-ant-x\x1b[201~\r'), { value: 'sk-ant-x', end: 'enter' });
  assert.deepEqual(keyInput('abc', '\x7f\x7fz\n'), { value: 'az', end: 'enter' });
  assert.deepEqual(keyInput('abc', '\x15x'), { value: 'x' }, 'Ctrl-U clears');
  assert.deepEqual(keyInput('abc', '\x03'), { value: 'abc', end: 'abort' });
  assert.deepEqual(keyInput('', '\x04'), { value: '', end: 'abort' });
  assert.deepEqual(keyInput('', 'a\tb\x1bc'), { value: 'abc' }, 'other control characters are dropped');
});

test('Keychain.write: a token as it is, never a space, a quote or a leading dash', async () => {
  const { runner, calls } = fakeRunner(async () => result(''));
  const keychain = new Keychain({}, runner);
  await keychain.write('egon-telegram-token', 'o/r', BOT);
  await keychain.write('egon-claude-token', 'bo', CLAUDE);
  assert.deepEqual(calls.map((c) => c.options.input), [`add-generic-password -U -a o/r -s egon-telegram-token -w ${BOT}\n`, `add-generic-password -U -a bo -s egon-claude-token -w ${CLAUDE}\n`]);
  for (const bad of ['a b', 'a"b', "a'b", '-w', 'a\nb', '']) await assert.rejects(keychain.write('egon-claude-token', 'bo', bad), /keychain: only/);
  await assert.rejects(keychain.write('egon-claude-token', 'b o', CLAUDE), /keychain: only/);
});
