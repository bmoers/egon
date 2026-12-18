// `.claude/egon.local.md` in the main checkout (ADR-003 §2.2): values of this machine,
// ignored by git. Read once when `run` starts; its hash is compared before every session, and
// a change is Failed (ADR-004 §2.3). It may only tighten the profile, never loosen it.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runIt, step, UsageError } from './errors.ts';
import { splitFrontmatter } from './frontmatter.ts';
import { Fields, PERMISSION_MODES, type PermissionMode, type Profile } from './profile.ts';
import type { Repo } from './repo.ts';
import { KEYCHAIN, parseSecretSource, readSecret, SECRET_FORMS, type SecretSource } from './secret.ts';
import type { Keychain } from './wrap/keychain.ts';
import { parseYaml, type YamlValue } from './yaml.ts';

export const LOCAL_PATH = '.claude/egon.local.md';
/** Keychain service of the long-lived Claude token from `claude setup-token`. */
export const CLAUDE_TOKEN_SERVICE = 'egon-claude-token';
/** Keychain service of the GitHub App's private key; the account is the App ID. */
export const APP_KEY_SERVICE = 'egon-github-app-key';
/** setup-token makes tokens valid for one year (docs, Authentication). */
const TOKEN_DAYS = 365;
const WARN_DAYS = 14;

/** The name of an instance (ADR-013 §2.1): as a GitHub login may be, since that is its default. */
export const INSTANCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}$/;

export interface LocalSettings {
  readonly operation: 'attended' | 'autonomous';
  /** This checkout's name among the instances of egon on the repository (ADR-013 §2.1); absent: its default. */
  readonly instance?: string;
  /** Which eligible FRs the run takes by itself (ADR-013 §2.3): its person's and nobody's, or all. */
  readonly take: 'mine' | 'all';
  /** What the core says to this person (page, notices, notifications); absent: the profile's. */
  readonly language?: string;
  /** Only a stricter mode than the profile's; absent means the profile's. */
  readonly permissionMode?: PermissionMode;
  /** Minutes between repeated notices while a state lasts (ADR-008 §2.3). */
  readonly notifyRepeat: number;
  /** run waits for the next thing to do instead of ending when there is none (ADR-002 §2.3). */
  readonly watch: boolean;
  /** The long-lived token; sessions do not start without it (Boris, 01.12.2026). */
  readonly claudeToken?: { readonly source: SecretSource; readonly created: string };
  /** The channels of this machine (ADR-008 §2.2); telegram and command come later. */
  readonly channels: { readonly [name: string]: YamlValue };
  /** The local page, when `channels.local` is set. */
  readonly localChannel?: LocalChannelSettings;
  /** The GitHub App of this machine (ADR-006 §2.3): its ID, and where its key is. */
  readonly app?: { readonly id: string; readonly key: SecretSource };
  /** The Telegram bot of this repository on this machine, when `channels.telegram` is set. */
  readonly telegram?: TelegramSettings;
}

/**
 * One bot per repository and machine (ADR-008 §2.2): getUpdates allows one poller per token.
 * The token is in the Keychain (service TELEGRAM_TOKEN_SERVICE, account `<owner>/<repo>`) or in
 * the file `token` names (ADR-010 §2.3).
 */
export interface TelegramSettings {
  /**
   * The one person whose answers count: their Telegram user ID, in a private chat. Absent only
   * until `egon telegram link` has named it; run and doctor refuse the channel without it.
   */
  readonly userId?: string;
  /**
   * A group instead of the private chat (ADR-008 §2.2, 2026-12-09): everything goes there, and
   * answers count from `people` alone.
   */
  readonly chatId?: string;
  /** Who may answer in the group: a name of the person's choice to their user ID. */
  readonly people?: Readonly<Record<string, string>>;
  /** The bot's username, as getMe gives it; doctor checks that the token belongs to it. */
  readonly bot?: string;
  readonly token: SecretSource;
}

const TELEGRAM_USER_ID = /^[1-9][0-9]{0,19}$/;

/** Keychain service of the Telegram bot token; the account is `<owner>/<repo>`. */
export const TELEGRAM_TOKEN_SERVICE = 'egon-telegram-token';

/** How the local channel notifies (Boris, 01.12.2026); auto: terminal-notifier, OSC 9, osascript. */
export const NOTIFY_METHODS = ['auto', 'terminal-notifier', 'terminal', 'osascript', 'off'] as const;
export type NotifyMethod = (typeof NOTIFY_METHODS)[number];

