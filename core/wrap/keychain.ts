// The only way the core reads the macOS Keychain: `security find-generic-password -w`.
// Secrets read here are never printed, logged or written to a file.
import { Failure } from '../errors.ts';
import { run as defaultRun, type Runner } from './proc.ts';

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
    if (r.code !== 0 || /error|fail/i.test(r.stdout + r.stderr)) throw new Failure(`keychain item ${service} cannot be stored: ${(r.stdout + r.stderr).trim().slice(0, 200)}`);
  }

  /** The password of a generic item, or undefined when there is no such item. */
  async read(service: string, account: string): Promise<string | undefined> {
    const r = await this.#run('security', ['find-generic-password', '-a', account, '-s', service, '-w'], {
      env: this.#env,
      timeoutMs: 30_000,
    });
    // 44: errSecItemNotFound.
    if (r.code === 44) return undefined;
    if (r.code !== 0) throw new Failure(`keychain item ${service} cannot be read (exit ${r.code}): ${r.stderr.trim()}`);
    const secret = r.stdout.replace(/\n$/, '');
    if (secret === '') throw new Failure(`keychain item ${service} is empty`);
    return secret;
  }
}
