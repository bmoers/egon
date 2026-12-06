// The only way the core reads the macOS Keychain: `security find-generic-password -w`.
// Secrets read here are never printed, logged or written to a file.
import { Failure, step, type ErrorTurn } from '../errors.ts';
import { run as defaultRun, type Runner } from './proc.ts';

/**
 * What `security` says when the login keychain is locked and the session may not show the
 * dialog that unlocks it, as over SSH: errSecInteractionNotAllowed, -25308, which `security`
 * ends with exit 36 (checked live on two Macs over SSH, 2026-12-05).
 */
const LOCKED = /User interaction is not allowed|-25308/;

export const KEYCHAIN_LOCKED = "the login keychain is locked, and this terminal can't ask to unlock it (as over SSH)";

/** The person's way out of a locked keychain: unlock it in this terminal, then the same command again. */
export const UNLOCK_KEYCHAIN: ErrorTurn = {
  where: 'In this terminal (an unlock holds only for the login it runs in):',
  steps: [step('Unlock the login keychain. It asks for your login password; nothing shows while you type:', 'security unlock-keychain')],
  again: true,
};

/** The login keychain: open; locked where nothing may ask to unlock it; or none to be had. */
export type KeychainState = 'open' | 'locked' | 'none';

export class Keychain {
  readonly #run: Runner;
  readonly #env: Readonly<Record<string, string>>;

  constructor(env: Readonly<Record<string, string>>, runner: Runner = defaultRun) {
    this.#env = env;
    this.#run = runner;
  }

  /**
   * Stores a value, replacing an earlier one. The value goes to `security -i` on stdin, never
   * as an argument. `security -i` splits its line at blanks and reads quotes, so the value is one
   * plain word: base64, or a token as Claude Code and Telegram make them (letters, digits,
   * `_ - . :`), never starting with a dash, which it would take for an option.
   */
  async write(service: string, account: string, value: string): Promise<void> {
    if (!/^[A-Za-z0-9+/=_.:][A-Za-z0-9+/=_.:-]*$/.test(value) || !/^[A-Za-z0-9._-]+$/.test(service) || !/^[A-Za-z0-9._@/][A-Za-z0-9._@/-]*$/.test(account)) {
      throw new Failure('keychain: only plain values (base64 or a token) and plain service and account names are stored');
    }
    const r = await this.#run('security', ['-i'], {
      env: this.#env,
      input: `add-generic-password -U -a ${account} -s ${service} -w ${value}\n`,
      timeoutMs: 30_000,
    });
    if (LOCKED.test(r.stdout + r.stderr)) throw new Failure(`keychain item ${service} cannot be stored: ${KEYCHAIN_LOCKED}`, UNLOCK_KEYCHAIN);
    if (r.code !== 0 || /error|fail/i.test(r.stdout + r.stderr)) throw new Failure(`keychain item ${service} cannot be stored: ${(r.stdout + r.stderr).trim().slice(0, 200)}`);
  }

  /**
   * Whether the login keychain can be used now, read only: `security show-keychain-info` ends
   * with exit 36 where it is locked and nothing may ask, with 0 where it is open. A search for
   * an item tells nothing: it answers alike, locked or open. `none`: no `security` (not macOS),
   * or no default keychain (a user without a login, such as the core user).
   */
  async state(): Promise<KeychainState> {
    let r;
    try {
      r = await this.#run('security', ['show-keychain-info'], { env: this.#env, timeoutMs: 30_000 });
    } catch (error) {
      if (/ENOENT/.test((error as Error).message)) return 'none';
      throw error;
    }
    if (r.code === 0) return 'open';
    return r.code === 36 || LOCKED.test(r.stderr) ? 'locked' : 'none';
  }

  /**
   * What the Keychain says about a generic item, never its value: the account and the day it
   * was stored (`cdat`), from `security find-generic-password` without `-w`, which reads even a
   * locked keychain. Undefined when there is none; the first item of the service without an
   * account.
   */
  async describe(service: string, account?: string): Promise<{ readonly account: string; readonly stored?: string } | undefined> {
    const r = await this.#run('security', ['find-generic-password', '-s', service, ...(account === undefined ? [] : ['-a', account])], { env: this.#env, timeoutMs: 30_000 });
    if (r.code === 44) return undefined;
    if (r.code !== 0) throw new Failure(`keychain item ${service} cannot be looked up (exit ${r.code}): ${r.stderr.trim()}`);
    const acct = /"acct"<blob>="([^"]*)"/.exec(r.stdout)?.[1];
    if (acct === undefined) return undefined;
    const cdat = /"cdat"<timedate>=\S+\s+"([0-9]{4})([0-9]{2})([0-9]{2})/.exec(r.stdout);
    return { account: acct, ...(cdat ? { stored: `${cdat[1]}-${cdat[2]}-${cdat[3]}` } : {}) };
  }

  /** The password of a generic item, or undefined when there is no such item. */
  async read(service: string, account: string): Promise<string | undefined> {
    const r = await this.#run('security', ['find-generic-password', '-a', account, '-s', service, '-w'], {
      env: this.#env,
      timeoutMs: 30_000,
    });
    // 44: errSecItemNotFound.
    if (r.code === 44) return undefined;
    if (r.code === 36 || LOCKED.test(r.stderr)) throw new Failure(`keychain item ${service} cannot be read: ${KEYCHAIN_LOCKED}`, UNLOCK_KEYCHAIN);
    if (r.code !== 0) throw new Failure(`keychain item ${service} cannot be read (exit ${r.code}): ${r.stderr.trim()}`);
    const secret = r.stdout.replace(/\n$/, '');
    if (secret === '') throw new Failure(`keychain item ${service} is empty`);
    return secret;
  }
}
