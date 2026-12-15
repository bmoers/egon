// egon secret claude-token|telegram-token (Boris, 2026-12-05): the person's own way to put a token
// into the Keychain. Asked once and hidden, checked before it is stored, never an argument and
// never shown. It replaces `security add-generic-password … -w`, which asks twice, shows nothing
// and says nothing when it worked.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keyInput, secretCommand } from '../core/commands/secret.ts';
import { EXIT, Failure, UsageError } from '../core/errors.ts';
import { yourTurn } from '../core/text.ts';
import type { Fetch } from '../core/wrap/http.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';
import { secretFile, secretsDir } from './helpers/secret.ts';

const CLAUDE = 'sk-ant-oat01-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCd';
const BOT = '123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjjKKKlll';

/** A Keychain that keeps what `security -i` is given and gives it back to find-generic-password; open unless locked. */
function memoryKeychain(locked = false) {
  const items = new Map<string, string>();
  const { runner, calls } = fakeRunner(async (call) => {
    if (call.args[0] === 'show-keychain-info') return locked ? result('', 36, 'security: SecKeychainCopySettings <NULL>: User interaction is not allowed.') : result('Keychain "<NULL>" no-timeout\n');
    if (call.args[0] === '-i') {
      const m = /^add-generic-password -U -a (\S+) -s (\S+) -w (\S+)\n$/.exec(call.options.input?.toString() ?? '');
      if (!m) return result('', 1, 'bad input');
      items.set(`${m[2]} ${m[1]}`, m[3] ?? '');
      return result('');
    }
    const value = items.get(`${call.args[call.args.indexOf('-s') + 1]} ${call.args[call.args.indexOf('-a') + 1]}`);
    return value === undefined ? result('', 44) : result(`${value}\n`);
  });
  return { keychain: new Keychain({}, runner), items, calls };
}

async function world(t: TestContext, local: string | null = '---\noperation: attended\n---\n', locked = false) {
  const repo = await makeRepo(t);
  await repo.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: repo.work });
  const settings = join(repo.work, '.claude', 'egon.local.md');
  if (local !== null) {
    mkdirSync(join(repo.work, '.claude'), { recursive: true });
    writeFileSync(settings, local);
  }
  const asked: string[] = [];
  const tg = { groups: false };
  const fetch: Fetch = async (url) => {
    asked.push(`http ${url.includes(BOT) ? url.replace(BOT, '<token>') : url}`);
    const ok = url.includes(BOT);
    return { status: ok ? 200 : 401, text: async () => JSON.stringify(ok ? { ok: true, result: { id: 1, is_bot: true, username: 'sandbox_bot', can_join_groups: tg.groups } } : { ok: false, error_code: 401, description: 'Unauthorized' }) };
  };
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'bo' }, http: fetch, now: new Date('2026-12-05T10:00:00Z') });
  const kc = memoryKeychain(locked);
  const run = (args: string[], value: string) =>
    secretCommand({
      keychainOf: () => kc.keychain,
      readValue: async (prompt) => {
        asked.push(`prompt ${prompt}`);
        return value;
      },
    }).run(ctx, args);
  return { ctx, kc, run, asked, tg, out: () => ctx.captured.stdout.join('\n'), settings: () => readFileSync(settings, 'utf8') };
}

const DONE = 'Nothing left to do here. egon doctor checks it; in /egon:setup, say done.';

