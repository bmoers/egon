// The release notes of a release (Boris, 2026-12-02): the first release from CI, v0.2.0, failed in
// generateNotes, because conventional-changelog-conventionalcommits@10 needs a changelog writer
// newer than the one @semantic-release/release-notes-generator brings. This renders the notes
// with the tools of dev/ and the preset of .releaserc.json, as CI does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../core/config.ts';

const root = loadConfig({}).pluginRoot;

test('the release notes render with the preset of .releaserc.json', async () => {
  const config = JSON.parse(readFileSync(join(root, '.releaserc.json'), 'utf8')) as { plugins: (string | [string, Record<string, unknown>])[] };
  const entry = config.plugins.find((p) => Array.isArray(p) && p[0] === '@semantic-release/release-notes-generator') as [string, Record<string, unknown>];
  const require = createRequire(join(root, 'dev', 'package.json'));
  const { generateNotes } = (await import(pathToFileURL(require.resolve('@semantic-release/release-notes-generator')).href)) as {
    generateNotes: (config: Record<string, unknown>, context: Record<string, unknown>) => Promise<string>;
  };
  const commit = (hash: string, message: string) => ({ hash, message, commit: { long: hash, short: hash.slice(0, 7) } });
  const notes = await generateNotes(entry[1], {
    cwd: root,
    options: { repositoryUrl: 'https://github.com/bmoers/egon.git' },
    commits: [commit('a'.repeat(40), 'feat(core): areas for the FRs of a monorepo'), commit('b'.repeat(40), 'fix(core): a clean checkout behind the base')],
    lastRelease: { gitTag: 'v0.1.9', version: '0.1.9' },
    nextRelease: { gitTag: 'v0.2.0', version: '0.2.0', type: 'minor' },
    logger: { log() {}, error() {} },
    env: {},
  });
  assert.match(notes, /^## \[0\.2\.0\]\(https:\/\/github\.com\/bmoers\/egon\/compare\/v0\.1\.9\.\.\.v0\.2\.0\)/);
  assert.match(notes, /### Features\n\n\* \*\*core:\*\* areas for the FRs of a monorepo/);
  assert.match(notes, /### Bug Fixes\n\n\* \*\*core:\*\* a clean checkout behind the base/);
});
