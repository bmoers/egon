// The prepare step of a release (.releaserc.json, a local plugin of semantic-release): raises the
// version in every place a project and a reader see it, before @semantic-release/git commits
// these files and the release is tagged. Claude Code installs only a changed version of
// plugin.json, and the README and What's next name the current one (Boris, 2026-12-02).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const RELEASE_FILES = ['.claude-plugin/plugin.json', 'package.json', 'README.md', 'docs/whats-next.md'] as const;

const V = String.raw`\d+\.\d+\.\d+`;

/** Each place: its file, what it is, and a pattern whose one group is the version. */
const PLACES: readonly { readonly file: (typeof RELEASE_FILES)[number]; readonly what: string; readonly pattern: RegExp }[] = [
  { file: '.claude-plugin/plugin.json', what: 'the version', pattern: new RegExp(`("version": ")(${V})(")`, 'g') },
  { file: 'package.json', what: 'the version', pattern: new RegExp(`("version": ")(${V})(")`, 'g') },
  { file: 'README.md', what: 'the status line', pattern: new RegExp(`(^Status: v)(${V})(,)`, 'gm') },
  { file: 'README.md', what: 'the pin in the installation', pattern: new RegExp(`("ref": "v)(${V})(")`, 'g') },
  { file: 'README.md', what: 'the marketplace in the installation', pattern: new RegExp(`(claude plugin marketplace add bmoers/egon@v)(${V})( --scope project)`, 'g') },
  { file: 'docs/whats-next.md', what: 'the current version', pattern: new RegExp(`(release, v)(${V})( the current one\\.)`, 'g') },
  { file: 'docs/whats-next.md', what: 'the heading of the current version', pattern: new RegExp(`(^### What v)(${V})( does$)`, 'gm') },
];

/** The files with every place raised to `version`; a place that is not there exactly once stops it. */
export function raiseVersion(files: Readonly<Record<string, string>>, version: string): Record<string, string> {
  if (!new RegExp(`^${V}$`).test(version)) throw new Error(`${version} is not a version x.y.z`);
  const out: Record<string, string> = { ...files };
  for (const place of PLACES) {
    const text = out[place.file] ?? '';
    const count = text.match(place.pattern)?.length ?? 0;
    if (count !== 1) throw new Error(`${place.file}: ${place.what} is there ${count} times, expected once`);
    out[place.file] = text.replace(place.pattern, (_match, before: string, _old: string, after: string) => `${before}${version}${after}`);
  }
  return out;
}

interface Context {
  readonly cwd: string;
  readonly nextRelease: { readonly version: string };
  readonly logger: { log(message: string): void };
}

/** semantic-release's prepare hook. */
export function prepare(_config: unknown, context: Context): void {
  const files = Object.fromEntries(RELEASE_FILES.map((path) => [path, readFileSync(join(context.cwd, path), 'utf8')]));
  const raised = raiseVersion(files, context.nextRelease.version);
  for (const path of RELEASE_FILES) writeFileSync(join(context.cwd, path), raised[path] ?? '');
  context.logger.log(`raised the version to ${context.nextRelease.version} in ${RELEASE_FILES.join(', ')}`);
}