test('secret claude-token: asked once and hidden, stored through stdin, read back, and noted in the settings', async (t) => {
  const w = await world(t);
  assert.equal(await w.run(['claude-token'], `${CLAUDE}\n`), EXIT.ok);
  assert.deepEqual(w.asked, ['prompt Paste the token from claude setup-token and press Enter (nothing shows while you paste): ']);
  assert.equal(w.kc.items.get('egon-claude-token bo'), CLAUDE);
  assert.ok(w.kc.calls.every((c) => !c.args.join(' ').includes(CLAUDE)), 'never an argument');
  assert.deepEqual(w.kc.calls.map((c) => c.args[0]), ['show-keychain-info', '-i', 'find-generic-password'], 'looked whether it is open, stored, read back');
  assert.equal(
    w.out(),
    [
      `Got ${CLAUDE.length} characters (not shown).`,
      'Stored the Claude token in the Keychain (egon-claude-token, account bo).',
      'Noted in .claude/egon.local.md: claude_token: keychain, claude_token_created: 2026-12-05, so egon warns before the token expires.',
      DONE,
    ].join('\n'),
  );
  assert.equal(w.settings(), '---\noperation: attended\nclaude_token: keychain\nclaude_token_created: 2026-12-05\n---\n');
  assert.ok(!w.out().includes(CLAUDE) && !w.settings().includes(CLAUDE));

  // No settings yet: the file is made with the two lines.
  const none = await world(t, null);
  await none.run(['claude-token'], CLAUDE);
  assert.equal(none.settings(), '---\nclaude_token: keychain\nclaude_token_created: 2026-12-05\n---\n');
});

test('secret claude-token: a renewed token changes only the date in its line; comments and the rest stay', async (t) => {
  const text = (date: string) =>
    `---\n# Values of this machine.\noperation: attended            # attended here\nclaude_token: keychain         # the long-lived token\nclaude_token_created: ${date}\nchannels:\n  local: {}                    # the page\n---\nNotes of the person.\n`;
  const older = await world(t, text('"2025-12-01"'));
  await older.run(['claude-token'], CLAUDE);
  assert.equal(older.settings(), text('2026-12-05'));
  assert.match(older.out(), /Noted in \.claude\/egon\.local\.md: claude_token: keychain, claude_token_created: 2026-12-05/);

  const today = await world(t, text('"2026-12-05"'));
  await today.run(['claude-token'], CLAUDE);
  assert.equal(today.settings(), text('"2026-12-05"'), 'not touched');
  assert.match(today.out(), /\.claude\/egon\.local\.md already says so: claude_token: keychain, claude_token_created: 2026-12-05\.\nNothing left to do here/);
});

test('secret claude-token: settings it cannot change safely stay as they are, and the lines go to the person', async (t) => {
  // A quoted key is YAML, but no line of the form claude_token: …; a second key would not parse.
  const text = '---\n"claude_token": keychain\nclaude_token_created: 2025-12-01\n---\n';
  const w = await world(t, text);
  assert.equal(await w.run(['claude-token'], CLAUDE), EXIT.ok);
  assert.equal(w.settings(), text);
  assert.ok(
    w.out().endsWith(
      yourTurn({
        where: 'In .claude/egon.local.md; egon could not change it safely, so do it by hand:',
        steps: [{ say: 'Record that the token is in the Keychain and when it was made, so egon warns before it expires:', copy: ['claude_token: keychain', 'claude_token_created: "2026-12-05"'] }],
      }).join('\n'),
    ),
    w.out(),
  );
});

test('secret: what is no token is refused before anything is stored', async (t) => {
  const w = await world(t);
  await assert.rejects(w.run(['claude-token'], ''), /nothing was pasted; nothing stored/);
  // Where the right one comes from is the person's turn, then the same command again (2026-12-06).
  await assert.rejects(
    w.run(['claude-token'], 'claude setup-token printed this: sk-ant-oat01-x'),
    (e: unknown) =>
      e instanceof UsageError &&
      e.message === 'that is not a token from claude setup-token (one word that begins with sk-ant-); nothing stored' &&
      e.turn?.steps[0]?.copy?.[0] === 'claude setup-token' &&
      e.turn.again === true,
  );
  await assert.rejects(
    w.run(['telegram-token'], 'sandbox_bot'),
    (e: unknown) => e instanceof UsageError && /^that is not a bot token from @BotFather \(digits, a colon, then letters\); nothing stored$/.test(e.message) && /@BotFather/.test(e.turn?.steps[0]?.say ?? '') && e.turn?.again === true,
  );
  assert.deepEqual(w.kc.calls.map((c) => c.args[0]), ['show-keychain-info', 'show-keychain-info', 'show-keychain-info'], 'nothing stored');
  await assert.rejects(
    w.run(['app-key'], CLAUDE),
    (e: unknown) => e instanceof UsageError && e.message === 'egon secret takes claude-token, telegram-token or uat <NAME>' && e.turn?.steps[0]?.copy?.[0] === 'egon app-key import <file>',
  );
});

