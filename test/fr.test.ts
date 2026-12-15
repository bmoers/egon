import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterMergeChecklist, checkFr, readFr, sectionText, type Fr } from '../core/fr.ts';
import { parseProfile, type Profile } from '../core/profile.ts';
import { buildFrSet } from '../core/store.ts';
import { frText, profileText, VALID_BODY } from './helpers/fr.ts';

const profile: Profile = parseProfile(
  profileText('sessions:\n  build_allowed:\n    model: [fable]\n    effort: [xhigh]'),
);

function read(text: string, path = 'docs/features/ready/0001-a-small-feature.md') {
  return readFr(path, Buffer.from(text), 'docs/features');
}

function problemsOf(text: string, path?: string): string[] {
  const { fr, problems } = read(text, path);
  return [...problems, ...(fr ? checkFr(fr, profile) : [])];
}

function only(problems: string[], pattern: RegExp): void {
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0] ?? '', pattern);
}

test('a valid FR in ready/ has no problems', () => {
  const { fr, problems } = read(frText());
  assert.deepEqual(problems, []);
  assert.ok(fr);
  assert.deepEqual(checkFr(fr, profile), []);
  assert.equal(fr.id, '0001');
  assert.equal(fr.status, 'ready');
  assert.deepEqual(fr.meta.touches, ['src/', 'README.md']);
  assert.equal(fr.meta.hasNewDependencies, false);
});

