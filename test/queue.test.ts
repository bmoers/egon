import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { queueView } from '../core/queue.ts';
import { loadBaseProfile, locateRepo, readBlobs, remoteFrBranches } from '../core/repo.ts';
import { loadFrSet } from '../core/store.ts';
import { testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo, type TestRepo } from './helpers/repo.ts';
import type { TestContext } from 'node:test';

const F = 'docs/features';

async function setup(t: TestContext): Promise<TestRepo> {
  const repo = await makeRepo(t);
  repo.write({
    '.claude/egon.md': profileText('commands:\n  verify: npm test'),
    [`${F}/README.md`]: 'Not an FR; ignored.\n',
    [`${F}/done/0001-first.md`]: frText({ id: '0001' }),
    [`${F}/ready/0002-second.md`]: frText({ id: '0002', dependsOn: '["0001"]' }),
    [`${F}/ready/0003-third.md`]: frText({ id: '0003', dependsOn: '["0002"]' }),
    [`${F}/ready/0004-bad.md`]: frText({ id: '0004', touches: '[CLAUDE.md]' }),
    [`${F}/draft/0005-later.md`]: frText({ id: '0005', append: '\n## Review record\n\nok\n' }),
  });
  await repo.commit('docs: add profile and feature requests');
  await repo.push();
  return repo;
}

test('reads profile and FRs from origin/<base>, not from the working tree', async (t) => {
  const repo = await setup(t);
  // Local, unpushed change: must not be seen.
  writeFileSync(join(repo.work, F, 'ready', '0002-second.md'), 'garbage');
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const { profile, ref } = await loadBaseProfile(ctx, r);
  assert.equal(ref, 'origin/main');
  assert.equal(profile.commands.verify, 'npm test');
  const set = await loadFrSet(ctx, r, ref, profile);
  assert.deepEqual(set.frs.map((fr) => `${fr.status}/${fr.id}`), ['done/0001', 'ready/0002', 'ready/0003', 'ready/0004', 'draft/0005']);
  assert.deepEqual([...set.problems.keys()], [`${F}/ready/0004-bad.md`]);
});

test('queue: eligible, waiting, refused; a reservation holds everything else', async (t) => {
  const repo = await setup(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const { profile, ref } = await loadBaseProfile(ctx, r);
  const set = await loadFrSet(ctx, r, ref, profile);

  const free = queueView(set, await remoteFrBranches(ctx, r));
  assert.deepEqual(free.eligible, ['0002']);
  assert.deepEqual(free.waiting, [{ id: '0003', on: ['0002'] }]);
  assert.deepEqual(free.refused.map((x) => x.id), ['0004']);
  assert.deepEqual(free.inProgress, []);

  await repo.git.out(['push', '--quiet', 'origin', 'main:refs/heads/fr/0002', 'main:refs/heads/fr/0009', 'main:refs/heads/fr/0002-blocked-1'], { cwd: repo.work });
  const reserved = await remoteFrBranches(ctx, r);
  assert.deepEqual([...reserved].sort(), ['0002', '0009']);
  const busy = queueView(set, reserved);
  assert.deepEqual(busy.inProgress, ['0002']);
  assert.deepEqual(busy.eligible, []);
  assert.deepEqual(busy.leftovers, ['0009']);
});

test('the profile names another base: read from there, and it must agree', async (t) => {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText('base: develop') });
  await repo.commit('docs: profile names develop');
  await repo.push();
  await repo.git.out(['push', '--quiet', 'origin', 'main:refs/heads/develop'], { cwd: repo.work });
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  await repo.git.out(['fetch', '--quiet', 'origin'], { cwd: repo.work });
  assert.equal((await loadBaseProfile(ctx, r)).ref, 'origin/develop');

  repo.write({ '.claude/egon.md': profileText('base: main') });
  await repo.commit('docs: develop names main');
  await repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/develop'], { cwd: repo.work });
  await repo.git.out(['reset', '--quiet', '--hard', 'HEAD~1'], { cwd: repo.work });
  await repo.git.out(['fetch', '--quiet', 'origin'], { cwd: repo.work });
  await assert.rejects(loadBaseProfile(ctx, r), /names base 'develop', but the profile there names 'main'/);
});

