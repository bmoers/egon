// The shortcut egon (templates/egon-shim): one per machine, usually in ~/.local/bin, for every
// project on it, each with its own pin. Its own number says which copy is newer, so the
// egon update of a project that pins an older release never turns it back.
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Where a release keeps the shortcut, below its plugin root. */
export function shimTemplate(pluginRoot: string): string {
  return join(pluginRoot, 'templates', 'egon-shim');
}

/**
 * The shortcut's number, from its `# egon-shim <n>` line; 1 for a copy from before the numbers;
 * 0 for a file that is no shortcut of egon's.
 */
export function shimNumber(text: string): number {
  const m = /^# egon-shim (\d+)$/m.exec(text);
  if (m?.[1]) return Number(m[1]);
  return text.includes('installed_plugins.json') ? 1 : 0;
}

/** The first `egon` on `path` that is the shortcut. */
export function findShortcut(path: string): string | undefined {
  return path
    .split(':')
    .filter((dir) => dir !== '')
    .map((dir) => join(dir, 'egon'))
    .find((file) => statSync(file, { throwIfNoEntry: false })?.isFile() === true && shimNumber(readFileSync(file, 'utf8')) > 0);
}

/**
 * Puts `template` in place of an older shortcut, executable, through a rename: the shortcut is
 * never half written. Returns the two numbers when it did; a newer or equal one stays.
 */
export function renewShortcut(shortcut: string, template: string): { from: number; to: number } | undefined {
  if (!existsSync(template)) return undefined;
  const text = readFileSync(template, 'utf8');
  const from = shimNumber(readFileSync(shortcut, 'utf8'));
  const to = shimNumber(text);
  if (from === 0 || to <= from) return undefined;
  const temp = join(dirname(shortcut), `.${basename(shortcut)}.egon-tmp`);
  rmSync(temp, { force: true });
  writeFileSync(temp, text, { mode: 0o755, flag: 'wx' });
  chmodSync(temp, 0o755);
  renameSync(temp, shortcut);
  return { from, to };
}
