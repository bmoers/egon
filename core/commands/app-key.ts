// egon app-key import <file> [--app-id <id>] [--delete]
//
// Stores the private key of the GitHub App in the Keychain (ADR-006 §2.4; Boris, 01.12.2026):
// base64 to `security -i` on stdin, never as an argument; then proves it with a JWT and
// GET /app and names the app. Only then it offers to delete the downloaded file. A person runs
// it; the setup skill only proposes it, and no model reads the key.
import { readFileSync, unlinkSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parse } from '../args.ts';
import type { Command } from '../cli.ts';
import { EXIT, UsageError } from '../errors.ts';
import { appKeyFromKeychain, GitHubApp, privateKey } from '../github/app.ts';
import { APP_KEY_SERVICE, loadLocal, LOCAL_PATH } from '../local.ts';
import { locateRepo } from '../repo.ts';
import { Keychain } from '../wrap/keychain.ts';

/** Asks on the terminal; false when there is none. Tests replace it. */
export type Confirm = (question: string) => Promise<boolean>;

export const terminalConfirm: Confirm = async (question) => {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question} [y/N] `)).trim());
  } finally {
    rl.close();
  }
};

export function appKeyCommand(confirm: Confirm = terminalConfirm, keychainOf: (env: Readonly<Record<string, string>>) => Keychain = (env) => new Keychain(env)): Command {
  return {
    name: 'app-key',
    usage: 'app-key import <file> [--app-id <id>] [--delete]',
    summary: "store the GitHub App's private key in the Keychain and prove it",
    writes: true,
    async run(ctx, args) {
      const { positionals, flags } = parse('app-key', args, { 'app-id': { type: 'string' }, delete: { type: 'boolean' } }, { min: 2, max: 2 });
      if (positionals[0] !== 'import') throw new UsageError("app-key knows one action: import <file>");
      const file = positionals[1] ?? '';
      const repo = await locateRepo(ctx);
      const appId = (flags['app-id'] as string | undefined) ?? loadLocal(repo).settings.app?.id;
      if (!appId || !/^[0-9]+$/.test(appId)) throw new UsageError(`the App ID is missing: --app-id <id>, or app_id in ${LOCAL_PATH}`);

      const pem = readFileSync(file, 'utf8');
      privateKey(pem);
      const keychain = keychainOf(ctx.config.env);
      await keychain.write(APP_KEY_SERVICE, appId, Buffer.from(pem, 'utf8').toString('base64'));
      // Read back from the Keychain and prove it against GitHub before the file may go.
      const info = await new GitHubApp(ctx, appId, () => appKeyFromKeychain(keychain, appId)).info();
      ctx.out.print(`stored the key of GitHub App ${info.name} (${info.slug}, ID ${info.id}) in the Keychain (${APP_KEY_SERVICE})`);

      if (flags['delete'] === true || (await confirm(`Delete ${file} now?`))) {
        unlinkSync(file);
        ctx.out.print(`deleted ${file}`);
      } else {
        ctx.out.print(`the key file is still there: delete it once you no longer need it (rm ${JSON.stringify(file)})`);
      }
      return EXIT.ok;
    },
  };
}

export const appKey = appKeyCommand();
