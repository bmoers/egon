// egon secret claude-token | telegram-token | uat <NAME>
//
// The person's way to put a token into the Keychain (Boris, 2026-12-05). It asks once and hidden,
// says what it got (how many characters, never the value), checks the token before it stores it
// (its form; a bot token also with Telegram's getMe), stores it through `security -i` on stdin,
// never as an argument, and reads it back. The Claude token it notes in .claude/egon.local.md
// itself; it ends with what is left, such as /start in Telegram, alone or in a group. A person
// runs it in their own terminal; the setup skill only names it, and no model sees the token.
// `security add-generic-password -w`, which it replaces, asks twice, shows nothing and says
// nothing when it worked. `uat <NAME>` stores a secret of the remote `uat` (ADR-004 §2.2) the same
// way, as base64, under the repository's name.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import type { Ctx } from '../context.ts';
import { EXIT, Refused, runIt, step, UsageError, type ExitCode } from '../errors.ts';
import { originRepoName } from '../github/client.ts';
import { CLAUDE_TOKEN_SERVICE, loadLocal, LOCAL_PATH, parseLocal, TELEGRAM_TOKEN_SERVICE, withTopLevel, type LocalSettings } from '../local.ts';
import { locateRepo, type Repo } from '../repo.ts';
import { BotApi, setupSteps, telegramAccount } from '../telegram.ts';
import { shellWord, yourTurn, type TurnStep } from '../text.ts';
import { toKeychain, UAT_SECRET_SERVICE, uatAccount, uatNameProblem, uatValueProblem } from '../uat-secrets.ts';
import { Keychain } from '../wrap/keychain.ts';

const NAMES = ['claude-token', 'telegram-token'] as const;
type Name = (typeof NAMES)[number];

