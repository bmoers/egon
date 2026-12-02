import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { checkFr, readFr, withoutSection } from '../core/fr.ts';
import { parseLocal } from '../core/local.ts';
import { parseProfile } from '../core/profile.ts';

const root = loadConfig({}).pluginRoot;

test('the profile template reads without a problem and holds the defaults', () => {
  const profile = parseProfile(readFileSync(join(root, 'templates', 'egon.md'), 'utf8'));
  assert.equal(profile.base, 'main');
  assert.equal(profile.merge, 'auto');
  assert.deepEqual(profile.review, { codeReview: 'auto', lowMax: 50, mediumMax: 400 });
  assert.equal(profile.limits.fixRounds, 2);
});

test('the FR template is an FR in draft/ once it has an ID; in ready/ only its review record is left to go', () => {
  const text = readFileSync(join(root, 'templates', 'fr.md'), 'utf8').replace('"NNNN"', '"0001"');
  const profile = parseProfile(readFileSync(join(root, 'templates', 'egon.md'), 'utf8'));
  const draft = readFr('docs/features/draft/0001-x.md', Buffer.from(text), 'docs/features');
  assert.ok(draft.fr);
  assert.deepEqual([...draft.problems, ...checkFr(draft.fr, profile)], []);
  const ready = readFr('docs/features/ready/0001-x.md', Buffer.from(text), 'docs/features');
  assert.ok(ready.fr);
  assert.deepEqual(checkFr(ready.fr, profile), ["docs/features/ready/0001-x.md: section '## Review record' must be removed before the FR moves to ready/"]);
  const without = readFr('docs/features/ready/0001-x.md', Buffer.from(withoutSection(ready.fr, 'Review record')), 'docs/features');
  assert.ok(without.fr);
  assert.deepEqual([...without.problems, ...checkFr(without.fr, profile)], []);
});

test('the local template reads once the date is filled in', () => {
  const text = readFileSync(join(root, 'templates', 'egon.local.md'), 'utf8');
  assert.throws(() => parseLocal(text), /claude_token_created must be the date/);
  const local = parseLocal(text.replace('YYYY-MM-DD', '2026-12-01'));
  assert.equal(local.claudeToken?.created, '2026-12-01');
  assert.deepEqual(local.localChannel, { notify: 'auto' });
});
