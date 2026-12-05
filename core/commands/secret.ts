// egon secret claude-token | telegram-token
//
// The person's way to put a token into the Keychain (Boris, 2026-12-05). It asks once and hidden,
// says what it got (how many characters, never the value), checks the token before it stores it
// (its form; a bot token also with Telegram's getMe), stores it through `security -i` on stdin,
// never as an argument, and reads it back. It ends with what is left: the lines for
// .claude/egon.local.md, or /start in Telegram. A person runs it in their own terminal; the
// setup skill only names it, and no model sees the token. `security add-generic-password -w`,
// which it replaces, asks twice, shows nothing and says nothing when it worked.
import { readFileSync } from 'node:fs';
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT, Refused, UsageError } from '../errors.ts';
import { originRepoName } from '../github/client.ts';
import { CLAUDE_TOKEN_SERVICE, loadLocal, LOCAL_PATH, TELEGRAM_TOKEN_SERVICE } from '../local.ts';
import { locateRepo } from '../repo.ts';
import { BotApi, telegramAccount } from '../telegram.ts';
import { yourTurn, type TurnStep } from '../text.ts';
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
    usage: 'secret claude-token | secret telegram-token',
    summary: 'store the Claude token or this repository\'s Telegram bot token in the Keychain: asked once and hidden, checked, never shown',
    writes: true,
    async run(ctx, args) {
      const { positionals } = parse('secret', args, {}, { min: 1, max: 1 });
      const name = positionals[0] as Name;
      if (!NAMES.includes(name)) throw new UsageError("egon secret takes claude-token or telegram-token; the app's key: egon app-key import <file>");
      const repo = await locateRepo(ctx);
      const local = loadLocal(repo).settings;
      // A machine that keeps the token as a file (ADR-010 §2.3) reads it there: one in the Keychain would be a second copy nobody reads.
      const source = name === 'claude-token' ? local.claudeToken?.source : local.telegram?.token;
      if (source?.kind === 'file') {
        const key = name === 'claude-token' ? 'claude_token' : 'channels.telegram.token';
        throw new UsageError(`${LOCAL_PATH}: ${key} names the file ${source.path}; put the token there (chmod 600, in a folder with chmod 700), and egon doctor checks it`);
      }

      const value = (await deps.readValue(PROMPTS[name])).trim();
      if (value === '') throw new UsageError('nothing was pasted; nothing stored');
      ctx.out.print(`Got ${value.length} characters (not shown).`);
      const keychain = deps.keychainOf(ctx.config.env);
      const steps: TurnStep[] = [];
      let where: string;

      if (name === 'claude-token') {
        if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(value)) throw new UsageError('that is no token from claude setup-token (one word, it begins with sk-ant-); nothing stored');
        const account = ctx.config.env['USER'] ?? '';
        if (account === '') throw new UsageError('USER is not set; the Keychain account of the Claude token is your user name; nothing stored');
        await store(keychain, CLAUDE_TOKEN_SERVICE, account, value);
        ctx.out.print(`Stored the Claude token in the Keychain (${CLAUDE_TOKEN_SERVICE}, account ${account}).`);
        const today = ctx.now().toISOString().slice(0, 10);
        const lines = [...(local.claudeToken?.source.kind === 'keychain' ? [] : ['claude_token: keychain']), ...(local.claudeToken?.created === today ? [] : [`claude_token_created: "${today}"`])];
        where = `In ${LOCAL_PATH}; /egon:setup does it after a yes:`;
        if (lines.length === 2) steps.push({ say: 'Note that the token is in the Keychain and when it was made, so egon warns before it expires:', copy: lines });
        else if (lines.length === 1) steps.push({ say: lines[0]?.startsWith('claude_token_created') ? 'Note when the token was made, so egon warns before it expires:' : 'Note that the token is in the Keychain:', copy: lines });
      } else {
        if (!/^[0-9]{5,}:[A-Za-z0-9_-]{30,}$/.test(value)) throw new UsageError('that is no bot token from @BotFather (digits, a colon, then letters); nothing stored');
        let bot: string;
        try {
          bot = (await new BotApi(ctx.http, value).getMe()).username ?? '';
        } catch (error) {
          // The HTTP wrapper has blacked the token out of its message.
          throw new Refused(`Telegram did not confirm this token (${(error as Error).message}); nothing stored`);
        }
        const account = telegramAccount(await originRepoName(ctx, repo));
        await store(keychain, TELEGRAM_TOKEN_SERVICE, account, value);
        ctx.out.print(`Stored the token of the bot @${bot} for ${account} in the Keychain (${TELEGRAM_TOKEN_SERVICE}).`);
        where = 'In Telegram, then in this terminal:';
        if (local.telegram?.userId === undefined) {
          steps.push({ say: `Open https://t.me/${bot} and send /start to the bot.` }, { say: 'Then see who sent it, to confirm your user ID:', copy: ['egon telegram link'] });
        }
      }
      ctx.out.print(steps.length > 0 ? yourTurn({ where, steps }).join('\n') : 'egon doctor checks it.');
      return EXIT.ok;
    },
  };
}

/** Stores the value and reads it back: what is in the Keychain is what was given. */
async function store(keychain: Keychain, service: string, account: string, value: string): Promise<void> {
  await keychain.write(service, account, value);
  if ((await keychain.read(service, account)) !== value) throw new Refused(`the Keychain item ${service} for ${account} does not read back as stored; nothing to rely on`);
}

export const secret = secretCommand();
