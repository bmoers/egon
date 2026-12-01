import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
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

test('the local template reads once the date is filled in', () => {
  const text = readFileSync(join(root, 'templates', 'egon.local.md'), 'utf8');
  assert.throws(() => parseLocal(text), /claude_token_created must be the date/);
  const local = parseLocal(text.replace('YYYY-MM-DD', '2026-12-01'));
  assert.equal(local.claudeToken?.created, '2026-12-01');
  assert.deepEqual(local.localChannel, { notify: 'auto' });
});
