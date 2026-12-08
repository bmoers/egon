import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readStatus, statusSchema } from '../core/schemas.ts';

const review = {
  status: 'done',
  clean: true,
  title: 'feat: slugify a text',
  evidence: [
    { requirement: '1', evidence: 'test/slug.test.js T1' },
    { requirement: '2', evidence: 'PR description' },
  ],
  tests: [{ id: 'T1', where: 'test/slug.test.js:5' }],
  findings: [{ level: 'note', source: 'code-review', where: 'src/slug.js:3', text: 'could be shorter' }],
  triaged: [{ finding: 'fixture key', fr_reference: 'T2', reason: 'the FR asks for a synthetic key' }],
  weakening: [{ hit: 'test/slug.test.js: - assert', justified: true, reason: 'the assertion moved to T1' }],
};

test('schemas: one per kind, the status plus what each kind reports', () => {
  const props = (kind: 'pick' | 'build' | 'review') => Object.keys((statusSchema(kind) as { properties: object }).properties);
  assert.deepEqual(props('pick'), ['status', 'question', 'stop', 'id', 'reason']);
  assert.deepEqual(props('build'), ['status', 'question', 'stop', 'summary']);
  assert.deepEqual(props('review'), ['status', 'question', 'stop', 'clean', 'title', 'evidence', 'tests', 'findings', 'triaged', 'weakening']);
});

test('done: pick, build and a clean review that covers the FR', () => {
  assert.deepEqual(readStatus('pick', { status: 'done', id: '0003', reason: 'smallest first' }), {
    ok: true,
    status: { status: 'done', done: { id: '0003', reason: 'smallest first' } },
  });
  assert.equal(readStatus('build', { status: 'done', summary: 'slugify with tests' }).ok, true);
  const r = readStatus('review', review, { requirements: ['1', '2'], tests: ['T1'] });
  assert.ok(r.ok);
  if (r.ok && r.status.status === 'done') assert.equal(r.status.done.triaged[0]?.frReference, 'T2');
});

test('question and stop: only with their status; stops 7, 9 and 11 are the core\'s', () => {
  assert.equal(readStatus('build', { status: 'question', question: { text: 'Default length?', context: 'T3', options: ['40', '80'] } }).ok, true);
  assert.equal(readStatus('build', { status: 'stop', stop: { condition: 'fr-2', evidence: 'x', needed: 'y' } }).ok, true);
  const bad = (value: unknown) => {
    const r = readStatus('build', value);
    return r.ok ? [] : r.problems;
  };
  assert.match(bad({ status: 'done', summary: 's', question: { text: 'q', context: '', options: [] } }).join(), /question goes with status question/);
  assert.match(bad({ status: 'question' }).join(), /question needs text/);
  assert.match(bad({ status: 'stop', stop: { condition: '7', evidence: 'x', needed: 'y' } }).join(), /condition 7 is found by the core/);
  assert.match(bad({ status: 'stop', stop: { condition: '9', evidence: 'x', needed: 'y' } }).join(), /condition 9 is found by the core/);
  assert.match(bad({ status: 'stop', stop: { condition: '12', evidence: 'x', needed: 'y' } }).join(), /unknown stop condition/);
  assert.match(bad(undefined).join(), /without a status/);
  assert.match(bad({ status: 'finished' }).join(), /done, question or stop/);
  assert.match(bad({ status: 'done' }).join(), /summary is missing/);
  assert.match((readStatus('pick', { status: 'done', id: 3, reason: 'x' }) as { problems: string[] }).problems.join(), /FR ID/);
});

test('review: clean must match the findings, and a clean review covers every requirement and Tn', () => {
  const problems = (value: unknown, expect: { requirements: string[]; tests: string[] } = { requirements: ['1', '2'], tests: ['T1'] }) => {
    const r = readStatus('review', value, expect);
    return r.ok ? '' : r.problems.join('\n');
  };
  assert.match(problems({ ...review, findings: [{ level: 'fix', source: 'tests', where: 'x', text: 'T1 missing' }] }), /clean, yet a finding needs a fix/);
  assert.match(problems({ ...review, weakening: [{ hit: 'h', justified: false, reason: 'r' }] }), /clean, yet a finding needs a fix/);
  assert.match(problems({ ...review, clean: false }), /not clean, yet no finding/);
  assert.match(problems({ ...review, findings: [{ level: 'later', source: 's', where: 'w', text: 't' }] }), /level \(fix, polish, note\)/);
  // polish is form only: a clean review may carry it, and it alone never makes a review unclean.
  assert.equal(problems({ ...review, findings: [{ level: 'polish', source: 'code-review', where: 'README.md:3', text: 'a missing space in a table' }] }), '');
  assert.match(problems({ ...review, clean: false, findings: [{ level: 'polish', source: 'code-review', where: 'README.md:3', text: 'a missing space' }] }), /not clean, yet no finding/);
  assert.match(problems(review, { requirements: ['1', '2', '3'], tests: ['T1', 'T2'] }), /without evidence for requirement 3, T2/);
  assert.match(problems({ ...review, title: '' }), /title is missing/);
  // A review with findings need not cover everything: the fix round comes first.
  assert.equal(problems({ ...review, clean: false, evidence: [], findings: [{ level: 'fix', source: 'security-review', where: 'x', text: 'y' }] }), '');
});