export interface LocalChannelSettings {
  /** Absent: a free port per run, so two repositories never collide. */
  readonly port?: number;
  readonly notify: NotifyMethod;
}

export interface LoadedLocal {
  readonly settings: LocalSettings;
  /** sha256 of the file; undefined when there is none. */
  readonly hash: string | undefined;
}

export function parseLocal(text: string, source: string = LOCAL_PATH): LocalSettings {
  const { frontmatter } = splitFrontmatter(text, source);
  const f = new Fields(source);
  const top = f.map(parseYaml(frontmatter, source), '', [
    'operation',
    'instance',
    'take',
    'language',
    'permission_mode',
    'notify_repeat',
    'watch',
    'claude_token',
    'claude_token_created',
    'channels',
    'app_id',
    'app_key',
  ]);
  const operation = f.oneOf(top['operation'], 'operation', ['attended', 'autonomous'] as const, 'attended');
  const instance = top['instance'] === undefined ? undefined : f.string(top['instance'], 'instance', '');
  if (instance !== undefined && !INSTANCE_NAME.test(instance)) f.problem('instance', 'must be a short name: letters, digits, . _ -, at most 39 characters, starting with a letter or a digit');
  // Attended, an instance builds what its person handed over; an autonomous Mac has no person and
  // builds what anyone hands over (ADR-013 §2.3).
  const take = f.oneOf(top['take'], 'take', ['mine', 'all'] as const, operation === 'autonomous' ? 'all' : 'mine');
  if (operation === 'autonomous' && top['take'] === 'mine') f.problem('take', 'cannot be mine with operation: autonomous: an autonomous Mac has no login of a person; it takes all');
  const permissionMode =
    top['permission_mode'] === undefined ? undefined : f.oneOf(top['permission_mode'], 'permission_mode', PERMISSION_MODES, 'dontAsk');
  const notifyRepeat = f.positiveInt(top['notify_repeat'], 'notify_repeat', 60);
  // On by default (Boris, 2026-12-02); egon run --once for a single pass.
  const watch = top['watch'] === undefined || top['watch'] === 'true' ? true : top['watch'] === 'false' ? false : (f.problem('watch', 'must be true or false'), true);
  const language = top['language'] === undefined ? undefined : f.string(top['language'], 'language', 'en');
  if (language !== undefined && !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language)) f.problem('language', 'must be a language code such as en or de-CH');
  const secret = (value: YamlValue | undefined, field: string, hint = ''): SecretSource => {
    const source = typeof value === 'string' ? parseSecretSource(value) : undefined;
    if (!source) f.problem(field, `must be ${SECRET_FORMS}${hint}`);
    return source ?? KEYCHAIN;
  };

  let claudeToken: LocalSettings['claudeToken'];
  if (top['claude_token'] !== undefined && top['claude_token'] !== '') {
    const source = secret(top['claude_token'], 'claude_token', ` (the Keychain item: service ${CLAUDE_TOKEN_SERVICE})`);
    const created = f.string(top['claude_token_created'], 'claude_token_created', '');
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(created) || Number.isNaN(Date.parse(`${created}T00:00:00Z`))) {
      f.problem('claude_token_created', 'must be the date the token was made, as YYYY-MM-DD');
    }
    claudeToken = { source, created };
  } else if (top['claude_token_created'] !== undefined) {
    f.problem('claude_token_created', 'is set, but claude_token is not');
  }

  let app: LocalSettings['app'];
  if (top['app_id'] !== undefined || top['app_key'] !== undefined) {
    const id = f.string(top['app_id'], 'app_id', '');
    if (!/^[0-9]+$/.test(id)) f.problem('app_id', 'must be the App ID of the GitHub App, a number in quotes ("123456")');
    const key = secret(top['app_key'], 'app_key', ` (into the Keychain with egon app-key import <file>; a file holds the PEM)`);
    app = { id, key };
  }

  const channels = f.map(top['channels'], 'channels', ['local', 'telegram', 'command']);
  let localChannel: LocalChannelSettings | undefined;
  if (channels['local'] !== undefined) {
    const raw = channels['local'] === '' ? {} : f.map(channels['local'], 'channels.local', ['port', 'notify']);
    const port = raw['port'] === undefined ? undefined : f.positiveInt(raw['port'], 'channels.local.port', 0);
    if (port !== undefined && (port < 1024 || port > 65535)) f.problem('channels.local.port', 'must be between 1024 and 65535');
    const notify = f.oneOf(raw['notify'], 'channels.local.notify', NOTIFY_METHODS, 'auto');
    localChannel = { ...(port === undefined ? {} : { port }), notify };
  }
  let telegram: TelegramSettings | undefined;
  if (channels['telegram'] !== undefined) {
    const raw = channels['telegram'] === '' ? {} : f.map(channels['telegram'], 'channels.telegram', ['user_id', 'chat_id', 'people', 'bot', 'token']);
    const userId = raw['user_id'] === undefined ? undefined : f.string(raw['user_id'], 'channels.telegram.user_id', '');
    if (userId !== undefined && !TELEGRAM_USER_ID.test(userId)) f.problem('channels.telegram.user_id', 'must be the numeric Telegram user ID, as a string ("123456789"); egon telegram link shows it');
    // A group: its chat ID is negative; everyone who may answer is in people, by name.
    const chatId = raw['chat_id'] === undefined ? undefined : f.string(raw['chat_id'], 'channels.telegram.chat_id', '');
    if (chatId !== undefined && !/^-[1-9][0-9]{0,19}$/.test(chatId)) f.problem('channels.telegram.chat_id', 'must be the numeric chat ID of a group, as a string ("-1001234567890"); egon telegram link shows it');
    const rawPeople = raw['people'];
    const people = rawPeople === undefined || rawPeople === '' ? undefined : f.map(rawPeople, 'channels.telegram.people', rawPeople !== null && typeof rawPeople === 'object' && !Array.isArray(rawPeople) ? Object.keys(rawPeople) : []);
    const peopleIds: Record<string, string> = {};
    for (const [name, value] of Object.entries(people ?? {})) {
      const key = `channels.telegram.people.${name}`;
      if (!/^[A-Za-z][A-Za-z0-9._-]{0,31}$/.test(name)) f.problem(key, 'must be a short name: letters, digits, . _ -');
      const id = f.string(value, key, '');
      if (!TELEGRAM_USER_ID.test(id)) f.problem(key, 'must be the numeric Telegram user ID, as a string ("123456789"); egon telegram link shows it');
      else if (Object.values(peopleIds).includes(id)) f.problem(key, `has the same user ID as ${Object.keys(peopleIds).find((n) => peopleIds[n] === id)}`);
      peopleIds[name] = id;
    }
    if (chatId !== undefined && Object.keys(peopleIds).length === 0) f.problem('channels.telegram.people', 'must name who may answer in the group, each by name and user ID; egon telegram link shows them');
    if (chatId === undefined && people !== undefined) f.problem('channels.telegram.people', 'is for a group: set chat_id too, or user_id for the private chat');
    if (chatId !== undefined && userId !== undefined) f.problem('channels.telegram.user_id', 'is for the private chat; in a group, everyone who may answer is in people');
    const bot = raw['bot'] === undefined ? undefined : f.string(raw['bot'], 'channels.telegram.bot', '').replace(/^@/, '');
    const token = raw['token'] === undefined ? KEYCHAIN : secret(raw['token'], 'channels.telegram.token');
    telegram = {
      ...(userId === undefined ? {} : { userId }),
      ...(chatId === undefined ? {} : { chatId, people: peopleIds }),
      ...(bot ? { bot } : {}),
      token,
    };
  }
  if (f.problems.length > 0) throw new UsageError(f.problems.join('\n'));
  return {
    operation,
    ...(instance === undefined ? {} : { instance }),
    take,
    ...(language === undefined ? {} : { language }),
    ...(permissionMode === undefined ? {} : { permissionMode }),
    notifyRepeat,
    watch,
    ...(claudeToken === undefined ? {} : { claudeToken }),
    channels,
    ...(localChannel ? { localChannel } : {}),
    ...(app ? { app } : {}),
    ...(telegram ? { telegram } : {}),
  };
}

