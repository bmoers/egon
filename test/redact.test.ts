// The secrets of uat out of its output (FR 0015 R5.2 to R5.4, ADR-004 §2.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactor } from '../core/redact.ts';

const PASSWORD = 'S3cret pass/word+!';
const redact = redactor({ TEST_PASSWORD: PASSWORD, TEST_USER: 'tester@example.test' });

// FR 0015 R5.2
test('redact: a value as it is, by its name; the line stays readable', () => {
  assert.equal(redact(`fill('${PASSWORD}') as tester@example.test`), "fill('[TEST_PASSWORD]') as [TEST_USER]");
});

// FR 0015 R5.3
test('redact: URL-encoded, as a form, and as base64', () => {
  assert.equal(redact(`?password=${encodeURIComponent(PASSWORD)}`), '?password=[TEST_PASSWORD]');
  assert.equal(redact(`password=${encodeURIComponent(PASSWORD).replace(/%20/g, '+')}`), 'password=[TEST_PASSWORD]');
  assert.equal(redact(`token ${Buffer.from(PASSWORD).toString('base64')}`), 'token [TEST_PASSWORD]');
  assert.equal(redact(`token ${Buffer.from(PASSWORD).toString('base64url')}`), 'token [TEST_PASSWORD]');
});

// FR 0015 R5.4
test('redact: base64 inside a longer text, as in a Basic auth header, at every offset', () => {
  for (const user of ['a', 'ab', 'abc', 'tester']) {
    const header = `Authorization: Basic ${Buffer.from(`${user}:${PASSWORD}`).toString('base64')}`;
    const out = redact(header);
    assert.match(out, /\[TEST_PASSWORD\]/, header);
    // What is left of the code holds no stretch of the value: decoded, no 6 bytes of it appear.
    const left = out.replace('Authorization: Basic ', '').split('[TEST_PASSWORD]');
    for (const part of left) {
      const decoded = Buffer.from(part, 'base64').toString('latin1');
      for (let i = 0; i + 6 <= PASSWORD.length; i += 1) assert.ok(!decoded.includes(PASSWORD.slice(i, i + 6)), `${user}: ${part}`);
    }
  }
});

// Security review: the forms a test runner or a page prints a value in.
test('redact: JSON-escaped, HTML-escaped, encodeURI, lower-case percent codes', () => {
  const tricky = 'p"a<s>s\\w&rd 1';
  const r = redactor({ TEST_PASSWORD: tricky });
  assert.equal(r(`{"password":${JSON.stringify(tricky)}}`), '{"password":"[TEST_PASSWORD]"}');
  assert.equal(r('value="p&quot;a&lt;s&gt;s\\w&amp;rd 1"'), 'value="[TEST_PASSWORD]"');
  assert.equal(r(`?q=${encodeURI(tricky)}`), '?q=[TEST_PASSWORD]');
  assert.equal(r(`?q=${encodeURIComponent(tricky).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())}`), '?q=[TEST_PASSWORD]');
});

test('redact: nothing to replace, nothing changed; ordinary text stays', () => {
  assert.equal(redactor({})('all green'), 'all green');
  assert.equal(redact('3 passed, 0 failed'), '3 passed, 0 failed');
});
