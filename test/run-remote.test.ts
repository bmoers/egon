// The stage remote in a run (FR 0015 R2.1, R3 to R6): the deployment of the head, its URL against
// deploy_url, uat with the secrets of uat, a deployment that came between, the comment, the gate.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { frStateDir, readFrState } from '../core/state.ts';
import { Http } from '../core/wrap/http.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeWorld, REVIEW_CLEAN } from './helpers/run-world.ts';

const PASSWORD = 'a test password';
const URL1 = 'https://pr-1.test.example.com';
const LOG = 'https://github.com/o/r/actions/runs/77/job/88';

/** A Keychain that holds the secrets of uat of o/r, as egon secret uat stores them. */
function keychainWith(values: Record<string, string>): Keychain {
  const { runner } = fakeRunner(async (call) => {
    const account = call.args[call.args.indexOf('-a') + 1] ?? '';
    const name = account.replace('o/r/', '');
    const value = values[name];
    return value === undefined ? result('', 44) : result(`${Buffer.from(value).toString('base64')}\n`);
  });
  return new Keychain({}, runner);
}

async function remoteWorld(t: TestContext, options: { uat?: string; answer?: () => number } = {}) {
  const q = JSON.stringify;
  const profile = profileText(
    [
      'test_env: [remote]',
      'deploy_url: ["https://pr-*.test.example.com"]',
      'uat_secrets: [TEST_PASSWORD]',
      'commands:',
      // The secrets of uat reach no other command: verify fails if it sees one (R2.1).
      '  verify: "test -z \\"${TEST_PASSWORD-}\\" && { test ! -e src/a.test.ts || test -f src/a.ts; }"',
      `  uat: ${q(`echo "against $EGON_ENV_URL with $TEST_PASSWORD"; ${options.uat ?? 'true'}`)}`,
    ].join('\n'),
  );
  const w = await makeWorld(t, { profile });
  w.fake.deployFor = () => [{ state: 'in_progress', log_url: LOG }, { state: 'success', environment_url: URL1, log_url: LOG }];
  const probed: string[] = [];
  Object.assign(w.ctx, {
    http: new Http(async (url) => {
      probed.push(url);
      return { status: options.answer?.() ?? 200, text: async () => '' };
    }),
  });
  const run = () => w.run(undefined, { keychain: keychainWith({ TEST_PASSWORD: PASSWORD }) });
  return { w, run, probed };
}

// FR 0015 R3.1, R5.1, R5.2, R2.1, R6
test('remote: uat against the URL of the head\'s deployment, the comment without the secret, then the merge', async (t) => {
  const { w, run, probed } = await remoteWorld(t);
  assert.equal((await run()).end, 'idle');
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'complete', state?.failure?.message);
  assert.equal(state?.uatRemote?.ok, true);
  assert.equal(state?.uatRemote?.url, URL1);
  assert.ok(probed.includes(URL1), 'the test system was asked before uat');
  const pr = w.fake.prs[0];
  const comment = pr?.comments.find((c) => c.startsWith('## uat on the test system'));
  assert.ok(comment, 'a comment with the result');
  assert.match(comment ?? '', /## uat on the test system: passed\n\n- URL: https:\/\/pr-1\.test\.example\.com\n- Commit: [0-9a-f]{40}\n- Deployment: 9000 in test/);
  assert.match(comment ?? '', /> against https:\/\/pr-1\.test\.example\.com with \[TEST_PASSWORD\]/);
  for (const c of pr?.comments ?? []) assert.doesNotMatch(c, /a test password/);
  // The log keeps it replaced too; the deployment was looked up by the head commit.
  const logs = join(frStateDir(w.r, '0001'), 'logs');
  const uatLog = readFileSync(join(logs, readdirSync(logs).find((f) => f.startsWith('uat-')) ?? ''), 'utf8');
  assert.match(uatLog, /with \[TEST_PASSWORD\]/);
  assert.doesNotMatch(uatLog, /a test password/);
  assert.equal(w.fake.deployments[0]?.sha, state?.uatRemote?.sha);
  // No session got the secret.
  for (const call of w.calls) assert.equal(call.options.env?.['TEST_PASSWORD'], undefined);
  assert.equal(pr?.state, 'MERGED');
});

// FR 0015 R3.2
test('remote: a URL outside deploy_url is Failed, and uat does not run', async (t) => {
  const { w, run } = await remoteWorld(t);
  w.fake.deployFor = () => [{ state: 'success', environment_url: 'https://www.example.com', log_url: LOG }];
  const r = await run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /names https:\/\/www\.example\.com, which deploy_url does not allow \(https:\/\/pr-\*\.test\.example\.com\); uat did not run/);
  assert.ok(!w.fake.prs[0]?.comments.some((c) => c.startsWith('## uat')), 'no uat, no comment');
});

// FR 0015 R3.3
test('remote: no deployment in time is Failed, naming the environment, the commit and the limit', async (t) => {
  const { w, run } = await remoteWorld(t);
  w.fake.deployFor = () => undefined;
  const r = await run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /no deployment of [0-9a-f]{7} with a URL in the environment test within limits\.deploy_minutes \(30 min\)/);
});