/** The block after a new bot token: both ways, alone or in a group (ADR-008 §2.2). */
const BOTH_WAYS = (together: string) =>
  yourTurn({
    where: 'In Telegram, then in this terminal:',
    steps: [
      { say: 'Alone: open https://t.me/sandbox_bot and send /start to the bot.' },
      { say: together },
      { say: 'Then see who sent it, to confirm the IDs:', copy: ['egon telegram link'] },
    ],
  });
const TOGETHER = 'add @sandbox_bot to a private group of yours as a member, not an administrator, and each person who may answer sends /start@sandbox_bot there once.';

test('secret telegram-token: checked with Telegram first, stored for this repository, then /start, alone or in a group', async (t) => {
  const w = await world(t);
  assert.equal(await w.run(['telegram-token'], BOT), EXIT.ok);
  assert.deepEqual(w.asked, ['prompt Paste the bot token from @BotFather and press Enter (nothing shows while you paste): ', 'http https://api.telegram.org/bot<token>/getMe']);
  assert.equal(w.kc.items.get('egon-telegram-token o/r'), BOT);
  // The bot is kept out of groups: the group way allows it first (live, 2026-12-09).
  const turn = BOTH_WAYS(`Several people: in @BotFather, allow groups first (send /setjoingroups, choose @sandbox_bot, then Enable); then ${TOGETHER}`);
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

test('secret: claude_token and telegram_token, as the settings spell them, are the same', async (t) => {
  const w = await world(t, '---\noperation: attended\nchannels:\n  telegram:\n    user_id: "4242"\n---\n');
  assert.equal(await w.run(['telegram_token'], BOT), EXIT.ok);
  assert.equal(w.kc.items.get('egon-telegram-token o/r'), BOT);
  assert.equal(await w.run(['claude_token'], CLAUDE), EXIT.ok);
  assert.equal(w.kc.items.get('egon-claude-token bo'), CLAUDE);
});

test('secret telegram-token: a bot that may join groups is kept out of them last, once it is where it belongs', async (t) => {
  // Not set up yet: both ways, and no Disable, which would keep the bot out of the person's own
  // group (live, 2026-12-09).
  const w = await world(t);
  w.tg.groups = true;
  await w.run(['telegram-token'], BOT);
  assert.ok(w.out().endsWith(BOTH_WAYS(`Several people: ${TOGETHER}`).join('\n')), w.out());
  assert.doesNotMatch(w.out(), /Disable/);

  // With user_id known, only that is left, in Telegram.
  const groups = { say: 'In @BotFather, keep the bot out of groups: send /setjoingroups, choose @sandbox_bot, then Disable.' };
  const linked = await world(t, '---\noperation: attended\nchannels:\n  telegram:\n    user_id: "4242"\n---\n');
  linked.tg.groups = true;
  await linked.run(['telegram-token'], BOT);
  assert.ok(linked.out().endsWith(yourTurn({ where: 'In Telegram:', steps: [groups] }).join('\n')), linked.out());

  // With a group, nothing: doctor names the Disable, and the bot stays in the group.
  const group = await world(t, '---\noperation: attended\nchannels:\n  telegram:\n    chat_id: "-5"\n    people:\n      bo: "4242"\n---\n');
  group.tg.groups = true;
  await group.run(['telegram-token'], BOT);
  assert.doesNotMatch(group.out(), /Your turn/);
  assert.ok(group.out().endsWith(DONE), group.out());
});

test('secret telegram-token: with user_id known, nothing is left to do', async (t) => {
  const w = await world(t, '---\noperation: attended\nchannels:\n  telegram:\n    user_id: "4242"\n---\n');
  await w.run(['telegram-token'], BOT);
  assert.doesNotMatch(w.out(), /Your turn/);
  assert.ok(w.out().endsWith(DONE), w.out());
});

test('secret: a locked keychain that cannot ask (over SSH) is named before the token is asked for', async (t) => {
  const w = await world(t, undefined, true);
  assert.equal(await w.run(['claude-token'], CLAUDE), EXIT.refused);
  assert.equal(
    w.out(),
    [
      'The login keychain is locked, and this terminal cannot ask to unlock it (as over SSH); nothing asked, nothing stored.',
      ...yourTurn({
        where: 'In this terminal:',
        steps: [
          { say: 'Unlock the login keychain. It asks for your login password; nothing shows while you type.', copy: ['security unlock-keychain'] },
          { say: 'Then store the token:', copy: ['egon secret claude-token'] },
        ],
      }),
    ].join('\n'),
  );
  assert.equal(await w.run(['telegram-token'], BOT), EXIT.refused);
  assert.match(w.out(), /egon secret telegram-token\n/);
  assert.deepEqual(w.asked, [], 'nothing asked, Telegram not called');
  assert.deepEqual(w.kc.calls.map((c) => c.args[0]), ['show-keychain-info', 'show-keychain-info']);
});

test('secret: settings that keep the token in a file are refused; the file is the place', async (t) => {
  const path = secretFile(secretsDir(t), 'claude-token', `${CLAUDE}\n`);
  const w = await world(t, `---\noperation: attended\nclaude_token: file:${path}\nclaude_token_created: "2026-12-05"\n---\n`);
  await assert.rejects(w.run(['claude-token'], CLAUDE), (e: unknown) => {
    assert.ok(e instanceof UsageError);
    assert.equal(e.message, `.claude/egon.local.md: claude_token names the file ${path}, so the token goes there, not into the Keychain`);
    // The chmods stand apart, exactly as they are to be run.
    assert.deepEqual(e.turn?.steps.map((s) => s.copy), [[`chmod 600 ${path}`, `chmod 700 ${dirname(path)}`], ['egon doctor']]);
    return true;
  });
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

test('Keychain.state: open; locked where nothing may ask (exit 36, as over SSH); none without security or a keychain', async () => {
  const answer = (r: ReturnType<typeof result>) => new Keychain({}, fakeRunner(async () => r).runner).state();
  assert.equal(await answer(result('Keychain "<NULL>" no-timeout\n')), 'open');
  assert.equal(await answer(result('', 36, 'security: SecKeychainCopySettings <NULL>: User interaction is not allowed.')), 'locked');
  assert.equal(await answer(result('', 50, 'security: SecKeychainCopySettings: A default keychain could not be found.')), 'none');
  const { runner, calls } = fakeRunner(async () => {
    throw new Failure('cannot run security: spawn security ENOENT');
  });
  assert.equal(await new Keychain({}, runner).state(), 'none');
  assert.deepEqual(calls[0]?.args, ['show-keychain-info'], 'read only');
  const odd = new Keychain({}, fakeRunner(async () => {
    throw new Failure('cannot run security: timed out');
  }).runner);
  await assert.rejects(odd.state(), /timed out/);
});

test('Keychain.write: a locked keychain says how to unlock it', async () => {
  const keychain = new Keychain({}, fakeRunner(async () => result('security: SecKeychainItemCreateFromContent (<default>): User interaction is not allowed.\nadd-generic-password: returned -25308\n')).runner);
  await assert.rejects(
    keychain.write('egon-claude-token', 'bo', CLAUDE),
    (e: unknown) =>
      e instanceof Failure &&
      /^keychain item egon-claude-token cannot be stored: the login keychain is locked/.test(e.message) &&
      e.turn?.steps[0]?.copy?.[0] === 'security unlock-keychain',
  );
});

test('Keychain.describe: the account and the day an item was stored, never its value; undefined without one', async () => {
  const out = 'keychain: "/Users/mini/Library/Keychains/login.keychain-db"\nclass: "genp"\nattributes:\n    "acct"<blob>="mini"\n    "cdat"<timedate>=0x32303236313230353138333432335A00  "20261205183423Z\\000"\n    "svce"<blob>="egon-claude-token"\n';
  const { runner, calls } = fakeRunner(async () => result(out));
  assert.deepEqual(await new Keychain({}, runner).describe('egon-claude-token', 'mini'), { account: 'mini', stored: '2026-12-05' });
  assert.deepEqual(calls[0]?.args, ['find-generic-password', '-s', 'egon-claude-token', '-a', 'mini'], 'no -w: the value is never read');
  assert.equal(await new Keychain({}, fakeRunner(async () => result('', 44)).runner).describe('egon-github-app-key'), undefined);
  assert.equal(await new Keychain({}, fakeRunner(async () => result('something else\n')).runner).describe('egon-github-app-key'), undefined);
  await assert.rejects(new Keychain({}, fakeRunner(async () => result('', 51, 'odd')).runner).describe('x'), /cannot be looked up \(exit 51\): odd/);
});

// FR 0015 R2: a secret of the remote uat, in the Keychain as base64 under the repository's name.
test('secret uat: stored as base64 under the repository and the name, never shown; any character', async (t) => {
  const w = await world(t);
  const value = 'p@ss wörd!#$%&';
  assert.equal(await w.run(['uat', 'TEST_PASSWORD'], `${value}\n`), EXIT.ok);
  assert.deepEqual(w.asked, ['prompt Type or paste the value of TEST_PASSWORD and press Enter (nothing shows): ']);
  assert.equal(w.kc.items.get('egon-uat-secret o/r/TEST_PASSWORD'), Buffer.from(value).toString('base64'));
  assert.ok(w.kc.calls.every((c) => !c.args.join(' ').includes('wörd')), 'never an argument');
  assert.doesNotMatch(w.out(), /wörd/);
  assert.match(w.out(), /Stored the uat secret TEST_PASSWORD in the Keychain \(egon-uat-secret, account o\/r\/TEST_PASSWORD\)/);
});

// FR 0015 R2.3
test('secret uat: a value of fewer than eight characters is refused, and nothing is stored', async (t) => {
  const w = await world(t);
  await assert.rejects(w.run(['uat', 'TEST_PASSWORD'], 'short\n'), (e: unknown) => e instanceof UsageError && /fewer than 8 characters/.test(e.message));
  // A file of an autonomous project is read without blanks at its end: the same value both ways.
  await assert.rejects(w.run(['uat', 'TEST_PASSWORD'], 'long password \n'), (e: unknown) => e instanceof UsageError && /starts or ends with a blank/.test(e.message));
  assert.equal(w.kc.items.size, 0);
});

// FR 0015 R2.4, for egon secret
test('secret uat: a name that is no name is refused before anything is asked', async (t) => {
  const w = await world(t);
  await assert.rejects(w.run(['uat', '../claude-token'], 'long enough\n'), (e: unknown) => e instanceof UsageError && /not a name of a uat secret/.test(e.message));
  await assert.rejects(w.run(['uat'], 'long enough\n'), (e: unknown) => e instanceof UsageError && /takes the name of the secret/.test(e.message));
  assert.deepEqual(w.asked, []);
});

test('secret uat: autonomous, the secrets are files of the core user, not Keychain items', async (t) => {
  const w = await world(t, '---\noperation: autonomous\n---\n');
  await assert.rejects(w.run(['uat', 'TEST_PASSWORD'], 'long enough\n'), (e: unknown) => e instanceof UsageError && /egon host secret uat TEST_PASSWORD/.test(JSON.stringify(e)));
});