/** What a key in a raw terminal does to the value typed so far. */
export function keyInput(value: string, chunk: string): { value: string; end?: 'enter' | 'abort' } {
  let typed = value;
  // A terminal in bracketed paste mode wraps a paste in markers; they are no part of the token.
  for (const ch of chunk.replace(/\x1b\[20[01]~/g, '')) {
    if (ch === '\r' || ch === '\n') return { value: typed, end: 'enter' };
    if (ch === '\x03') return { value: typed, end: 'abort' };
    if (ch === '\x04') return typed === '' ? { value: typed, end: 'abort' } : { value: typed, end: 'enter' };
    if (ch === '\x7f' || ch === '\b') typed = [...typed].slice(0, -1).join('');
    else if (ch === '\x15') typed = '';
    else if (ch >= ' ') typed += ch;
  }
  return { value: typed };
}

/** The value from the terminal without echo; from stdin when that is no terminal (a pipe). */
async function readHidden(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return readFileSync(0, 'utf8');
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  try {
    return await new Promise<string>((resolve, reject) => {
      let typed = '';
      const onData = (chunk: string) => {
        const r = keyInput(typed, chunk);
        typed = r.value;
        if (!r.end) return;
        stdin.off('data', onData);
        if (r.end === 'enter') resolve(typed);
        else reject(new Refused('stopped; nothing stored'));
      };
      stdin.on('data', onData);
    });
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    process.stdout.write('\n');
  }
}

export interface SecretDeps {
  readonly keychainOf: (env: Readonly<Record<string, string>>) => Keychain;
  /** Asks with `prompt` and returns what the person gave. Tests replace it. */
  readonly readValue: (prompt: string) => Promise<string>;
}

const PROMPTS: Record<Name, string> = {
  'claude-token': 'Paste the token from claude setup-token and press Enter (nothing shows while you paste): ',
  'telegram-token': 'Paste the bot token from @BotFather and press Enter (nothing shows while you paste): ',
};

export function secretCommand(deps: SecretDeps = { keychainOf: (env) => new Keychain(env), readValue: readHidden }): Command {
  return {
    name: 'secret',
    usage: 'secret claude-token | secret telegram-token | secret uat <NAME>',
    summary: 'store the Claude token, this repository\'s Telegram bot token or a secret of uat in the Keychain: asked once and hidden, checked, never shown',
    writes: true,
    async run(ctx, args) {
      const { positionals } = parse('secret', args, {}, { min: 1, max: 2 });
      if (positionals[0] === 'uat') return storeUat(ctx, deps, positionals[1]);
      if (positionals.length > 1) throw new UsageError('egon secret takes one name; only uat takes the name of its secret too');
      // The settings write claude_token with an underscore: take that spelling too (second Mac, 2026-12-05).
      const name = (positionals[0] ?? '').replace(/_/g, '-') as Name;
      if (!NAMES.includes(name)) throw new UsageError('egon secret takes claude-token, telegram-token or uat <NAME>', runIt("The GitHub App's key is stored with:", 'egon app-key import <file>'));
      const repo = await locateRepo(ctx);
      const local = loadLocal(repo).settings;
      // A machine that keeps the token as a file (ADR-010 §2.3) reads it there: one in the Keychain would be a second copy nobody reads.
      const source = name === 'claude-token' ? local.claudeToken?.source : local.telegram?.token;
      if (source?.kind === 'file') {
        const key = name === 'claude-token' ? 'claude_token' : 'channels.telegram.token';
        throw new UsageError(`${LOCAL_PATH}: ${key} names the file ${source.path}, so the token goes there, not into the Keychain`, {
          steps: [
            step('Put the token in that file, then make the file and its folder private:', `chmod 600 ${shellWord(source.path)}`, `chmod 700 ${shellWord(dirname(source.path))}`),
            step('Check it:', 'egon doctor'),
          ],
        });
      }

      const keychain = deps.keychainOf(ctx.config.env);
      // Over SSH the login keychain stays locked and nothing may ask to unlock it: say so before
      // the token is pasted, not after (second Mac, 2026-12-05).
      if ((await keychain.state()) === 'locked') {
        ctx.out.print(
          ['The login keychain is locked, and this terminal cannot ask to unlock it (as over SSH); nothing asked, nothing stored.', ...yourTurn({
            where: 'In this terminal:',
            steps: [
              { say: 'Unlock the login keychain. It asks for your login password; nothing shows while you type.', copy: ['security unlock-keychain'] },
              { say: 'Then store the token:', copy: [`egon secret ${name}`] },
            ],
          })].join('\n'),
        );
        return EXIT.refused;
      }
      const value = (await deps.readValue(PROMPTS[name])).trim();
      if (value === '') throw new UsageError('nothing was pasted; nothing stored');
      ctx.out.print(`Got ${value.length} characters (not shown).`);
      const steps: TurnStep[] = [];
      let where = '';

      if (name === 'claude-token') {
        if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(value)) {
          throw new UsageError('that is not a token from claude setup-token (one word that begins with sk-ant-); nothing stored', {
            steps: [step('Make one, if you have none at hand; it prints the token at the end:', 'claude setup-token')],
            again: true,
          });
        }
        const account = ctx.config.env['USER'] ?? '';
        if (account === '') throw new UsageError('USER is not set; the Keychain account of the Claude token is your user name; nothing stored');
        await store(keychain, CLAUDE_TOKEN_SERVICE, account, value);
        ctx.out.print(`Stored the Claude token in the Keychain (${CLAUDE_TOKEN_SERVICE}, account ${account}).`);
        const today = ctx.now().toISOString().slice(0, 10);
        const noted = `claude_token: keychain, claude_token_created: ${today}`;
        const result = noteClaudeToken(repo, local, today);
        if (result === 'same') ctx.out.print(`${LOCAL_PATH} already says so: ${noted}.`);
        else if (result === 'noted') ctx.out.print(`Noted in ${LOCAL_PATH}: ${noted}, so egon warns before the token expires.`);
        else {
          where = `In ${LOCAL_PATH}; egon could not change it safely, so do it by hand:`;
          steps.push({ say: 'Record that the token is in the Keychain and when it was made, so egon warns before it expires:', copy: ['claude_token: keychain', `claude_token_created: "${today}"`] });
        }
      } else {
        if (!/^[0-9]{5,}:[A-Za-z0-9_-]{30,}$/.test(value)) {
          throw new UsageError('that is not a bot token from @BotFather (digits, a colon, then letters); nothing stored', {
            steps: [step('In Telegram, copy the token from @BotFather: /mybots, the bot, API Token.')],
            again: true,
          });
        }
        let bot: string;
        let groups: boolean | undefined;
        try {
          const me = await new BotApi(ctx.http, value).getMe();
          bot = me.username ?? '';
          groups = me.can_join_groups;
        } catch (error) {
          // The HTTP wrapper has blacked the token out of its message.
          throw new Refused(`Telegram did not confirm this token (${(error as Error).message}); nothing stored`);
        }
        const account = telegramAccount(await originRepoName(ctx, repo));
        await store(keychain, TELEGRAM_TOKEN_SERVICE, account, value);
        ctx.out.print(`Stored the token of the bot @${bot} for ${account} in the Keychain (${TELEGRAM_TOKEN_SERVICE}).`);
        if (local.telegram?.userId === undefined && local.telegram?.chatId === undefined) {
          // Not set up yet: both ways, and nothing about keeping the bot out of groups. That comes
          // last, once it is where it belongs: a bot kept out cannot be added to a group (ADR-008
          // §2.2; live, 2026-12-09).
          const ways = setupSteps(bot, groups);
          steps.push({ say: ways.alone }, { say: ways.together }, { say: 'Then see who sent it, to confirm the IDs:', copy: ['egon telegram link'] });
        } else if (groups === true && local.telegram.chatId === undefined) {
          // A private chat: egon takes nothing from groups, so keep the bot out of them.
          steps.push({ say: `In @BotFather, keep the bot out of groups: send /setjoingroups, choose @${bot}, then Disable.` });
        }
        where = steps.some((step) => step.copy) ? 'In Telegram, then in this terminal:' : 'In Telegram:';
      }
      ctx.out.print(steps.length > 0 ? yourTurn({ where, steps }).join('\n') : 'Nothing left to do here. egon doctor checks it; in /egon:setup, say done.');
      return EXIT.ok;
    },
  };
}

