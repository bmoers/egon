// The secrets of `uat` (ADR-004 §2.2, ADR-010 §2.3): accounts of a test system with test data
// only. The profile names them (`uat_secrets`); their values are stored by a person, attended in
// the Keychain, autonomous as files of the core user. Only the core reads them, and it puts them
// into the env of the remote `uat` and of nothing else; in everything it takes from `uat` it
// replaces them by their names (redact.ts).
import { join } from 'node:path';
import { hostLayout, hostProject } from './agent.ts';
import type { Ctx } from './context.ts';
import { UsageError } from './errors.ts';
import type { RepoName } from './github/client.ts';
import type { LocalSettings } from './local.ts';
import { UAT_SECRET_NAME } from './profile.ts';
import type { Repo } from './repo.ts';
import { readSecretFile } from './secret.ts';
import type { Keychain } from './wrap/keychain.ts';

/** The Keychain service of every secret of `uat`; the account names the repository and the secret. */
export const UAT_SECRET_SERVICE = 'egon-uat-secret';

/** Fewer characters would replace ordinary words in the output of `uat` (redact.ts). */
export const UAT_SECRET_MIN = 8;

export function uatAccount(repo: RepoName, name: string): string {
  return `${repo.owner}/${repo.name}/${name}`;
}

/** The folder of an autonomous project's secrets of `uat`: `secrets/uat/`, the core user's, 0700. */
export function uatSecretsDir(secrets: string): string {
  return join(secrets, 'uat');
}

/** Why `name` is no name of a secret of `uat`, or undefined. */
export function uatNameProblem(name: string): string | undefined {
  return UAT_SECRET_NAME.test(name) ? undefined : `'${name}' is no name of a secret of uat: capital letters, digits and _, as uat_secrets lists it`;
}

/** Why `value` cannot be a secret of `uat`, or undefined. */
export function uatValueProblem(value: string): string | undefined {
  if (value.trim() === '') return 'is empty';
  if ([...value].length < UAT_SECRET_MIN) return `has fewer than ${UAT_SECRET_MIN} characters: so short a value would black out ordinary words in the output of uat`;
  if (/[\r\n]/.test(value)) return 'has a line break';
  // A file of an autonomous project is read without blanks at its end (secret.ts): the same value both ways.
  if (value !== value.trim()) return 'starts or ends with a blank';
  return undefined;
}

/** The Keychain holds the value as base64: it stores plain values only, a password has any character. */
export function toKeychain(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

function fromKeychain(stored: string): string {
  return Buffer.from(stored, 'base64').toString('utf8');
}

/** Where the values are: the files of an autonomous project, or the Keychain. */
export type UatStore = { readonly kind: 'files'; readonly dir: string } | { readonly kind: 'keychain'; readonly repo: RepoName; readonly keychain: Keychain };

export function uatStoreOf(ctx: Ctx, repo: Repo, local: LocalSettings, origin: RepoName, keychain: Keychain): UatStore {
  if (local.operation === 'autonomous') {
    const project = hostProject(repo.main, ctx.config.hostRoot);
    if (!project) throw new UsageError(`operation: autonomous needs the repository at ${ctx.config.hostRoot}/<project>/repo`);
    return { kind: 'files', dir: uatSecretsDir(hostLayout(ctx.config.hostRoot, project).secrets) };
  }
  return { kind: 'keychain', repo: origin, keychain };
}

/** How a person stores one, for a message: what to say, and the command. */
export function storeStep(store: UatStore, name: string): { readonly say: string; readonly copy: readonly string[] } {
  return store.kind === 'files'
    ? { say: `Pipe the value into it, in your own terminal; sudo may ask for your password:`, copy: [`egon host secret uat ${name}`] }
    : { say: 'Store it, in your own terminal; it asks for the value, hidden:', copy: [`egon secret uat ${name}`] };
}

/** One value, or undefined when it is not stored. */
export async function readUatSecret(store: UatStore, name: string): Promise<string | undefined> {
  if (store.kind === 'keychain') {
    const stored = await store.keychain.read(UAT_SECRET_SERVICE, uatAccount(store.repo, name));
    return stored === undefined ? undefined : fromKeychain(stored);
  }
  try {
    return readSecretFile(join(store.dir, name));
  } catch (error) {
    if (error instanceof UsageError && /no such (file|folder)/.test(error.message)) return undefined;
    throw error;
  }
}

/** Every value the profile names, for the env of the remote `uat`; a missing one is an error. */
export async function readUatSecrets(store: UatStore, names: readonly string[]): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const name of names) {
    const value = await readUatSecret(store, name);
    if (value === undefined) throw new UsageError(`the secret ${name} of uat is not stored`, { steps: [storeStep(store, name)] });
    values[name] = value;
  }
  return values;
}