// FR 0015 R3.4
test('remote: a test system that does not answer is Failed, without a fix round', async (t) => {
  const { w, run } = await remoteWorld(t, { answer: () => 503 });
  const r = await run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /the test system at https:\/\/pr-1\.test\.example\.com did not answer with a status below 500 .*last 503/);
  assert.equal(readFrState(w.r, '0001')?.fixRound, 0);
});

// FR 0015 R3.5
test('remote: a failed deployment outside Actions is a fix round with its status as a quote', async (t) => {
  const { w, run } = await remoteWorld(t);
  let deploys = 0;
  w.fake.deployFor = () => {
    deploys += 1;
    return deploys === 1 ? [{ state: 'failure', description: 'the build of the image failed', log_url: LOG }] : [{ state: 'success', environment_url: URL1, log_url: LOG }];
  };
  // The fix round changes the code, so its head is a new commit with a deployment of its own.
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    await w.build(s.cwd, { 'src/a.ts': `export const a = ${builds};\n` });
    return { status: 'done', summary: 'a' };
  };
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(readFrState(w.r, '0001')?.fixRound, 1, JSON.stringify(readFrState(w.r, '0001')));
  const brief = readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'build-1.md'), 'utf8');
  assert.match(brief, /the deployment 9000 of [0-9a-f]{7} to test: failure/);
  assert.match(brief, /> the build of the image failed/);
});

test('remote: a red uat is a fix round with the end of its output, and the comment says failed', async (t) => {
  const { w, run } = await remoteWorld(t, { uat: 'grep -q 2 src/a.ts || { echo "expected 2 items"; exit 3; }' });
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    await w.build(s.cwd, { 'src/a.ts': `export const a = ${builds};\n` });
    return { status: 'done', summary: 'a' };
  };
  assert.equal((await run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.fixRound, 1);
  assert.ok(w.fake.prs[0]?.comments.some((c) => c.startsWith('## uat on the test system: failed')));
  const brief = readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'build-1.md'), 'utf8');
  assert.match(brief, /uat \(stage remote\): exit code 3 against https:\/\/pr-1\.test\.example\.com/);
  assert.match(brief, /> expected 2 items/);
});

// FR 0015 R4.1, R4.3
test('remote: another PR took the instance during uat: Failed with the way on; after resume, the newer deployment', async (t) => {
  const { w, run } = await remoteWorld(t);
  let took = false;
  w.fake.onDeploymentsListed = () => {
    if (took) return;
    took = true;
    w.fake.deploy('f'.repeat(40), 'test', [{ state: 'success', environment_url: URL1, log_url: LOG }], 'fr/0002');
  };
  const r = await run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /the deployment 9001 of fffffff took https:\/\/pr-1\.test\.example\.com while uat ran; its result does not count/);
  assert.match(r.message, /gh run rerun 77 --failed -R o\/r/);
  assert.match(r.message, /then egon resume 0001/);

  // The deploy job ran again: a newer deployment of the head, at another URL.
  const head = w.fake.deployments[0]?.sha ?? '';
  w.fake.deploy(head, 'test', [{ state: 'success', environment_url: 'https://pr-1b.test.example.com', log_url: LOG }]);
  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  assert.equal((await run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.url, 'https://pr-1b.test.example.com');
});

// FR 0015 R4.2
test('remote: another PR deployed another instance meanwhile: the result counts', async (t) => {
  const { w, run } = await remoteWorld(t);
  w.fake.onDeploymentsListed = () => {
    if (w.fake.deployments.length < 2) w.fake.deploy('f'.repeat(40), 'test', [{ state: 'success', environment_url: 'https://pr-8.test.example.com', log_url: LOG }], 'fr/0002');
  };
  assert.equal((await run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
});

// Review: GitHub refuses a comment over 65,536 characters; a long output must not break the step.
test('remote: a long output of uat is cut for the comment; the log keeps it', async (t) => {
  const { w, run } = await remoteWorld(t, { uat: `node -e 'for (let i = 0; i < 200; i++) console.log("x".repeat(400))'` });
  assert.equal((await run()).end, 'idle');
  const comment = w.fake.prs[0]?.comments.find((c) => c.startsWith('## uat on the test system')) ?? '';
  assert.ok(comment.length < 60_000, `${comment.length} characters`);
  assert.match(comment, /\[… the output goes on in the log; its last 50000 characters:\]/);
});

// Review: the deploy job of the same commit run again deploys the same code; it takes nothing.
test('remote: a new deployment of the same commit at the same URL during uat changes nothing', async (t) => {
  const { w, run } = await remoteWorld(t);
  w.fake.onDeploymentsListed = () => {
    const ours = w.fake.deployments[0];
    if (ours && w.fake.deployments.length < 2) {
      ours.statuses.push({ state: 'inactive', environment_url: URL1 });
      w.fake.deploy(ours.sha, 'test', [{ state: 'success', environment_url: URL1, log_url: LOG }]);
    }
  };
  assert.equal((await run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
});

// Review: a Keychain locked over SSH is a person's turn, not an unexpected error.
test('remote: a locked Keychain is Failed with uat not run', async (t) => {
  const { w } = await remoteWorld(t);
  const { runner } = fakeRunner(async () => result('', 36, 'security: SecKeychainSearchCopyNext: User interaction is not allowed.'));
  const r = await w.run(undefined, { keychain: new Keychain({}, runner) });
  assert.equal(r.end, 'failed');
  assert.match(r.message, /uat did not run/);
});