/**
 * Notes in the local settings that the Claude token is in the Keychain and when it was made: the
 * person ran the command, and the file is this machine's, never in git (Boris, 2026-12-05; a
 * block that asked them to copy the two lines there was unclear). Line by line, so comments and
 * the rest stay; written only when the result parses, says so, and changes nothing else.
 */
function noteClaudeToken(repo: Pick<Repo, 'main'>, local: LocalSettings, today: string): 'same' | 'noted' | 'by hand' {
  if (local.claudeToken?.source.kind === 'keychain' && local.claudeToken.created === today) return 'same';
  const path = join(repo.main, LOCAL_PATH);
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '---\n---\n';
  let after: string;
  let settings: LocalSettings;
  try {
    after = withTopLevel(before, { claude_token: 'keychain', claude_token_created: today });
    settings = parseLocal(after);
  } catch {
    return 'by hand';
  }
  if (after === before) return 'same';
  const rest = (s: LocalSettings) => JSON.stringify({ ...s, claudeToken: undefined });
  if (settings.claudeToken?.source.kind !== 'keychain' || settings.claudeToken.created !== today || rest(settings) !== rest(local)) return 'by hand';
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, after);
  return 'noted';
}

/**
 * A secret of the remote `uat` (ADR-004 §2.2): an account of a test system, stored as base64 under
 * the repository's name. Autonomous, it is a file of the core user instead (egon host secret).
 */
async function storeUat(ctx: Ctx, deps: SecretDeps, name: string | undefined): Promise<ExitCode> {
  if (name === undefined) throw new UsageError('egon secret uat takes the name of the secret, as uat_secrets lists it: egon secret uat TEST_PASSWORD');
  const problem = uatNameProblem(name);
  if (problem) throw new UsageError(`${problem}; nothing stored`);
  const repo = await locateRepo(ctx);
  if (loadLocal(repo).settings.operation === 'autonomous') {
    throw new UsageError('this repository runs autonomously: its uat secrets are files of the core user, not Keychain items', {
      steps: [step('Pipe the value in, as the person who set the project up:', `egon host secret uat ${name}`)],
    });
  }
  const keychain = deps.keychainOf(ctx.config.env);
  if ((await keychain.state()) === 'locked') {
    throw new Refused('the login keychain is locked, and this terminal cannot ask to unlock it (as over SSH); nothing asked, nothing stored', {
      where: 'In this terminal:',
      steps: [step('Unlock it; it asks for your login password:', 'security unlock-keychain'), step('Then store the secret:', `egon secret uat ${name}`)],
    });
  }
  const value = (await deps.readValue(`Type or paste the value of ${name} and press Enter (nothing shows): `)).replace(/\r?\n$/, '');
  const bad = uatValueProblem(value);
  if (bad) throw new UsageError(`the value ${bad}; nothing stored`, { again: true, steps: [] });
  ctx.out.print(`Got ${[...value].length} characters (not shown).`);
  const account = uatAccount(await originRepoName(ctx, repo), name);
  await store(keychain, UAT_SECRET_SERVICE, account, toKeychain(value));
  ctx.out.print(`Stored the uat secret ${name} in the Keychain (${UAT_SECRET_SERVICE}, account ${account}). Only the remote uat gets it; use an account of a test system with test data only.`);
  return EXIT.ok;
}

/** Stores the value and reads it back: what is in the Keychain is what was given. */
async function store(keychain: Keychain, service: string, account: string, value: string): Promise<void> {
  await keychain.write(service, account, value);
  if ((await keychain.read(service, account)) !== value) throw new Refused(`the Keychain item ${service} for ${account} does not read back as stored; do not rely on it`);
}

export const secret = secretCommand();
