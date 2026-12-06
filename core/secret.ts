// A secret of this machine (ADR-010 §2.3): in the Keychain, or in a file. Under launchd the
// core's user has no unlocked Keychain, so autonomous operation keeps its secrets as files;
// attended operation may too. A file is read only when it is a plain file of the user egon runs
// as, with no rights for group or others, in a folder of that user with none either. Anything
// else is refused before a byte is read. A value is never printed, logged or written. Not checked:
// ACLs, which Node cannot read; `egon host install` makes the folder without one (ADR-010 §2.3).
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, normalize } from 'node:path';
import { runIt, UsageError, type ErrorTurn } from './errors.ts';
import { shellWord } from './text.ts';
import type { Keychain } from './wrap/keychain.ts';

export type SecretSource = { readonly kind: 'keychain' } | { readonly kind: 'file'; readonly path: string };

export const KEYCHAIN: SecretSource = { kind: 'keychain' };

/** What a setting that names a secret may say. */
export const SECRET_FORMS = 'keychain or file:<absolute path>';

/** `keychain`, or `file:` with an absolute path in its plain form; undefined for anything else. */
export function parseSecretSource(value: string): SecretSource | undefined {
  if (value === 'keychain') return KEYCHAIN;
  if (!value.startsWith('file:')) return undefined;
  const path = value.slice('file:'.length);
  if (!isAbsolute(path) || normalize(path) !== path || path.endsWith('/') || /[\0-\x1f]/.test(path)) return undefined;
  return { kind: 'file', path };
}

/** Where a secret is, for doctor and the like: never the value. */
export function describeSecret(source: SecretSource): string {
  return source.kind === 'file' ? `in ${source.path}` : 'in the Keychain';
}

const mode = (m: number) => `0${(m & 0o777).toString(8).padStart(3, '0')}`;
/** The chmod that closes a secret's file or folder to others, then the same command again. */
const closeIt = (chmod: string): ErrorTurn => ({ ...runIt('Close it to others:', chmod), again: true });
const owner = (path: string, actual: number, uid: number) => `${path} belongs to uid ${actual}, not to uid ${uid}, who runs egon; egon reads only its own secrets`;

/**
 * The file's text without its line end. `uid` is the user egon runs as; tests pass another.
 * The file is opened without following a link and checked on the open descriptor, so what is
 * checked is what is read.
 */
export function readSecretFile(path: string, uid: number = process.getuid?.() ?? -1): string {
  const folder = dirname(path);
  let dir;
  try {
    dir = lstatSync(folder);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new UsageError(code === 'ENOENT' ? `${folder}: no such folder` : `${folder} cannot be read (${code ?? 'error'})`);
  }
  if (!dir.isDirectory()) throw new UsageError(`${folder} is not a folder; egon reads a secret only from a folder of its own, never through a link`);
  if (dir.uid !== uid) throw new UsageError(owner(folder, dir.uid, uid));
  if ((dir.mode & 0o077) !== 0) throw new UsageError(`${folder} can be entered by others (mode ${mode(dir.mode)})`, closeIt(`chmod 700 ${shellWord(folder)}`));

  let fd: number;
  try {
    // O_NONBLOCK: a FIFO put there must not hang the core.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ELOOP') throw new UsageError(`${path} is a symbolic link; egon reads only a plain file there`);
    if (code === 'ENOENT') throw new UsageError(`${path}: no such file`);
    throw new UsageError(`${path} cannot be opened (${code ?? 'error'})`);
  }
  try {
    const file = fstatSync(fd);
    if (!file.isFile()) throw new UsageError(`${path} is not a plain file`);
    if (file.uid !== uid) throw new UsageError(owner(path, file.uid, uid));
    if ((file.mode & 0o077) !== 0) throw new UsageError(`${path} can be read by others (mode ${mode(file.mode)})`, closeIt(`chmod 600 ${shellWord(path)}`));
    // Without the line end and any blank an editor or echo left: a token never ends in one.
    const value = readFileSync(fd, 'utf8').trimEnd();
    if (value.trim() === '') throw new UsageError(`${path} is empty`);
    return value;
  } finally {
    closeSync(fd);
  }
}

/** The value from where `source` names it: the Keychain item (undefined when there is none), or the file. */
export async function readSecret(source: SecretSource, keychain: Keychain, service: string, account: string): Promise<string | undefined> {
  return source.kind === 'file' ? readSecretFile(source.path) : keychain.read(service, account);
}
