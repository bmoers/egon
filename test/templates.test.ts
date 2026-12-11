import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { checkFr, readFr, testIds, withoutSection } from '../core/fr.ts';
import { parseLocal, withTopLevel } from '../core/local.ts';
import { parseProfile, PROFILE_KEYS } from '../core/profile.ts';
import { parseSpec } from '../core/specs.ts';
import { splitFrontmatter } from '../core/frontmatter.ts';
import { isMap, parseYaml, type YamlValue } from '../core/yaml.ts';

const root = loadConfig({}).pluginRoot;

test('the profile template reads without a problem and holds the defaults', () => {
  const profile = parseProfile(readFileSync(join(root, 'templates', 'egon.md'), 'utf8'));
  assert.equal(profile.base, 'main');
  assert.equal(profile.merge, 'auto');
  assert.deepEqual(profile.review, { codeReview: 'auto', lowMax: 50, mediumMax: 400 });
  assert.equal(profile.limits.fixRounds, 2);
  // build_allowed is named, but empty: no limit on what an FR chooses (Boris, 2026-12-05).
  assert.deepEqual(profile.sessions.buildAllowed, {});
});

test('the FR template is an FR in draft/ once it has an ID; in ready/ only its review record is left to go', () => {
  const text = readFileSync(join(root, 'templates', 'fr.md'), 'utf8').replace('"NNNN"', '"0001"');
  const profile = parseProfile(readFileSync(join(root, 'templates', 'egon.md'), 'utf8'));
  const draft = readFr('docs/features/draft/0001-x.md', Buffer.from(text), 'docs/features');
  assert.ok(draft.fr);
  assert.deepEqual([...draft.problems, ...checkFr(draft.fr, profile)], []);
  // The form of ADR-011 §2.2: requirements with scenarios, not acceptance and test requirements.
  assert.deepEqual(testIds(draft.fr), ['R1.1']);
  const ready = readFr('docs/features/ready/0001-x.md', Buffer.from(text), 'docs/features');
  assert.ok(ready.fr);
  assert.deepEqual(checkFr(ready.fr, profile), ["docs/features/ready/0001-x.md: section '## Review record' must be removed before the FR moves to ready/"]);
  const without = readFr('docs/features/ready/0001-x.md', Buffer.from(withoutSection(ready.fr, 'Review record')), 'docs/features');
  assert.ok(without.fr);
  assert.deepEqual([...without.problems, ...checkFr(without.fr, profile)], []);
});

test('the spec template reads as the core reads a spec (ADR-011)', () => {
  const read = parseSpec(readFileSync(join(root, 'templates', 'spec.md'), 'utf8'), 'templates/spec.md');
  assert.deepEqual(read.problems, []);
  assert.deepEqual(read.doc?.requirements.map((r) => r.name), ['Name of the requirement']);
  assert.equal(read.doc?.startedBy, undefined);
});

test('the local template reads as it is; egon secret claude-token puts the token lines back in their place', () => {
  const text = readFileSync(join(root, 'templates', 'egon.local.md'), 'utf8');
  const local = parseLocal(text);
  assert.equal(local.claudeToken, undefined);
  assert.deepEqual(local.localChannel, { notify: 'auto' });
  const noted = withTopLevel(text, { claude_token: 'keychain', claude_token_created: '2026-12-01' });
  assert.deepEqual(parseLocal(noted).claudeToken, { source: { kind: 'keychain' }, created: '2026-12-01' });
  assert.match(noted, /\nclaude_token: keychain +# the long-lived token[^\n]*\nclaude_token_created: 2026-12-01 +# when it was made/);
  assert.equal(noted.split('\n').length, text.split('\n').length, 'in their lines, none added');
});

/** Every key of a YAML tree, as dotted paths: maps and their keys, leaves too. */
function keyPaths(value: YamlValue | undefined, prefix = ''): string[] {
  if (!isMap(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    return [path, ...keyPaths(child, path)];
  });
}

test('T1 (FR 0010): the core names every key the profile accepts, as dotted paths', () => {
  for (const key of ['base', 'paths.features', 'commands.verify', 'merge', 'review.code_review', 'limits.fix_rounds', 'sessions.build.model']) {
    assert.ok(PROFILE_KEYS.includes(key), key);
  }
});

test('T2 (FR 0010): the profile template names every key the parser accepts, at its place in the tree', () => {
  const template = readFileSync(join(root, 'templates', 'egon.md'), 'utf8');
  const named = new Set(keyPaths(parseYaml(splitFrontmatter(template, 'templates/egon.md').frontmatter, 'templates/egon.md')));
  assert.deepEqual(PROFILE_KEYS.filter((key) => !named.has(key)), [], 'keys the template does not name');
  // The check bites: a key that is only a word in a comment does not count.
  assert.equal(named.has('sessions.build.temperature'), false);
});

// FR 0015 R8.1
test('the skeleton of the deploy job is valid YAML: an environment with its URL, concurrency, no deployment: false', () => {
  const text = readFileSync(join(loadConfig({}).pluginRoot, 'templates', 'deploy-test.yml'), 'utf8');
  const doc = parseYaml(text, 'templates/deploy-test.yml') as Record<string, unknown>;
  assert.equal(doc['on'], 'pull_request');
  assert.deepEqual(doc['permissions'], { contents: 'read' });
  const job = (doc['jobs'] as Record<string, Record<string, unknown>>)['deploy'] ?? {};
  const environment = job['environment'] as Record<string, unknown>;
  assert.equal(environment['name'], 'test');
  assert.equal(environment['url'], '${{ steps.deploy.outputs.url }}');
  assert.equal(environment['deployment'], undefined);
  assert.ok(doc['concurrency'], 'concurrency per pull request');
  assert.match(text, /reaches the test system only, never production/);
  assert.match(text, /refs\/pull\/\*\/merge/);
});