/**
 * The operation this checkout's own settings name; attended where they do not parse, which
 * the command that reads them reports itself. Read each time, not kept.
 */
export function operationOf(repo: Pick<Repo, 'main'>): LocalSettings['operation'] {
  try {
    return loadLocal(repo).settings.operation;
  } catch {
    return 'attended';
  }
}

/**
 * The text of the local settings with these top-level scalars set, line by line: a key that is
 * there gets the value in its own line, its comment kept; one the template has commented out
 * (`# key: …`) is put back in that line; any other goes before the closing ---. Everything else
 * stays as it is, byte for byte (the yaml package would lay out the whole file anew). Callers
 * parse the result before they write it.
 */
export function withTopLevel(text: string, values: Readonly<Record<string, string>>): string {
  splitFrontmatter(text, LOCAL_PATH);
  const lines = text.split('\n');
  let close = lines.indexOf('---', 1);
  const find = (re: RegExp) => lines.findIndex((l, i) => i > 0 && i < close && re.test(l));
  for (const [key, value] of Object.entries(values)) {
    const set = new RegExp(`^${key}:( *)[^#]*?( +#.*)?$`);
    const off = new RegExp(`^# ?${key}:( *)[^#]*?( +#.*)?$`);
    const [re, at] = find(set) !== -1 ? [set, find(set)] : [off, find(off)];
    if (at === -1) lines.splice(close++, 0, `${key}: ${value}`);
    else lines[at] = (lines[at] ?? '').replace(re, (_all, space: string, comment: string | undefined) => `${key}:${space === '' ? ' ' : space}${value}${comment ?? ''}`);
  }
  return lines.join('\n');
}

