// Specs (ADR-011): one per capability under paths.specs, read and written by the core; the line
// `Spec:` of each requirement, checked against the profile and the base; finalize applies the
// FR's requirements word for word and writes the index; the scope check leaves them to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyFr } from '../core/checks/verify.ts';
import { checkFr, newSpecsOf, readFr, requirementsOf } from '../core/fr.ts';
import { parseProfile } from '../core/profile.ts';
import { applyEdits, parseSpec, renderIndex, specEdits, startedByLine, trimBlank } from '../core/specs.ts';
import { finalize } from '../core/steps/finalize.ts';
import { SpecsNotApplied } from '../core/steps/specs.ts';
import { buildFrSet } from '../core/store.ts';
import { frText, profileText, REQUIREMENTS_BODY } from './helpers/fr.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';
import { makeWorld } from './helpers/run-world.ts';

const AUTH = `# User auth

## Purpose

Who may use the system, and how they prove it.

## Requirements

### Requirement: Login

A user logs in with a password.

#### Scenario: Right password

- **WHEN** a user gives the right password
- **THEN** they are logged in

### Requirement: Logout

A user logs out.

## Notes

Kept as it is.
`;

const profile = parseProfile(profileText());

/** An FR whose ## Requirements is `requirements`, with `newSpecs` as its ## New specs. */
function fr(requirements: string, options: { id?: string; status?: string; dependsOn?: string; touches?: string; newSpecs?: string } = {}) {
  const id = options.id ?? '0001';
  const newSpecs = options.newSpecs === undefined ? '' : `## New specs\n\n${options.newSpecs}\n\n`;
  const body = REQUIREMENTS_BODY.replace(/## Requirements\n[\s\S]*?(?=## Stop conditions)/, `${newSpecs}## Requirements\n\n${requirements}\n`);
  const text = frText({ id, body, ...(options.dependsOn ? { dependsOn: options.dependsOn } : {}), ...(options.touches ? { touches: options.touches } : {}) });
  return { path: `docs/features/${options.status ?? 'ready'}/${id}-a-small-feature.md`, text };
}

const req = (n: number, name: string, spec: string, scenario = true) =>
  `### R${n}: ${name}\n\nSpec: ${spec}\n\nText of ${name}.\n${scenario ? `\n#### R${n}.1: Case\n\n- **WHEN** x\n- **THEN** y\n` : ''}`;

test('a spec reads: title, a line "Started by", purpose, requirements, and what follows kept', () => {
  const { doc, problems } = parseSpec(AUTH, 'docs/specs/identity/user-auth/spec.md');
  assert.deepEqual(problems, []);
  assert.equal(doc?.title, 'User auth');
  assert.deepEqual(doc?.purpose, ['Who may use the system, and how they prove it.']);
  assert.deepEqual(doc?.requirements.map((r) => r.name), ['Login', 'Logout']);
  assert.deepEqual(doc?.tail, ['## Notes', '', 'Kept as it is.']);
  const started = AUTH.replace('# User auth\n', `# User auth\n\n${startedByLine('0042')}\n`);
  assert.equal(parseSpec(started, 'x').doc?.startedBy, '> Started by FR 0042. Run /egon:specs to complete this spec with what was there before.');
  // The plain line of v0.23.0 and v0.24.0 still counts (Boris, 2026-12-08).
  const earlier = AUTH.replace('# User auth\n', '# User auth\n\nStarted by FR 0042: describes what FRs added since; /egon:specs completes what was there before.\n');
  assert.match(parseSpec(earlier, 'x').doc?.startedBy ?? '', /^Started by FR 0042: /);
  assert.match(renderIndex(new Map([['identity/user-auth', earlier]])), /Not complete yet \(started by FR 0042\)\./);
  const bad = (text: string) => parseSpec(text, 's.md').problems.join('\n');
  assert.match(bad('No title\n'), /starts with its title/);
  assert.match(bad('# T\n\n## Requirements\n'), /'## Requirements' comes after '## Purpose'/);
  assert.match(bad('# T\n\n## Purpose\n\nP.\n'), /'## Requirements' is missing/);
  assert.match(bad('# T\n\n## Purpose\n\nP.\n\n## Requirements\n\n### Requirement:\n'), /has no name/);
  assert.match(bad(`${AUTH}`.replace('### Requirement: Logout', '### Requirement: login')), /'login' is there twice/);
  assert.match(bad('# T\n\n## Purpose\n\nP.\n\n## Requirements\n\n### Something\n'), /a requirement is '### Requirement: <name>'/);
});

test('the FR applies to the specs: new, added, changed, removed; a spec without requirements goes', () => {
  const read = readFr(fr([req(1, 'Login', 'identity/user-auth, changed'), req(2, 'Logout', 'identity/user-auth, removed', false), req(3, 'Limit', 'rate-limiting, new'), req(4, 'Purge', 'jobs, added')].join('\n')).path, Buffer.from(fr([req(1, 'Login', 'identity/user-auth, changed'), req(2, 'Logout', 'identity/user-auth, removed', false), req(3, 'Limit', 'rate-limiting, new'), req(4, 'Purge', 'jobs, added')].join('\n')).text), 'docs/features');
  assert.deepEqual(read.problems, []);
  const edits = specEdits(requirementsOf(read.fr!));
  const bases = new Map([['identity/user-auth', AUTH], ['rate-limiting', undefined], ['jobs', undefined]]);
  const purposes = new Map([['rate-limiting', ['', 'Clients cannot flood the API.', '']], ['identity/user-auth', ['Ignored: the spec has its own.']]]);
  const { files, problems } = applyEdits(bases, edits, { id: '0001', purposes }, (c) => `docs/specs/${c}/spec.md`);
  assert.deepEqual(problems, []);
  // A spec that exists keeps its purpose, whatever the FR gives.
  assert.equal(
    files.get('docs/specs/identity/user-auth/spec.md'),
    '# User auth\n\n## Purpose\n\nWho may use the system, and how they prove it.\n\n## Requirements\n\n### Requirement: Login\n\nText of Login.\n\n#### Scenario: Case\n\n- **WHEN** x\n- **THEN** y\n\n## Notes\n\nKept as it is.\n',
  );
  // A new capability: complete from its first FR; its purpose from the FR's ## New specs.
  assert.equal(files.get('docs/specs/rate-limiting/spec.md'), '# Rate limiting\n\n## Purpose\n\nClients cannot flood the API.\n\n## Requirements\n\n### Requirement: Limit\n\nText of Limit.\n\n#### Scenario: Case\n\n- **WHEN** x\n- **THEN** y\n');
  // Added to a capability without a spec: it had behaviour before, so the spec says it is not whole;
  // without a purpose from the FR, OpenSpec's placeholder.
  assert.match(
    files.get('docs/specs/jobs/spec.md') ?? '',
    /^# Jobs\n\n> Started by FR 0001\. Run \/egon:specs to complete this spec with what was there before\.\n\n## Purpose\n\nTBD - created by FR 0001\. Update Purpose after merge\.\n\n## Requirements\n/,
  );
  const gone = applyEdits(new Map([['identity/user-auth', AUTH]]), specEdits(requirementsOf(readFr(fr([req(1, 'Login', 'identity/user-auth, removed', false), req(2, 'Logout', 'identity/user-auth, removed')].join('\n')).path, Buffer.from(fr([req(1, 'Login', 'identity/user-auth, removed', false), req(2, 'Logout', 'identity/user-auth, removed')].join('\n')).text), 'docs/features').fr!)), { id: '0001', purposes: new Map() }, (c) => `docs/specs/${c}/spec.md`);
  assert.deepEqual([...gone.files], [['docs/specs/identity/user-auth/spec.md', null]]);
});

test('what does not fit the specs comes back as problems, and nothing is applied', () => {
  const problems = (requirements: string, bases: Map<string, string | undefined>) => {
    const f = fr(requirements);
    const edits = specEdits(requirementsOf(readFr(f.path, Buffer.from(f.text), 'docs/features').fr!));
    const r = applyEdits(bases, edits, { id: '0001', purposes: new Map() }, (c) => `docs/specs/${c}/spec.md`);
    assert.equal(r.files.size, 0);
    return r.problems.join('\n');
  };
  assert.match(problems(req(1, 'Signup', 'identity/user-auth, changed'), new Map([['identity/user-auth', AUTH]])), /has no requirement 'Signup', so R1 cannot change it/);
  assert.match(problems(req(1, 'Login', 'identity/user-auth, added'), new Map([['identity/user-auth', AUTH]])), /has a requirement 'Login' already/);
  assert.match(problems(req(1, 'Login', 'identity/user-auth, new'), new Map([['identity/user-auth', AUTH]])), /exists already, so 'identity\/user-auth' is not new/);
  assert.match(problems(req(1, 'Login', 'jobs, changed'), new Map([['jobs', undefined]])), /does not exist, so R1 cannot change or remove/);
});

test('the index lists every capability with its purpose, folders under their name, open specs marked', () => {
  const started = AUTH.replace('# User auth\n', `# User auth\n\n${startedByLine('0042')}\n`);
  const index = renderIndex(
    new Map([
      ['rate-limiting', '# Rate limiting\n\n## Purpose\n\nClients cannot\nflood the API.\n\nMore.\n\n## Requirements\n'],
      ['identity/user-auth', started],
      ['identity/roles', '# Roles\n\n## Purpose\n\n## Requirements\n'],
      // The placeholder, and a TODO someone left, count as no purpose, as OpenSpec reads them.
      ['identity/groups', '# Groups\n\n## Purpose\n\nTBD - created by FR 0007. Update Purpose after merge.\n\n## Requirements\n'],
      ['queue', '# Queue\n\n## Purpose\n\nTODO\n\n## Requirements\n'],
    ]),
  );
  assert.equal(
    index,
    [
      '# Specs',
      '',
      'What the system does today, one spec per capability. egon writes this list whenever it',
      'changes a spec; change the specs, never this list.',
      '',
      '- [queue](queue/spec.md): Its purpose is not written yet.',
      '- [rate-limiting](rate-limiting/spec.md): Clients cannot flood the API.',
      '',
      '## identity',
      '',
      '- [groups](identity/groups/spec.md): Its purpose is not written yet.',
      '- [roles](identity/roles/spec.md): Its purpose is not written yet.',
      '- [user-auth](identity/user-auth/spec.md): Who may use the system, and how they prove it. Not complete yet (started by FR 0042).',
      '',
    ].join('\n'),
  );
});

test('the line Spec: against the profile: needed while specs are on, refused while off; areas, new, touches', () => {
  const problems = (text: string, p = profile) => {
    const f = fr(text);
    const read = readFr(f.path, Buffer.from(f.text), 'docs/features');
    return [...read.problems, ...(read.fr ? checkFr(read.fr, p) : [])].join('\n');
  };
  assert.match(problems('### R1: A\n\nText.\n\n#### R1.1: S\n\n- **WHEN** x\n- **THEN** y\n'), /R1 has no line 'Spec:' below its heading/);
  assert.match(problems(req(1, 'A', 'slugs, new'), parseProfile(profileText('paths:\n  specs: off'))), /R1 has a line 'Spec:', but paths.specs is off/);
  assert.match(problems(req(1, 'A', 'Slugs, new')), /capability 'Slugs' is not kebab-case/);
  assert.match(problems(req(1, 'A', 'slugs, made')), /'made' is not one of new, added, changed, removed/);
  assert.match(problems(req(1, 'A', 'slugs')), /is not 'Spec: <capability>, <new\|added\|changed\|removed>' or 'Spec: none'/);
  assert.match(problems('### R1: A\n\nText.\n\nSpec: slugs, new\n\n#### R1.1: S\n\n- **WHEN** x\n- **THEN** y\n'), /the line 'Spec:' of R1 comes first/);
  assert.match(problems(`${req(1, 'A', 'slugs, new')}\n${req(2, 'B', 'slugs, added')}`), /'slugs' is new and added at once/);
  assert.match(problems(req(1, 'A', 'slugs, new'), parseProfile(profileText('areas: [web, api]'))), /capability 'slugs' lies in no area/);
  const touched = fr(req(1, 'A', 'slugs, new'), { touches: '[src/, docs/specs/]' });
  const read = readFr(touched.path, Buffer.from(touched.text), 'docs/features');
  assert.match(checkFr(read.fr!, profile).join('\n'), /touches entry 'docs\/specs\/' covers docs\/specs\/slugs\/spec\.md, which the core writes/);
  // Done FRs are history: written against older specs, never checked again.
  const done = fr('### R1: A\n\nText.\n\n#### R1.1: S\n\n- **WHEN** x\n- **THEN** y\n', { status: 'done' });
  assert.deepEqual(checkFr(readFr(done.path, Buffer.from(done.text), 'docs/features').fr!, profile), []);
});

test('## New specs: one purpose per spec the FR starts, prose below its capability', () => {
  const problems = (requirements: string, newSpecs: string, p = profile) => {
    const f = fr(requirements, { newSpecs });
    const read = readFr(f.path, Buffer.from(f.text), 'docs/features');
    return [...read.problems, ...(read.fr ? checkFr(read.fr, p) : [])].join('\n');
  };
  const both = `${req(1, 'Limit', 'rate-limiting, new')}\n${req(2, 'Purge', 'jobs, added')}`;
  const purposes = '### rate-limiting\n\nClients cannot flood the API.\n\n```text\n## not a heading in a fence\n```\n\n### jobs\n\nWork the system does on its own.';
  assert.equal(problems(both, purposes), '');
  const f = fr(both, { newSpecs: purposes });
  const read = readFr(f.path, Buffer.from(f.text), 'docs/features').fr!;
  assert.deepEqual(newSpecsOf(read).map((s) => [s.capability, trimBlank(s.purpose).join('\n')]), [
    ['rate-limiting', 'Clients cannot flood the API.\n\n```text\n## not a heading in a fence\n```'],
    ['jobs', 'Work the system does on its own.'],
  ]);
  // The format.
  assert.match(problems(both, '### Rate limiting\n\nP.'), /'### Rate limiting' in ## New specs is not a capability/);
  assert.equal(problems(both, '### jobs ###\n\nP.'), '');
  // A typo in the requirements is named once, as such, not as a misplaced ## New specs.
  assert.doesNotMatch(problems('### R 1: A\n\nSpec: jobs, added\n\nText.', '### jobs\n\nP.'), /belongs to an FR with '## Requirements'/);
  assert.match(problems(both, '### jobs\n\nP.\n\n### jobs\n\nQ.'), /'jobs' is in ## New specs twice/);
  assert.match(problems(both, '### jobs\n\n### rate-limiting\n\nP.'), /'jobs' has no purpose below its heading/);
  assert.match(problems(both, 'A word first.\n\n### jobs\n\nP.'), /text before the first '### <capability>' in ## New specs/);
  assert.match(problems(both, '### jobs\n\nP.\n\n#### More\n\nQ.'), /'#### More' in ## New specs: a spec is '### <capability>', and its purpose below it has no headings/);
  // A purpose is for a spec the FR starts: new, or added; never one it only changes.
  assert.match(problems(both, '### slugs\n\nP.'), /'slugs' is in ## New specs, but no requirement says 'Spec: slugs, new' or 'added'/);
  assert.match(problems(req(1, 'Login', 'identity/user-auth, changed'), '### identity/user-auth\n\nP.'), /no requirement says 'Spec: identity\/user-auth, new' or 'added'/);
  assert.match(problems(both, '### jobs\n\nP.', parseProfile(profileText('paths:\n  specs: off'))), /section '## New specs', but paths\.specs is off/);
  // Its place: after ## Approach, before ## Requirements.
  const late = fr(both).text.replace('## Stop conditions', '## New specs\n\n### jobs\n\nP.\n\n## Stop conditions');
  assert.match(readFr(f.path, Buffer.from(late), 'docs/features').problems.join('\n'), /section '## New specs' is out of order/);
});

test('validate: the lines Spec: against the specs on the base, after what depends_on does first', () => {
  const tree = { ref: 'origin/main', files: new Set<string>(), dirs: new Set<string>(), specs: new Map([['identity/user-auth', AUTH]]) };
  const set = (...frs: { path: string; text: string }[]) => buildFrSet(new Map(frs.map((f) => [f.path, Buffer.from(f.text)])), profile, tree).problems;
  const one = (text: string) => [...set(fr(text)).values()].flat().join('\n');
  assert.equal(one(req(1, 'Login', 'identity/user-auth, changed')), '');
  assert.match(one(req(1, 'Login', 'identity/user-auth, new')), /'identity\/user-auth' has a spec on origin\/main already, or gets one from depends_on; it is not new/);
  assert.match(one(req(1, 'Login', 'identity/user-auth, added')), /has the requirement 'Login' already/);
  assert.match(one(req(1, 'Signup', 'identity/user-auth, removed')), /has no requirement 'Signup' on origin\/main, nor from depends_on/);
  // A dependency still to come adds Signup; this FR may change it, and a later one may not add it again.
  const dep = fr(req(1, 'Signup', 'identity/user-auth, added'), { id: '0002' });
  const later = fr(req(1, 'Signup', 'identity/user-auth, changed'), { id: '0003', dependsOn: '["0002"]' });
  assert.deepEqual([...set(dep, later).values()].flat(), []);
  const twice = fr(req(1, 'Signup', 'identity/user-auth, added'), { id: '0003', dependsOn: '["0002"]' });
  assert.match([...set(dep, twice).values()].flat().join('\n'), /has the requirement 'Signup' already/);
  // A purpose in ## New specs only for a spec the FR starts: not one on the base, nor one a dependency starts.
  const purpose = (requirements: string, newSpecs: string, options: { id?: string; dependsOn?: string } = {}) => fr(requirements, { newSpecs, ...options });
  assert.deepEqual([...set(purpose(req(1, 'Purge', 'jobs, added'), '### jobs\n\nP.')).values()].flat(), []);
  assert.match(
    [...set(purpose(req(1, 'Signup', 'identity/user-auth, added'), '### identity/user-auth\n\nP.')).values()].flat().join('\n'),
    /'identity\/user-auth' has a spec on origin\/main already, or gets one from depends_on; its purpose is that spec's, so leave it out of ## New specs/,
  );
  const starts = fr(req(1, 'Purge', 'jobs, new'), { id: '0002' });
  const after = purpose(req(1, 'Weekly', 'jobs, added'), '### jobs\n\nP.', { id: '0003', dependsOn: '["0002"]' });
  assert.match([...set(starts, after).values()].flat().join('\n'), /'jobs' has a spec on origin\/main already, or gets one from depends_on/);
});

const SPEC_PROFILE = profileText('commands:\n  verify: test -f src/a.ts');

async function builtWith(t: Parameters<typeof makeFrWorktree>[0], requirements: string, files: Record<string, string> = {}, newSpecs?: string) {
  const f = fr(requirements, newSpecs === undefined ? {} : { newSpecs });
  const w = await makeFrWorktree(t, { state: true, profile: SPEC_PROFILE, fr: f.text, files });
  w.write({ 'src/a.test.ts': 'x\n' });
  await w.commit('test: add tests');
  w.write({ 'src/a.ts': 'export const a = 1;\n' });
  await w.commit('feat: add a');
  await verifyFr(w.ctx, await w.open());
  return w;
}

test('finalize writes the specs and their index in its commit, and the scope check accepts them', async (t) => {
  const w = await builtWith(
    t,
    [req(1, 'Login', 'identity/user-auth, changed'), req(2, 'Limit', 'rate-limiting, new'), req(3, 'Docs', 'none')].join('\n'),
    { 'docs/specs/identity/user-auth/spec.md': AUTH },
    '### rate-limiting\n\nClients cannot flood the API.',
  );
  const r = await finalize(w.ctx, await w.open());
  assert.equal(r.committed, true);
  const files = await w.repo.git.out(['show', '--name-status', '--no-renames', '--format=%s', 'HEAD'], { cwd: w.worktree });
  assert.equal(
    files,
    [
      'chore(fr): finalize 0001',
      '',
      'A\tdocs/features/done/0001-a-small-feature.md',
      'D\tdocs/features/ready/0001-a-small-feature.md',
      'A\tdocs/specs/README.md',
      'M\tdocs/specs/identity/user-auth/spec.md',
      'A\tdocs/specs/rate-limiting/spec.md',
    ].join('\n'),
  );
  assert.match(readFileSync(join(w.worktree, 'docs/specs/identity/user-auth/spec.md'), 'utf8'), /### Requirement: Login\n\nText of Login\.\n/);
  // The purpose from the FR's ## New specs, word for word, in the spec and the index; never the goal.
  assert.match(readFileSync(join(w.worktree, 'docs/specs/rate-limiting/spec.md'), 'utf8'), /^# Rate limiting\n\n## Purpose\n\nClients cannot flood the API\.\n\n## Requirements\n/);
  assert.match(readFileSync(join(w.worktree, 'docs/specs/README.md'), 'utf8'), /- \[rate-limiting\]\(rate-limiting\/spec\.md\): Clients cannot flood the API\./);
  assert.deepEqual((await verifyFr(w.ctx, await w.open())).findings, []);
  // Again after a fix round: from the base, so the same specs, nothing applied twice.
  const before = readFileSync(join(w.worktree, 'docs/specs/identity/user-auth/spec.md'), 'utf8');
  w.write({ 'src/a.ts': 'export const a = 2;\n' });
  await w.commit('fix: correct a');
  await verifyFr(w.ctx, await w.open());
  assert.equal((await finalize(w.ctx, await w.open())).committed, false);
  assert.equal(readFileSync(join(w.worktree, 'docs/specs/identity/user-auth/spec.md'), 'utf8'), before);
  assert.equal(await w.repo.git.out(['status', '--porcelain'], { cwd: w.worktree }), '');
});

test('finalize stops before it changes anything when a requirement does not fit the base', async (t) => {
  const w = await builtWith(t, req(1, 'Signup', 'identity/user-auth, changed'), { 'docs/specs/identity/user-auth/spec.md': AUTH });
  const head = await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.worktree });
  await assert.rejects(finalize(w.ctx, await w.open()), (e: unknown) => e instanceof SpecsNotApplied && /has no requirement 'Signup'/.test(e.message));
  assert.equal(await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.worktree }), head);
  assert.equal(await w.repo.git.out(['status', '--porcelain'], { cwd: w.worktree }), '');
});

test('scope: a spec the FR does not name stays outside touches', async (t) => {
  const w = await builtWith(t, req(1, 'Limit', 'rate-limiting, new'), { 'docs/specs/identity/user-auth/spec.md': AUTH });
  w.write({ 'docs/specs/identity/user-auth/spec.md': `${AUTH}\nMore.\n` });
  await w.commit('docs: touch a spec');
  const findings = (await verifyFr(w.ctx, await w.open())).findings.map((f) => f.message).join('\n');
  assert.match(findings, /docs\/specs\/identity\/user-auth\/spec\.md: outside touches/);
});

const JOBS = '# Jobs\n\n## Purpose\n\nWork the system does on its own.\n\n## Requirements\n\n### Requirement: Nightly\n\nA job runs every night.\n';

test('a catch-up whose conflict is only in the specs: the base side holds, finalize applies the FR again, no session', async (t) => {
  const body = REQUIREMENTS_BODY.replace(/## Requirements\n[\s\S]*?(?=## Stop conditions)/, `## Requirements\n\n${req(1, 'Purge', 'jobs, added')}\n`);
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0001-a-small-feature.md': frText({ body }), 'docs/specs/jobs/spec.md': JOBS } });
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  const review = { status: 'done', clean: true, title: 'feat: purge', evidence: [{ requirement: 'R1', evidence: 'src/a.ts' }], tests: [{ id: 'R1.1', where: 'src/a.test.ts' }], findings: [], triaged: [], weakening: [] };
  w.script = async (s) => {
    if (s.kind === 'review') return review;
    await w.build(s.cwd);
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run()).end, 'waiting_approval');
  // Another FR adds a requirement at the same place of the same spec on the base.
  await w.pushToBase({ 'docs/specs/jobs/spec.md': `${JOBS}\n### Requirement: Weekly\n\nA job runs every week.\n` }, 'feat(jobs): weekly');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'APPROVED';
  const r = await w.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(pr.state, 'MERGED');
  // One build, one review: the core settled the specs itself and carried the review over.
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  const spec = await w.repo.git.out(['show', 'origin/main:docs/specs/jobs/spec.md'], { cwd: w.repo.work });
  assert.deepEqual([...spec.matchAll(/^### Requirement: (.+)$/gm)].map((m) => m[1]), ['Nightly', 'Weekly', 'Purge']);
  assert.match(readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8'), /"event":"caught-up"[^\n]*the specs from the base; finalize writes them again/);
});

test('a requirement the base took away while the FR waited: after the catch-up, stop 2, nothing merged', async (t) => {
  const both = `${JOBS}\n### Requirement: Weekly\n\nA job runs every week.\n`;
  const body = REQUIREMENTS_BODY.replace(/## Requirements\n[\s\S]*?(?=## Stop conditions)/, `## Requirements\n\n${req(1, 'Nightly', 'jobs, changed')}\n`);
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0001-a-small-feature.md': frText({ body }), 'docs/specs/jobs/spec.md': both } });
  w.fake.newPrReview = 'REVIEW_REQUIRED';
  const review = { status: 'done', clean: true, title: 'feat: nightly', evidence: [{ requirement: 'R1', evidence: 'src/a.ts' }], tests: [{ id: 'R1.1', where: 'src/a.test.ts' }], findings: [], triaged: [], weakening: [] };
  w.script = async (s) => {
    if (s.kind === 'review') return review;
    await w.build(s.cwd);
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.pushToBase({ 'docs/specs/jobs/spec.md': '# Jobs\n\n## Purpose\n\nWork the system does on its own.\n\n## Requirements\n\n### Requirement: Weekly\n\nA job runs every week.\n' }, 'feat(jobs): no nightly job');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.reviewDecision = 'APPROVED';
  await w.run();
  assert.notEqual(pr.state, 'MERGED');
  const events = readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8');
  assert.match(events, /"event":"blocked","fr":"0001","detail":"stop condition 2;/);
  assert.ok(w.channel.notices.some((n) => n.event === 'stopped' && n.fr === '0001'));
});

test('a fix round that changes only a spec named in touches gets a review again, not the last one carried', async (t) => {
  // An FR about a spec's wording: touches names the spec, its requirement changes no spec.
  const body = REQUIREMENTS_BODY.replace(/## Requirements\n[\s\S]*?(?=## Stop conditions)/, `## Requirements\n\n${req(1, 'Wording', 'none')}\n`);
  const w = await makeWorld(t, { frs: { 'docs/features/ready/0001-a-small-feature.md': frText({ body, touches: '[src/, docs/specs/jobs/]' }), 'docs/specs/jobs/spec.md': JOBS } });
  w.fake.defaultChecks = [{ name: 'quality', conclusion: 'failure' }];
  // A log the core can read: a fix round; without it the core would ask (ADR-004 §2.7).
  w.fake.jobLogs.set(1000, 'not ok 1 - the spec says when');
  const review = { status: 'done', clean: true, title: 'docs(jobs): wording', evidence: [{ requirement: 'R1', evidence: 'docs/specs/jobs/spec.md' }], tests: [{ id: 'R1.1', where: 'src/a.test.ts' }], findings: [], triaged: [], weakening: [] };
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return review;
    builds += 1;
    if (builds === 1) await w.build(s.cwd);
    else {
      // The fix of the red check touches only the spec.
      writeFileSync(join(s.cwd, 'docs/specs/jobs/spec.md'), JOBS.replace('every night', 'every night at 02:00'));
      await w.repo.git.out(['commit', '--quiet', '-am', 'docs(jobs): say when'], { cwd: s.cwd });
      w.fake.defaultChecks = [{ name: 'quality' }];
    }
    return { status: 'done', summary: 'a' };
  };
  await w.run();
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review', 'build', 'review']);
  assert.doesNotMatch(readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8'), /"event":"review-carried"/);
});

test('the review fixes: an unreadable base spec is named, paths.specs never in the agent configuration, untouched parts stay', () => {
  const tree = { ref: 'origin/main', files: new Set<string>(), dirs: new Set<string>(), specs: new Map([['jobs', '# Jobs\n\n## Requirements\n']]) };
  const f = fr(req(1, 'Nightly', 'jobs, changed'));
  const problems = [...buildFrSet(new Map([[f.path, Buffer.from(f.text)]]), profile, tree).problems.values()].flat().join('\n');
  assert.match(problems, /the core cannot read the spec of 'jobs' on origin\/main \(jobs:3: '## Requirements' comes after '## Purpose'/);
  assert.throws(() => parseProfile(profileText('paths:\n  specs: .claude/specs')), /paths\.specs lies in the agent configuration/);
  // A spec written by hand keeps its blank lines where the FR changes nothing.
  const loose = '# Jobs\n\n## Purpose\n\nP.\n\n\n## Requirements\n\n### Requirement: Nightly\n\nA job runs every night.\n\n\n### Requirement: Weekly\n\nA job runs every week.\n';
  const add = fr(req(1, 'Monthly', 'jobs, added'));
  const edits = specEdits(requirementsOf(readFr(add.path, Buffer.from(add.text), 'docs/features').fr!));
  const out = applyEdits(new Map([['jobs', loose]]), edits, { id: '0001', purposes: new Map() }, (c) => `docs/specs/${c}/spec.md`).files.get('docs/specs/jobs/spec.md') ?? '';
  assert.ok(out.startsWith(loose), out);
  assert.match(out, /every week\.\n\n### Requirement: Monthly\n/);
});
