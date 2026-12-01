import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';

// A project pins egon by its tag v<version> (doctor compares the running plugin.json with the
// pin); Claude Code installs only a changed version, so the release files must agree.
const root = loadConfig({}).pluginRoot;
const json = (path: string): Record<string, unknown> => JSON.parse(readFileSync(join(root, path), 'utf8')) as Record<string, unknown>;

test('plugin.json and package.json carry the same release version', () => {
  const plugin = json('.claude-plugin/plugin.json');
  const pkg = json('package.json');
  assert.match(String(plugin['version']), /^\d+\.\d+\.\d+$/);
  assert.equal(pkg['version'], plugin['version']);
});

test('the repository is its own marketplace egon with the plugin at its root', () => {
  const marketplace = json('.claude-plugin/marketplace.json');
  const plugin = json('.claude-plugin/plugin.json');
  assert.equal(marketplace['name'], 'egon');
  assert.ok((marketplace['owner'] as { name?: string } | undefined)?.name, 'owner.name is required');
  const plugins = marketplace['plugins'] as Record<string, unknown>[];
  assert.equal(plugins.length, 1);
  const [entry] = plugins;
  assert.equal(entry?.['name'], plugin['name']);
  assert.equal(entry?.['source'], './');
  // plugin.json wins silently over a version here; one place only.
  assert.equal(entry?.['version'], undefined);
});

test('the plugin root has no dependencies Claude Code would install into a cache copy', () => {
  // With package.json and a lockfile at the plugin root, Claude Code installs every package of
  // the lockfile into each cached version (live: 35 MB of typescript). The core needs none.
  for (const lockfile of ['package-lock.json', 'npm-shrinkwrap.json', 'bun.lock']) {
    assert.equal(existsSync(join(root, lockfile)), false, `${lockfile} belongs in dev/`);
  }
  const pkg = json('package.json');
  assert.equal(pkg['dependencies'], undefined);
  assert.equal(pkg['devDependencies'], undefined);
});
