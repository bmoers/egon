// FR 0020: which workflows on the base run a branch's code, and what each job's token may write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentsOf, readWorkflows, runsBranchCode, workflowToken } from '../core/ci-token.ts';
import { checkFr, readFr } from '../core/fr.ts';
import { parseProfile } from '../core/profile.ts';
import { touchesCi } from '../core/touches.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeWorld, VERIFY } from './helpers/run-world.ts';
import { locateRepo } from '../core/repo.ts';
import { testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';
import { parseYaml } from '../core/yaml.ts';

const on = (text: string) => parseYaml(`on: ${text}`, 'x')!;
const onOf = (text: string) => (on(text) as { on: Parameters<typeof runsBranchCode>[0] }).on;

// R1.1, R1.2, R1.3, R1.4
test('a workflow runs a branch\'s code on pull_request, and on push unless it is the base or tags only', () => {
  assert.equal(runsBranchCode(onOf('pull_request'), 'main'), true);
  assert.equal(runsBranchCode(onOf('{ push: { branches: [main] } }'), 'main'), false);
  assert.equal(runsBranchCode(onOf('[push]'), 'main'), true);
  assert.equal(runsBranchCode(onOf("{ push: { tags: ['v*'] } }"), 'main'), false);
  // The rest of the forms GitHub takes.
  assert.equal(runsBranchCode(onOf('{ pull_request: { branches: [main] } }'), 'main'), true);
  assert.equal(runsBranchCode(onOf('{ push: { branches: [main, release] } }'), 'main'), true);
  assert.equal(runsBranchCode(onOf("{ push: { branches-ignore: ['fr/*'] } }"), 'main'), true);
  assert.equal(runsBranchCode(onOf("{ push: { tags: ['v*'], branches: ['fr/*'] } }"), 'main'), true);
  assert.equal(runsBranchCode(onOf('[schedule, workflow_dispatch, pull_request_target]'), 'main'), false);
  assert.equal(runsBranchCode(undefined, 'main'), false);
  // Events that run a branch's code too (found by the code review of FR 0020).
  for (const event of ['pull_request_review', 'pull_request_review_comment', 'create']) assert.equal(runsBranchCode(onOf(event), 'main'), true, event);
  // A filter written as one string.
  assert.equal(runsBranchCode(onOf('{ push: { branches: main } }'), 'main'), false);
});

// R2.1, R2.2, R2.3
test('a job\'s token: its own permissions, else the workflow\'s, else the default', () => {
  assert.equal(contentsOf(undefined), undefined);
  assert.equal(contentsOf('write-all'), 'write');
  assert.equal(contentsOf('read-all'), 'read');
  assert.equal(contentsOf({}), 'read');
  assert.equal(contentsOf({ contents: 'write' }), 'write');
  assert.equal(contentsOf({ 'pull-requests': 'write' }), 'read');

  const read = workflowToken('.github/workflows/ci.yml', 'on: pull_request\npermissions: { contents: read }\njobs:\n  test: { runs-on: x }\n', 'main');
  assert.deepEqual(read.jobs, [{ name: 'test', token: 'read' }]);
  const job = workflowToken('w', 'on: pull_request\npermissions: { contents: read }\njobs:\n  test: { permissions: write-all }\n', 'main');
  assert.deepEqual(job.jobs, [{ name: 'test', token: 'write' }]);
  const none = workflowToken('w', 'on: pull_request\njobs:\n  test: { runs-on: x }\n  lint: { permissions: { contents: read } }\n', 'main');
  assert.deepEqual(none.jobs, [
    { name: 'test', token: 'default' },
    { name: 'lint', token: 'read' },
  ]);
  assert.equal(none.runsBranchCode, true);
});

test('the workflows on the base: .yml and .yaml in .github/workflows, the unreadable named', async (t) => {
  const repo = await makeRepo(t);
  repo.write({
    '.github/workflows/ci.yml': 'on: pull_request\njobs:\n  test: { runs-on: x }\n',
    '.github/workflows/release.yaml': 'on: { push: { branches: [main] } }\npermissions: { contents: write }\njobs:\n  r: {}\n',
    '.github/workflows/broken.yml': 'on: [pull_request\n',
    '.github/workflows/notes.md': 'not a workflow\n',
    '.github/workflows/sub/x.yml': 'on: pull_request\n',
  });
  await repo.commit('ci: workflows');
  await repo.push();
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const read = await readWorkflows(ctx, r, 'origin/main', 'main');
  assert.deepEqual(read.workflows.map((w) => [w.file, w.runsBranchCode]), [
    ['.github/workflows/ci.yml', true],
    ['.github/workflows/release.yaml', false],
  ]);
  assert.deepEqual(read.unreadable.map((u) => u.file), ['.github/workflows/broken.yml']);
  // No folder: nothing.
  const empty = await makeRepo(t);
  empty.write({ 'a.txt': 'a\n' });
  await empty.commit('docs: a');
  await empty.push();
  const ectx = testCtx({ cwd: empty.work, env: empty.env });
  assert.deepEqual(await readWorkflows(ectx, await locateRepo(ectx), 'origin/main', 'main'), { workflows: [], unreadable: [] });
  // A base that is not in the checkout is named, never taken as no workflow.
  const missing = await readWorkflows(ectx, await locateRepo(ectx), 'origin/trunk', 'trunk');
  assert.deepEqual(missing.workflows, []);
  assert.match(missing.unreadable[0]?.problem ?? '', /^origin\/trunk is not in this checkout; git fetch, then egon doctor$/);
});

// R5: an FR that may change the CI is not taken with the unprotected values.
test('touches that reach the CI: inside it, or a folder above it', () => {
  const yes = ['.github/', '.github/workflows/', '.github/workflows/ci.yml', '.github/actions/', '.github/actions/test/action.yml'];
  const no = ['.github/CODEOWNERS', '.github/dependabot.yml', 'src/', 'docs/.github/workflows/', 'README.md'];
  assert.deepEqual(yes.filter((e) => !touchesCi(e)), []);
  assert.deepEqual(no.filter(touchesCi), []);
});

test('R5.1, R5.2: with an unprotected value, an FR whose touches reach the CI is refused; with auto it is not', () => {
  const fr = (touches: string, status = 'ready') =>
    readFr(`docs/features/${status}/0001-a-small-feature.md`, Buffer.from(frText({ touches })), 'docs/features').fr!;
  const unprotected = parseProfile(profileText('merge: auto-unprotected\nrequired_checks: [ci]'));
  const problems = checkFr(fr('[src/, .github/workflows/ci.yml]'), unprotected);
  assert.deepEqual(
    problems.filter((p) => p.includes('the CI')),
    ['docs/features/ready/0001-a-small-feature.md: touches .github/workflows/ci.yml, which lets it change the CI; with merge: auto-unprotected, GitHub would run that change as soon as egon pushes the branch, so a person builds this FR (ADR-006 §2.1)'],
  );
  assert.deepEqual(checkFr(fr('[src/]'), unprotected).filter((p) => p.includes('the CI')), []);
  assert.deepEqual(checkFr(fr('[.github/]'), parseProfile(profileText(''))).filter((p) => p.includes('the CI')), []);
  // A done FR is history.
  assert.deepEqual(checkFr(fr('[.github/]', 'done'), unprotected).filter((p) => p.includes('the CI')), []);
});

test('R5.1: run names the FR it does not take, and why', async (t) => {
  const w = await makeWorld(t, {
    profile: profileText(`merge: auto-unprotected\nrequired_checks: [ci]\n${VERIFY}`),
    frs: { 'docs/features/ready/0001-a-small-feature.md': frText({ touches: '[src/, .github/actions/]' }) },
  });
  w.fake.protection = { protected: false, requiredChecks: [] };
  const out = await w.run();
  assert.equal(out.end, 'idle');
  assert.match(out.message, /not taken: 0001 \(.*touches \.github\/actions\/, which lets it change the CI/);
  assert.equal(w.sessions.length, 0);
});
