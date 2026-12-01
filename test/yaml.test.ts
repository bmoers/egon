import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UsageError } from '../core/errors.ts';
import { parseYaml } from '../core/yaml.ts';

test('keeps IDs as strings, never numbers', () => {
  const value = parseYaml('id: 0001\ndepends_on: [0002, 0010]\nn: 2\n', 'fr.md');
  assert.deepEqual(value, { id: '0001', depends_on: ['0002', '0010'], n: '2' });
});

test('an empty value is an empty string; nested maps and lists work', () => {
  const value = parseYaml('a:\nb: ""\nc: { d: off }\ne:\n  - x\n  - y\n', 'p.md');
  assert.deepEqual(value, { a: '', b: '', c: { d: 'off' }, e: ['x', 'y'] });
});

test('a syntax error names file, line and column', () => {
  assert.throws(
    () => parseYaml('a: [b\n', 'docs/features/ready/0001-x.md'),
    (error: unknown) =>
      error instanceof UsageError && /^docs\/features\/ready\/0001-x\.md:\d+:\d+: /.test(error.message),
  );
});

test('duplicate keys are an error', () => {
  assert.throws(() => parseYaml('id: 0001\nid: 0002\n', 'fr.md'), UsageError);
});

test('aliases are refused as a problem of the file', () => {
  assert.throws(
    () => parseYaml('a: &x [1, 2]\nb: *x\n', 'fr.md'),
    (error: unknown) => error instanceof UsageError && error.message.startsWith('fr.md: '),
  );
});
