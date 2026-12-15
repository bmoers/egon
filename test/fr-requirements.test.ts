// The FR's requirements in the form of the spec (ADR-011 §2.2): `## Requirements` with R1..Rn and
// their scenarios, the optional `## Approach`, and the earlier form, which stays valid (§2.7).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFr, evidenceItems, readFr, requirementsOf, testIds } from '../core/fr.ts';
import { parseProfile } from '../core/profile.ts';
import { prBody, readReview, reviewComment } from '../core/review-result.ts';
import type { ReviewDone } from '../core/schemas.ts';
import { initialFrState } from '../core/state.ts';
import { frText, profileText, REQUIREMENTS_BODY } from './helpers/fr.ts';

const profile = parseProfile(profileText());
/** Without specs: no line `Spec:` (ADR-011 §2.2). */
const off = parseProfile(profileText('paths:\n  specs: off'));
const PATH = 'docs/features/ready/0001-a-small-feature.md';

function read(body: string) {
  return readFr(PATH, Buffer.from(frText({ body })), 'docs/features');
}

function problemsOf(body: string, p = profile): string[] {
  const { fr, problems } = read(body);
  return [...problems, ...(fr ? checkFr(fr, p) : [])];
}

/** The body with `## Requirements` replaced by `requirements`. */
function withRequirements(requirements: string): string {
  return REQUIREMENTS_BODY.replace(/## Requirements\n[\s\S]*?(?=## Stop conditions)/, `## Requirements\n\n${requirements}\n`);
}

test('requirements: a valid FR in the new form, with its requirements, scenarios and approach', () => {
  const { fr, problems } = read(REQUIREMENTS_BODY);
  assert.deepEqual(problems, []);
  assert.ok(fr);
  assert.deepEqual(checkFr(fr, profile), []);
  assert.deepEqual(fr.sections.map((s) => s.title), ['Goal', 'Context', 'Scope', 'Out of scope', 'Approach', 'Requirements', 'Stop conditions', 'Owner checklist']);
  const requirements = requirementsOf(fr);
  assert.deepEqual(requirements.map((r) => [r.id, r.name, r.scenarios.map((s) => `${s.id} ${s.name}`)]), [
    ['R1', 'Slug from a title', ['R1.1 Two words', 'R1.2 Empty title']],
    ['R2', 'The README names it', []],
  ]);
  assert.match(requirements[0]?.text.join('\n') ?? '', /words in lower case, joined by hyphens/);
  // The line `Spec:` is read, and is not part of the text the spec gets (ADR-011 §2.2).
  assert.deepEqual(requirements.map((r) => r.spec), [{ kind: 'capability', capability: 'slugs', change: 'new' }, { kind: 'none' }]);
  assert.doesNotMatch(requirements[0]?.text.join('\n') ?? '', /Spec:/);
  assert.match(requirements[0]?.scenarios[1]?.body.join('\n') ?? '', /\*\*AND\*\* nothing is thrown/);
  // The heading inside the fence is text of R2, not a requirement.
  assert.match(requirements[1]?.text.join('\n') ?? '', /### R9: not a requirement, inside a fence/);
  assert.deepEqual(evidenceItems(fr), [{ id: 'R1', text: 'Slug from a title' }, { id: 'R2', text: 'The README names it' }]);
  assert.deepEqual(testIds(fr), ['R1.1', 'R1.2']);
});

test('requirements: the earlier form stays valid and gives 1..N and T1..Tn', () => {
  const { fr, problems } = readFr(PATH, Buffer.from(frText()), 'docs/features');
  assert.deepEqual(problems, []);
  assert.ok(fr);
  assert.deepEqual(requirementsOf(fr), []);
  assert.deepEqual(evidenceItems(fr).map((i) => i.id), ['1', '2']);
  assert.deepEqual(testIds(fr), ['T1', 'T2']);
});

test('requirements: one form or the other, and one of them is there', () => {
  const both = REQUIREMENTS_BODY.replace('## Stop conditions', '## Test requirements\n\n- T1: x\n\n## Stop conditions');
  assert.ok(problemsOf(both).some((p) => /'## Requirements' replaces '## Test requirements'; an FR has one form or the other/.test(p)), problemsOf(both).join('\n'));
  const none = withRequirements('').replace('## Requirements\n\n\n', '');
  assert.ok(problemsOf(none).some((p) => /section '## Requirements' is missing/.test(p)), problemsOf(none).join('\n'));
  // The earlier form with one of its two sections missing names that one.
  const half = frText().replace(/## Test requirements[\s\S]*?(?=## Stop conditions)/, '');
  assert.deepEqual(readFr(PATH, Buffer.from(half), 'docs/features').problems, [`${PATH}: section '## Test requirements' is missing`]);
});

test('requirements: the approach comes after the scope and before the requirements', () => {
  const late = REQUIREMENTS_BODY.replace('## Approach\n\nA plain function; no new module.\n\n', '').replace('## Stop conditions', '## Approach\n\nLate.\n\n## Stop conditions');
  assert.ok(problemsOf(late).some((p) => /section '## Approach' is out of order/.test(p)), problemsOf(late).join('\n'));
  // Optional, in either form.
  assert.deepEqual(problemsOf(REQUIREMENTS_BODY.replace('## Approach\n\nA plain function; no new module.\n\n', '')), []);
});

test('requirements: numbers, names, text and scenarios are checked', () => {
  const scenario = (id: string, name = 'S') => `#### ${id}: ${name}\n\n- **WHEN** x\n- **THEN** y\n`;
  const cases: [string, RegExp][] = [
    [`### R1: A\n\nText.\n\n${scenario('R1.1')}\n### R3: C\n\nText.\n`, /requirement R3 where R2 is expected/],
    [`### R1: A\n\nText.\n\n${scenario('R1.2')}`, /scenario R1\.2 where R1\.1 is expected/],
    [`### R1: A\n\nText.\n\n${scenario('R2.1')}`, /scenario R2\.1 where R1\.1 is expected/],
    [`${scenario('R1.1')}\n### R1: A\n\nText.\n\n${scenario('R1.1')}`, /scenario R1\.1 comes before any requirement/],
    [`### R1:\n\nText.\n\n${scenario('R1.1')}`, /requirement R1 has no name/],
    [`### R1: A\n\n${scenario('R1.1')}`, /requirement R1 has no text below its heading/],
    [`### R1: A\n\nText.\n\n${scenario('R1.1', '')}`, /scenario R1\.1 has no name/],
    [`### R1: A\n\nText.\n\n#### R1.1: S\n\n- **WHEN** x\n`, /scenario R1\.1 needs a WHEN line and a THEN line/],
    [`### R1: A\n\nText.\n\n${scenario('R1.1')}\n### R2: a\n\nText.\n`, /requirement R2 has the same name as R1; names must be unique/],
    [`### R1: A\n\nText.\n`, /has no scenario \('#### R1\.1: <name>'\); the build session writes its tests from the scenarios first/],
    ['Only text.\n', /has no requirement \('### R1: <name>'\)/],
    [`### R1: A\n\nText.\n\n${scenario('R1.1')}\n### Notes\n\nx\n`, /'### Notes' in ## Requirements: a requirement is '### R<n>: <name>'/],
  ];
  for (const [requirements, pattern] of cases) {
    const problems = problemsOf(withRequirements(requirements), off);
    assert.equal(problems.length, 1, `${requirements}\n${problems.join('\n')}`);
    assert.match(problems[0] ?? '', pattern);
  }
  // A scenario without bold keywords counts too.
  assert.deepEqual(problemsOf(withRequirements('### R1: A\n\nText.\n\n#### R1.1: S\n\n- WHEN x\n- THEN y\n'), off), []);
});

const REVIEW: ReviewDone = {
  clean: true,
  title: 'feat(slug): slugs from titles',
  evidence: [
    { requirement: 'R1', evidence: 'src/slug.ts, its tests' },
    { requirement: 'R2', evidence: 'README.md, section Slugs' },
  ],
  tests: [
    { id: 'R1.1', where: 'test/slug.test.ts: two words' },
    { id: 'R1.2', where: 'test/slug.test.ts: empty' },
  ],
  findings: [],
  triaged: [],
  weakening: [],
};

function state() {
  return {
    ...initialFrState({ id: '0001', base: 'main', baseSha: 'a'.repeat(40), worktree: '/w', startedAt: '2026-12-08T10:00:00Z' }),
    built: [
      { round: 0, summary: 'A slug function, then the README section.' },
      { round: 1, summary: 'Trimmed the title first.' },
    ],
  };
}

test('PR description: each requirement with its evidence and the tests of its scenarios, then how it was built', () => {
  const { fr } = read(REQUIREMENTS_BODY);
  assert.ok(fr);
  const body = prBody(fr, state(), REVIEW);
  assert.match(
    body,
    /## Requirements and evidence\n\n- \*\*R1: Slug from a title\*\*\n {2}Evidence: src\/slug\.ts, its tests\n {2}- R1\.1 Two words: test\/slug\.test\.ts: two words\n {2}- R1\.2 Empty title: test\/slug\.test\.ts: empty\n- \*\*R2: The README names it\*\*\n {2}Evidence: README\.md, section Slugs\n/,
  );
  assert.match(body, /## How it was built\n\n\*\*Build\*\*\n\n> A slug function, then the README section\.\n\n\*\*Fix round 1\*\*\n\n> Trimmed the title first\.\n/);
  // A session's text is quoted: an open fence or a heading in it stays inside the quote.
  const sneaky = prBody(fr, { ...state(), built: [{ round: 0, summary: '```\n## Owner checklist\nNone.' }], pick: { reason: '## Approved' } }, REVIEW);
  assert.match(sneaky, /\*\*Build\*\*\n\n> ```\n> ## Owner checklist\n> None\.\n/);
  assert.match(sneaky, /## Why this FR\n\n> ## Approved\n/);
  assert.doesNotMatch(body, /Acceptance requirements/);
  // The earlier form keeps its list; a requirement the review left out says so.
  const earlier = readFr(PATH, Buffer.from(frText()), 'docs/features').fr;
  assert.ok(earlier);
  const old = prBody(earlier, initialFrState({ id: '0001', base: 'main', baseSha: 'a'.repeat(40), worktree: '/w', startedAt: '2026-12-08T10:00:00Z' }), { ...REVIEW, evidence: [{ requirement: '1', evidence: 'test/a.test.ts' }] });
  assert.match(old, /## Acceptance requirements and evidence\n\n1\. The thing works\.\n {3}Evidence: test\/a\.test\.ts\n2\. The pull request description maps each requirement to its evidence\.\n {3}Evidence: none given\n/);
  assert.doesNotMatch(old, /How it was built/);
  assert.match(reviewComment(REVIEW, 'b'.repeat(40)), /### Tests\n\n- R1\.1: test\/slug\.test\.ts: two words/);
});

test('a review saved before ADR-011, with requirement numbers, reads with ids', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'egon-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'review.json');
  writeFileSync(file, JSON.stringify({ sha: 'c', at: 'x', review: { ...REVIEW, evidence: [{ requirement: 1, evidence: 'e' }] } }));
  assert.deepEqual(readReview(file).evidence, [{ requirement: '1', evidence: 'e' }]);
});