test('readBlobs reads many files in one process, byte-exact, and reports missing ones', async (t) => {
  const repo = await setup(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  await repo.git.out(['fetch', '--quiet'], { cwd: repo.work });
  const blobs = await readBlobs(ctx, r, ['origin/main:README.md', 'origin/main:nope.md', `origin/main:${F}/done/0001-first.md`]);
  assert.equal(blobs.get('origin/main:README.md')?.toString(), '# test\n');
  assert.equal(blobs.get('origin/main:nope.md'), undefined);
  assert.equal(blobs.get(`origin/main:${F}/done/0001-first.md`)?.toString(), frText({ id: '0001' }));
});

test('egon next and validate from the command line', async (t) => {
  const repo = await setup(t);
  // next asks gh who the person is, to tell this instance's branches from others' (ADR-013 §2.5).
  const gh = new FakeGitHub(repo.origin, repo.env).runner;
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh });
  assert.equal(await main(['next'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /eligible: 0002/);
  assert.match(out, /waiting: 0003 on 0002/);
  assert.match(out, /not taken: 0004/);
  assert.match(out, /agent configuration/);

  const json = testCtx({ cwd: repo.work, env: repo.env, gh });
  assert.equal(await main(['next', '--json'], json), EXIT.ok);
  assert.deepEqual((JSON.parse(json.captured.stdout.join('')) as { eligible: string[] }).eligible, ['0002']);

  const all = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await main(['validate'], all), EXIT.refused);
  assert.match(all.captured.stdout.join('\n'), /5 file\(s\) checked, 1 problem\(s\)/);

  const one = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await main(['validate', '0002'], one), EXIT.ok);

  const missing = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await main(['validate', '0042'], missing), EXIT.usage);
});

test('validate a local file before it is pushed, against the FRs on the base', async (t) => {
  const repo = await setup(t);
  repo.write({ [`${F}/ready/0006-new.md`]: frText({ id: '0006', dependsOn: '["0099"]' }) });
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await main(['validate', `${F}/ready/0006-new.md`], ctx), EXIT.refused);
  assert.match(ctx.captured.stdout.join('\n'), /depends_on names 0099, which no FR has/);

  repo.write({ [`${F}/ready/0006-new.md`]: frText({ id: '0002' }).replace('id: "0002"', 'id: "0006"') });
  const dup = testCtx({ cwd: repo.work, env: repo.env });
  repo.write({ [`${F}/ready/0002-copy.md`]: frText({ id: '0002' }) });
  assert.equal(await main(['validate', `${F}/ready/0002-copy.md`], dup), EXIT.refused);
  assert.match(dup.captured.stdout.join('\n'), /ID 0002 is also used by docs\/features\/ready\/0002-second\.md/);
});

test('validate a local profile', async (t) => {
  const repo = await setup(t);
  repo.write({ '.claude/egon.md': profileText('merge: sometimes') });
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await main(['validate', '.claude/egon.md'], ctx), EXIT.refused);
  assert.match(ctx.captured.stdout.join('\n'), /merge must be one of auto, manual/);
});

test('without a profile on the base, commands say how to get one', async (t) => {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await main(['next'], ctx), EXIT.usage);
  assert.match(ctx.captured.stderr.join(''), /no \.claude\/egon\.md on origin\/main\n[^]*── Your turn[^]*In Claude Code, in this repository:[^]*\n {6}\/egon:setup\n/);
});

test('touches against the tree of the base: directory without /, file with /', async (t) => {
  const repo = await makeRepo(t);
  repo.write({
    '.claude/egon.md': profileText(''),
    'packages/model/index.ts': 'export {};\n',
    [`${F}/ready/0001-a.md`]: frText({ id: '0001', touches: '[packages/model, README.md/, packages/new/]' }),
    [`${F}/done/0002-b.md`]: frText({ id: '0002', touches: '[packages/model]' }),
  });
  await repo.commit('docs: frs');
  await repo.push();
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  await repo.git.out(['fetch', '--quiet'], { cwd: repo.work });
  const { profile, ref } = await loadBaseProfile(ctx, r);
  const set = await loadFrSet(ctx, r, ref, profile);
  assert.deepEqual(set.problems.get(`${F}/ready/0001-a.md`), [
    `${F}/ready/0001-a.md: touches entry 'packages/model' is a directory on origin/main; write 'packages/model/'`,
    `${F}/ready/0001-a.md: touches entry 'README.md/' is a file on origin/main; write 'README.md'`,
  ]);
  // A done FR was written against an older tree; a path that does not exist yet is fine.
  assert.equal(set.problems.get(`${F}/done/0002-b.md`), undefined);
});