test('headings inside code fences and ### headings are not sections', () => {
  const { fr } = read(frText());
  assert.ok(fr);
  assert.deepEqual(
    fr.sections.map((s) => s.title),
    [
      'Goal',
      'Context',
      'Scope',
      'Out of scope',
      'Acceptance requirements',
      'Test requirements',
      'Stop conditions',
      'Owner checklist',
    ],
  );
  assert.match(sectionText(fr, 'Scope') ?? '', /## not a section, inside a fence/);
});

test('after the merge, the owner checklist leaves out what it names for before the merge', () => {
  const after = (checklist: string) => {
    const { fr } = read(frText().replace('## Owner checklist\n\nNone.\n', `## Owner checklist\n\n${checklist}\n`));
    assert.ok(fr);
    return afterMergeChecklist(fr);
  };
  assert.equal(
    after(
      [
        '- Before the merge: create the token and put it in the environment',
        '  `production`.',
        '- Approve the pull request: it changes `.github/`.',
        '- After the merge: the first green `main` deploys',
        '  and publishes `v1.0.0`.',
      ].join('\n'),
    ),
    ['- Approve the pull request: it changes `.github/`.', '- After the merge: the first green `main` deploys', '  and publishes `v1.0.0`.'].join('\n'),
    'unmarked items stay: egon cannot tell they are done',
  );
  assert.equal(after('- Before the build: `egon update`.\n- **Before the merge:** read the diff.\n1. before the merge: one more.'), undefined);
  assert.equal(after('Before the merge: read the diff of the pages,\nagainst the list in the PR.'), undefined, 'without a list, one item');
  assert.equal(after('After the merge: protect main.'), 'After the merge: protect main.');
  assert.equal(after('None.'), undefined);
});

test('not an FR file name or folder', () => {
  only(problemsOf(frText(), 'docs/features/ready/1-x.md'), /not an FR file/);
  only(problemsOf(frText(), 'docs/features/later/0001-x.md'), /not an FR file/);
  only(problemsOf(frText(), 'docs/features/ready/sub/x/0001-x.md'), /not an FR file/);
});

test('areas: one level below the status; with areas in the profile, draft/ and ready/ lie in one of them', () => {
  const areas = parseProfile(profileText('areas: [web, api, shared]'));
  const at = (path: string, p: Profile = areas) => {
    const { fr, problems } = read(frText(), path);
    return [...problems, ...(fr ? checkFr(fr, p) : [])];
  };
  const { fr } = read(frText(), 'docs/features/ready/web/0001-a-small-feature.md');
  assert.equal(fr?.area, 'web');
  assert.equal(fr?.status, 'ready');
  assert.equal(read(frText()).fr?.area, undefined);
  assert.deepEqual(at('docs/features/ready/web/0001-a-small-feature.md'), []);
  only(at('docs/features/ready/0001-a-small-feature.md'), /is in no area; with areas in the profile \(web, api, shared\), an FR in draft\/ and ready\/ must be in one of them/);
  only(at('docs/features/draft/billing/0001-a-small-feature.md'), /area 'billing' is not in areas of the profile \(web, api, shared\); add it to areas in \.claude\/egon\.md/);
  only(at('docs/features/ready/web/0001-a-small-feature.md', profile), /is in the area web\/, but the profile sets no areas/);
  // Modules change: done/ and blocked/ keep the area an FR had, listed or not.
  assert.deepEqual(at('docs/features/done/billing/0001-a-small-feature.md'), []);
  assert.deepEqual(at('docs/features/done/web/0001-a-small-feature.md', profile), []);
  only(at('docs/features/ready/Web_App/0001-a-small-feature.md'), /not an FR file \(expected docs\/features\/<status>\/\[<area>\/\]NNNN-title\.md\)/);
});

test('an ID is unique across areas too: fr/<id>, the run state and depends_on know no area', () => {
  const areas = parseProfile(profileText('areas: [web, api]'));
  const files = new Map([
    ['docs/features/ready/web/0001-a-small-feature.md', Buffer.from(frText())],
    ['docs/features/ready/api/0001-a-small-feature.md', Buffer.from(frText())],
  ]);
  const set = buildFrSet(files, areas);
  assert.match(set.problems.get('docs/features/ready/web/0001-a-small-feature.md')?.join('\n') ?? '', /ID 0001 is also used by docs\/features\/ready\/api\/0001-a-small-feature\.md/);
});

test('the id must match the file name and IDs are strings', () => {
  only(problemsOf(frText({ id: '1' })), /id '1' does not match the number in the file name \(0001\)/);
});

test('IDs must be quoted; unquoted ones are refused with a hint, never converted', () => {
  only(problemsOf(frText({ rawFrontmatter: 'id: 0001\ntitle: x\norigin: owner\ndepends_on: []\ntouches: [a]\nnew_dependencies: {}' })), /id 0001 must be in quotes \("0001"\): unquoted, YAML reads it as a number/);
  only(problemsOf(frText({ dependsOn: '["0002", 0010]' })), /depends_on\[1\] 0010 must be in quotes/);
  only(problemsOf(frText({ dependsOn: "\n  - '0002'\n  - 0003" })), /depends_on\[1\] 0003 must be in quotes/);
  const agent = frText({ rawFrontmatter: 'id: "0001"\ntitle: x\norigin: agent\ncaused_by: 0002\ndepends_on: []\ntouches: [a]\nnew_dependencies: {}' });
  only(problemsOf(agent, 'docs/features/draft/0001-x.md'), /caused_by 0002 must be in quotes/);
});

test('missing and unknown frontmatter keys', () => {
  const problems = problemsOf(
    frText({ rawFrontmatter: 'id: "0001"\ntitle: x\norigin: owner\ntouches: [a]\nnew_dependencies: {}\npriority: high' }),
  );
  assert.ok(problems.some((p) => /depends_on is missing/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /priority is not a known key/.test(p)), problems.join('\n'));
});

test('touches: the syntax of ADR-003', () => {
  for (const [entry, why] of [
    ['repository root', /./],
    ['/abs', /starts with \//],
    ['a/../b', /contains \.\./],
    ['a\\\\b', /backslash/],
    ['src/*.ts', /wildcard/],
    ['"a//b"', /empty segment/],
    ['./a', /\. segment/],
    ['""', /is empty/],
  ] as const) {
    const problems = problemsOf(frText({ touches: `[${entry}]` }));
    if (entry === 'repository root') {
      // A plain path with a space is valid syntax; it just never matches anything real.
      assert.deepEqual(problems, []);
      continue;
    }
    assert.equal(problems.length, 1, `${entry}: ${problems.join('\n')}`);
    assert.match(problems[0] ?? '', why, entry);
  }
});

test('touches: agent configuration is refused, at any depth and in any case', () => {
  for (const entry of ['.claude/', '.claude/egon.md', 'CLAUDE.md', 'AGENTS.md', '.mcp.json', 'packages/x/claude.md', 'tools/.Claude/']) {
    only(problemsOf(frText({ touches: `[${entry}]` })), /agent configuration, which only a human changes/);
  }
});

test('an empty touches list is a problem', () => {
  only(problemsOf(frText({ touches: '[]' })), /touches is empty/);
});

test('depends_on must be four-digit IDs and not the FR itself', () => {
  only(problemsOf(frText({ dependsOn: '[1]' })), /entry '1' is not a four-digit ID/);
  only(problemsOf(frText({ dependsOn: '["0001"]' })), /names the FR itself/);
});

test('origin: agent needs caused_by and is not taken before ADR-009', () => {
  const text = frText({ rawFrontmatter: 'id: "0001"\ntitle: x\norigin: agent\ndepends_on: []\ntouches: [a]\nnew_dependencies: {}' });
  const problems = problemsOf(text);
  assert.ok(problems.some((p) => /caused_by is required/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /ADR-009/.test(p)), problems.join('\n'));
});

test('sections: missing, unknown, twice and out of order', () => {
  only(problemsOf(frText({ body: VALID_BODY.replace('## Owner checklist\n\nNone.\n', '') })), /'## Owner checklist' is missing/);
  only(problemsOf(frText({ append: '\n## Notes\n\nx\n' })), /unknown section '## Notes'/);
  only(problemsOf(frText({ append: '\n## Goal\n\nx\n' })), /'## Goal' appears twice/);
  const swapped = VALID_BODY.replace('## Goal\n\nDo the thing.\n\n## Context\n\nWhy.\n', '## Context\n\nWhy.\n\n## Goal\n\nDo the thing.\n');
  only(problemsOf(frText({ body: swapped })), /'## Goal' is out of order/);
});

test('an unclosed code fence is a problem', () => {
  const problems = problemsOf(frText({ append: '\n```\nopen\n' }));
  assert.ok(problems.some((p) => /code fence is not closed/.test(p)), problems.join('\n'));
});

test('acceptance requirements must be numbered 1..N without gaps', () => {
  const body = VALID_BODY.replace('2. The pull request', '3. The pull request');
  only(problemsOf(frText({ body })), /numbered 1\.\.N without gaps, found 1, 3/);
});

test('test requirements: T1..Tn from headings or list items, without gaps', () => {
  const asList = VALID_BODY.replace('### T1. Works', '- **T1** works').replace('### T2. Edge', '- T2: edge');
  assert.deepEqual(problemsOf(frText({ body: asList })), []);
  const gap = VALID_BODY.replace('### T2. Edge', '### T3. Edge');
  only(problemsOf(frText({ body: gap })), /T1\.\.Tn without gaps, found T1, T3/);
});

test('ready/ refuses sections written by people in review or by the core', () => {
  only(problemsOf(frText({ append: '\n## Review record\n\nx\n' })), /must be removed before the FR moves to ready/);
  only(problemsOf(frText({ append: '\n## Implementation notes\n\nx\n' })), /written only by the core/);
  only(problemsOf(frText({ append: '\n## Blocked\n\nx\n' })), /written only by the core; remove it/);
});

test('blocked/ needs a Blocked section; done/ may have implementation notes', () => {
  only(problemsOf(frText(), 'docs/features/blocked/0001-x.md'), /needs a '## Blocked' section/);
  assert.deepEqual(problemsOf(frText({ append: '\n## Blocked\n\nWhy.\n' }), 'docs/features/blocked/0001-x.md'), []);
  assert.deepEqual(problemsOf(frText({ append: '\n## Implementation notes\n\nx\n' }), 'docs/features/done/0001-x.md'), []);
});

test('draft/ may still have its review record', () => {
  assert.deepEqual(problemsOf(frText({ append: '\n## Review record\n\nx\n' }), 'docs/features/draft/0001-x.md'), []);
});

test('build: only values from build_allowed; an FR egon writes within its own limit', () => {
  assert.deepEqual(problemsOf(frText({ frontmatter: 'build: { model: fable, effort: xhigh }' })), []);
  only(problemsOf(frText({ frontmatter: 'build: { model: opus }' })), /build\.model 'opus' is not in sessions\.build_allowed\.model/);
  only(problemsOf(frText({ frontmatter: 'build: { effort: max }' })), /build\.effort 'max' is not in/);
  only(problemsOf(frText({ frontmatter: 'build: { effort: huge }' })), /build\.effort must be one of/);
  // egon's own FR (ADR-009) may choose too, within build_allowed_by_agent, by default build_allowed's.
  const agent = (build: string) => frText({ rawFrontmatter: `id: "0001"\ntitle: x\norigin: agent\ncaused_by: "0002"\ndepends_on: []\ntouches: [a]\nnew_dependencies: {}\nbuild: ${build}` });
  assert.deepEqual(problemsOf(agent('{ effort: xhigh }'), 'docs/features/draft/0001-x.md'), []);
  only(problemsOf(agent('{ effort: max }'), 'docs/features/draft/0001-x.md'), /build\.effort 'max' is not in sessions\.build_allowed_by_agent\.effort of the profile \(or build_allowed's, where it has none\)/);
});

test('build.model is a model name whatever the limit: nothing that claude would read as a flag', () => {
  const free = parseProfile(profileText('commands:\n  verify: "true"'));
  for (const model of ['--dangerously-skip-permissions', '-p', 'opus --settings /tmp/x', 'opus;rm', '']) {
    const read = readFr('docs/features/ready/0001-a-small-feature.md', Buffer.from(frText({ frontmatter: `build: { model: ${JSON.stringify(model)} }` })), 'docs/features');
    const problems = [...read.problems, ...(read.fr ? checkFr(read.fr, free) : [])];
    assert.ok(problems.some((p) => /build\.model/.test(p)), `${model}: ${problems.join('; ')}`);
  }
  for (const model of ['opus', 'claude-opus-5-5', 'claude-sonnet-5-5[1m]']) {
    const read = readFr('docs/features/ready/0001-a-small-feature.md', Buffer.from(frText({ frontmatter: `build: { model: ${JSON.stringify(model)} }` })), 'docs/features');
    assert.deepEqual([...read.problems, ...(read.fr ? checkFr(read.fr, free) : [])], [], model);
  }
});

test("build: without a list with values an FR chooses freely; egon's own FRs have a limit of their own", () => {
  const fr = read(frText({ frontmatter: 'build: { model: opus, effort: max }' })).fr;
  assert.ok(fr);
  for (const text of ['commands:\n  verify: "true"', 'sessions:\n  build_allowed:\n    model: []\n    effort: []', 'sessions:\n  build_allowed:\n    model:\n    effort:']) {
    assert.deepEqual(checkFr(fr, parseProfile(profileText(text))), [], text);
  }
  // A team keeps egon narrower than people: its own list, the rest from build_allowed.
  const team = parseProfile(profileText('sessions:\n  build_allowed:\n    model: [sonnet, opus]\n    effort: [medium, high, max]\n  build_allowed_by_agent:\n    model: [sonnet]'));
  assert.deepEqual(team.sessions.buildAllowedByAgent, { model: ['sonnet'], effort: ['medium', 'high', 'max'] });
  assert.deepEqual(checkFr(fr, team), []);
  const agent = read(frText({ rawFrontmatter: 'id: "0001"\ntitle: x\norigin: agent\ncaused_by: "0002"\ndepends_on: []\ntouches: [a]\nnew_dependencies: {}\nbuild: { model: opus, effort: max }' }), 'docs/features/draft/0001-x.md').fr;
  assert.ok(agent);
  assert.deepEqual(checkFr(agent, team).map((p) => p.replace(/^[^:]*: /, '')), ["build.model 'opus' is not in sessions.build_allowed_by_agent.model of the profile (or build_allowed's, where it has none)"]);
});

// FR 0017 R6, FR 0018 R1
test('design: true or left out, only with paths.design on and the stage local; the screens are checked with the design files (store.ts)', () => {
  only(problemsOf(frText({ frontmatter: 'design: [DS-001]' })), /design must be true, or left out \(ADR-007 §2\.3\)/);
  const fr = read(frText({ frontmatter: 'design: true' })).fr;
  assert.ok(fr);
  const local = 'test_env: [local]\ncommands:\n  up: "true"\n  uat: "true"';
  const reasons = (profile: string) => checkFr(fr, parseProfile(profileText(profile))).map((p) => p.replace(/^[^:]*: /, ''));
  assert.deepEqual(reasons(local), []);
  assert.deepEqual(reasons(`${local}\npaths:\n  design: off`), ['design: true needs paths.design, which is off in the profile']);
  assert.deepEqual(reasons(''), ["design: true needs the stage local in test_env, where uat saves the build's images (ADR-007 §2.4)"]);
});

test('new_dependencies in the shape a client project uses', () => {
  const empty = frText({ rawFrontmatter: 'id: "0001"\ntitle: x\norigin: owner\ndepends_on: []\ntouches: [a]\nnew_dependencies:\n  npm: []\n  binaries: []\n  github_actions: []' });
  const some = frText({ rawFrontmatter: 'id: "0001"\ntitle: x\norigin: owner\ndepends_on: []\ntouches: [a]\nnew_dependencies:\n  npm:\n    - yaml@2.9.1\n  binaries: []' });
  assert.equal(read(empty).fr?.meta.hasNewDependencies, false);
  assert.equal(read(some).fr?.meta.hasNewDependencies, true);
});

test('CRLF line endings and a missing frontmatter are problems, not crashes', () => {
  only(problemsOf(frText().replaceAll('\n', '\r\n')), /LF, not CRLF/);
  only(problemsOf('# no frontmatter\n'), /must start with a --- line/);
  only(problemsOf('---\nid: [\n---\n'), /0001-a-small-feature\.md:\d+:\d+: /);
});

test('the bytes of the file are kept as read', () => {
  const text = frText();
  const fr = read(text).fr as Fr;
  assert.ok(fr.bytes.equals(Buffer.from(text)));
});