/** Reads the file of the main checkout; defaults when there is none. */
export function loadLocal(repo: Pick<Repo, 'main'>): LoadedLocal {
  const path = join(repo.main, LOCAL_PATH);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { settings: parseLocal('---\n---\n'), hash: undefined };
  }
  return {
    settings: parseLocal(bytes.toString('utf8'), LOCAL_PATH),
    hash: createHash('sha256').update(bytes).digest('hex'),
  };
}

/**
 * The mode sessions run in: the profile's, or a stricter one from this machine. Never looser;
 * and never bypassPermissions in attended operation (ADR-003 §2.2).
 */
export function effectivePermissionMode(profile: Profile, local: LocalSettings): PermissionMode {
  const rank = (mode: PermissionMode) => PERMISSION_MODES.indexOf(mode);
  let mode = profile.permissionMode;
  if (local.permissionMode !== undefined) {
    if (rank(local.permissionMode) < rank(mode)) {
      throw new UsageError(`${LOCAL_PATH}: permission_mode ${local.permissionMode} is looser than the profile's ${mode}; it may only tighten`, {
        where: `In ${LOCAL_PATH}:`,
        steps: [step(`Remove permission_mode, or set the profile's mode or a stricter one:`, `permission_mode: ${mode}`)],
      });
    }
    mode = local.permissionMode;
  }
  if (mode === 'bypassPermissions' && local.operation === 'attended') {
    throw new UsageError('permission_mode bypassPermissions is refused in attended operation', {
      where: `In ${LOCAL_PATH}:`,
      steps: [step('Set a stricter mode, such as auto:', 'permission_mode: auto')],
    });
  }
  return mode;
}

/**
 * The token from the Keychain or its file; never printed or logged. Sessions run with their own
 * CLAUDE_CONFIG_DIR, where no stored login exists, so there is no session without it.
 */
export async function readClaudeToken(keychain: Keychain, local: LocalSettings, account: string): Promise<string> {
  if (!local.claudeToken) {
    throw new UsageError(`sessions need the long-lived Claude token, and ${LOCAL_PATH} names none (/egon:setup guides you through it)`, {
      where: 'In your own terminal:',
      steps: [step('Make the token:', 'claude setup-token'), step(`Store it; it asks for the token, hidden, and notes it in ${LOCAL_PATH}:`, 'egon secret claude-token')],
    });
  }
  const token = await readSecret(local.claudeToken.source, keychain, CLAUDE_TOKEN_SERVICE, account);
  if (token === undefined) {
    throw new UsageError(
      `${LOCAL_PATH} names claude_token: keychain, but the Keychain has no item ${CLAUDE_TOKEN_SERVICE} for ${account}`,
      runIt('Store the token; it asks for it, hidden:', 'egon secret claude-token', 'In your own terminal:'),
    );
  }
  return token;
}

/** When the token expires, and a warning from 14 days before (for doctor and run). */
export function tokenExpiry(local: LocalSettings, now: Date): { expires: Date; warning?: string } | undefined {
  if (!local.claudeToken) return undefined;
  const expires = new Date(Date.parse(`${local.claudeToken.created}T00:00:00Z`) + TOKEN_DAYS * 86_400_000);
  const days = Math.floor((expires.getTime() - now.getTime()) / 86_400_000);
  if (days < 0) return { expires, warning: `the Claude token expired on ${expires.toISOString().slice(0, 10)}; make a new one with claude setup-token` };
  if (days <= WARN_DAYS) return { expires, warning: `the Claude token expires in ${days} day(s), on ${expires.toISOString().slice(0, 10)}` };
  return { expires };
}
