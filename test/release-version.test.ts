// The release raises the version in every place a project and a reader see it (Boris,
// 2026-12-02: a release from the Conventional Commits on every push to main).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { RELEASE_FILES, raiseVersion } from '../dev/release.ts';

const root = loadConfig({}).pluginRoot;
const current = (): Record<string, string> => Object.fromEntries(RELEASE_FILES.map((path) => [path, readFileSync(join(root, path), 'utf8')]));

test('every place of the version is raised, and nothing else changes', () => {
  const before = current();
  const version = (JSON.parse(before['.claude-plugin/plugin.json'] ?? '{}') as { version: string }).version;
  const after = raiseVersion(before, '9.8.7');
  assert.deepEqual(JSON.parse(after['.claude-plugin/plugin.json'] ?? '{}'), { ...JSON.parse(before['.claude-plugin/plugin.json'] ?? '{}'), version: '9.8.7' });
  assert.equal(JSON.parse(after['package.json'] ?? '{}').version, '9.8.7');
  const readme = after['README.md'] ?? '';
  assert.match(readme, /^Status: v9\.8\.7, /m);
  assert.match(readme, /"ref": "v9\.8\.7"/);
  assert.match(readme, /claude plugin marketplace add bmoers\/egon@v9\.8\.7 --scope project/);
  const next = after['docs/whats-next.md'] ?? '';
  assert.match(next, /release, v9\.8\.7 the current one\./);
  assert.match(next, /^### What v9\.8\.7 does$/m);
  // Only the version moved: put the old one back and every file is as it was.
  for (const path of RELEASE_FILES) {
    assert.equal((after[path] ?? '').replaceAll('9.8.7', version), before[path], path);
  }
});

test('a place that is gone or there twice stops the release instead of a half-raised version', () => {
  const files = current();
  assert.throws(() => raiseVersion({ ...files, 'README.md': (files['README.md'] ?? '').replace(/^Status: v/m, 'State: v') }, '1.0.0'), /README\.md: the status line is there 0 times, expected once/);
  const twice = `${files['docs/whats-next.md'] ?? ''}\n### What v0.0.1 does\n`;
  assert.throws(() => raiseVersion({ ...files, 'docs/whats-next.md': twice }, '1.0.0'), /docs\/whats-next\.md: the heading of the current version is there 2 times, expected once/);
  assert.throws(() => raiseVersion(files, 'v1.0.0'), /not a version x\.y\.z/);
});
