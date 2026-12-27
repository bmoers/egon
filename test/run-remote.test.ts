// The stage remote in a run (FR 0015 R2.1, R3 to R6): the deployment of the head, its URL against
// deploy_url, uat with the secrets of uat, a deployment that came between, the comment, the gate,
// a deployment that is inactive before uat (FR 0035), a red uat that egon resume runs again
// (FR 0039), and a red uat with the fix rounds used up, which is a question to a person (FR 0038).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AskedQuestion } from '../core/channels.ts';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { MESSAGES } from '../core/i18n.ts';
import { frStateDir, readFrState, updateFrState } from '../core/state.ts';
import { Gh } from '../core/wrap/gh.ts';
import { Http } from '../core/wrap/http.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result, tempDir } from './helpers/ctx.ts';
import { readEvents } from './helpers/events.ts';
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

async function remoteWorld(t: TestContext, options: { uat?: string; answer?: () => number; limits?: string } = {}) {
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
      ...(options.limits ? [`limits: { ${options.limits} }`] : []),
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
  // What the CI/CD does while egon waits: called after each pause.
  const meanwhile: { onSleep?: () => void } = {};
  const sleep = async (ms: number) => {
    w.clock.t += ms;
    meanwhile.onSleep?.();
  };
  const run = () => w.run(undefined, { keychain: keychainWith({ TEST_PASSWORD: PASSWORD }), sleep });
  return { w, run, probed, meanwhile };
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

// FR 0015 R3.3, FR 0035 R1.2
test('remote: no deployment in time is Failed, naming the environment, the commit and the limit', async (t) => {
  const { w, run } = await remoteWorld(t);
  w.fake.deployFor = () => undefined;
  const r = await run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /no deployment of [0-9a-f]{7} with a URL in the environment test within limits\.deploy_minutes \(30 min\)/);
  assert.equal(readFrState(w.r, '0001')?.uatRemote, undefined);
  assert.ok(!w.fake.prs[0]?.comments.some((c) => c.startsWith('## uat')), 'no uat, no comment');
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

// FR 0039 R1.1, R2.1; FR 0038 R1.1, R2.1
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
  // The fix round's head got a deployment of its own, and uat ran against that one.
  assert.equal(w.fake.deployments.length, 2);
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.deployment, w.fake.deployments[1]?.id);
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.sha, w.fake.deployments[1]?.sha);
});

/** uat fails while the returned file is there: a reason outside the code. */
async function redUatWorld(t: TestContext) {
  const flag = join(tempDir(t), 'uat-is-red');
  writeFileSync(flag, '');
  const world = await remoteWorld(t, { uat: `test ! -e ${flag}` });
  // The default build writes the same files in every round, so a fix round commits nothing.
  return { ...world, repair: () => rmSync(flag) };
}

const uatComments = (w: Awaited<ReturnType<typeof remoteWorld>>['w']) => (w.fake.prs[0]?.comments ?? []).filter((c) => c.startsWith('## uat on the test system'));

/** A run that ends in the Failed of a red uat without a new commit. */
async function failedAfterRedUat(t: TestContext) {
  const world = await redUatWorld(t);
  const r = await world.run();
  assert.equal(r.end, 'failed', r.message);
  const head = world.w.fake.deployments[0]?.sha ?? '';
  return { ...world, r, head };
}

// FR 0039 R2.2, FR 0038 R2.2
test('remote: a round without a commit after a red uat is Failed, naming the URL, the commit and egon resume', async (t) => {
  const { w, r, head } = await failedAfterRedUat(t);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'failed');
  assert.equal(state?.fixRound, 1);
  assert.equal(uatComments(w).length, 1, 'uat ran once');
  assert.equal(readdirSync(join(frStateDir(w.r, '0001'), 'logs')).filter((f) => f.startsWith('uat-')).length, 1);
  assert.match(r.message, /uat on the test system/);
  assert.ok(r.message.includes(URL1), r.message);
  assert.ok(r.message.includes(head.slice(0, 7)), r.message);
  assert.match(r.message, /no new commit followed/);
  assert.match(r.message, /egon resume 0001/);
  assert.doesNotMatch(r.message, /merge gate/);
});

// FR 0039 R1.2, FR 0038 R1.2
test('remote: a run without egon resume does not run a red uat again', async (t) => {
  const { w, run, repair } = await failedAfterRedUat(t);
  repair();
  const comments = w.fake.prs[0]?.comments.length;
  await run();
  assert.equal(w.fake.prs[0]?.comments.length, comments);
  assert.equal(uatComments(w).length, 1);
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.ok, false);
});

// FR 0039 R3.1, R3.5
test('remote: egon resume says uat runs again; green the second time, a second comment and the merge', async (t) => {
  const { w, run, repair, probed } = await failedAfterRedUat(t);
  repair();
  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  assert.match(w.ctx.captured.stdout.join('\n'), /uat runs again on the test system/);
  assert.equal(readFrState(w.r, '0001')?.uatRemote, undefined);
  const before = probed.length;
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  assert.deepEqual(probed.slice(before), [URL1]);
  const comments = uatComments(w);
  assert.equal(comments.length, 2);
  assert.match(comments[0] ?? '', /^## uat on the test system: failed/);
  assert.match(comments[1] ?? '', /^## uat on the test system: passed/);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

// FR 0039 R3.2
test('remote: red the second time, a second comment and a further fix round', async (t) => {
  const { w, run } = await failedAfterRedUat(t);
  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  await run();
  const comments = uatComments(w);
  assert.equal(comments.length, 2);
  assert.match(comments[1] ?? '', /^## uat on the test system: failed/);
  assert.equal(readFrState(w.r, '0001')?.fixRound, 2);
  assert.match(readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'build-2.md'), 'utf8'), /uat \(stage remote\)/);
});

// FR 0039 R3.3
test('remote: after egon resume, uat runs against the newest deployment of the head', async (t) => {
  const { w, run, repair, head } = await failedAfterRedUat(t);
  repair();
  w.fake.deploy(head, 'test', [{ state: 'success', environment_url: URL7, log_url: LOG }]);
  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.url, URL7);
});

// FR 0039 R3.4
test('remote: after egon resume, a newest deployment outside deploy_url is Failed without uat', async (t) => {
  const { w, run, repair, head } = await failedAfterRedUat(t);
  repair();
  w.fake.deploy(head, 'test', [{ state: 'success', environment_url: 'https://www.example.com', log_url: LOG }]);
  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  const r = await run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /names https:\/\/www\.example\.com, which deploy_url does not allow \(https:\/\/pr-\*\.test\.example\.com\); uat did not run/);
  assert.equal(uatComments(w).length, 1);
});

// FR 0039 R3.6
test('remote: egon resume keeps a green result, and uat does not run again for it', async (t) => {
  const { w, run } = await remoteWorld(t);
  // The run breaks at the merge after the green uat, and the FR is Failed for that reason.
  const gh = w.ctx.gh;
  const real = w.fake.runner;
  Object.assign(w.ctx, { gh: new Gh(w.ctx.config.bins.gh, w.ctx.config.env, async (command, args, options) => (args[0] === 'pr' && args[1] === 'merge' ? result('', 1, 'the merge is refused') : real(command, args, options))) });
  await assert.rejects(run(), /the merge is refused/);
  updateFrState(w.r, '0001', (s) => ({ ...s, status: 'failed', failure: { at: w.ctx.now().toISOString(), message: 'another reason' } }), w.ctx.now());
  Object.assign(w.ctx, { gh });
  const green = readFrState(w.r, '0001')?.uatRemote;
  assert.equal(green?.ok, true);

  assert.equal(await main(['resume', '0001'], w.ctx), EXIT.ok);
  assert.doesNotMatch(w.ctx.captured.stdout.join('\n'), /uat runs again/);
  assert.deepEqual(readFrState(w.r, '0001')?.uatRemote, green);
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  assert.deepEqual(readFrState(w.r, '0001')?.uatRemote, green);
  assert.equal(uatComments(w).length, 1);
});

// FR 0015 R4.1, R4.3, FR 0035 R2.1, R2.4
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

// FR 0015 R4.2, FR 0035 R2.2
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
// FR 0035 R2.3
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

const URL7 = 'https://pr-7.test.example.com';

// FR 0035 R1.1
test('remote: a deployment in progress that succeeds later goes on with its URL', async (t) => {
  const { w, run, meanwhile } = await remoteWorld(t);
  w.fake.deployFor = () => [{ state: 'in_progress', log_url: LOG }];
  meanwhile.onSleep = () => {
    const d = w.fake.deployments[0];
    if (d && d.statuses.length === 1) d.statuses.push({ state: 'success', environment_url: URL7, log_url: LOG });
  };
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.url, URL7);
});

// FR 0035 R1.3
test('remote: of two deployments of the commit egon takes the newer one', async (t) => {
  const { w, run } = await remoteWorld(t);
  w.fake.deployFor = (sha, environment) => {
    w.fake.deploy(sha, environment, [{ state: 'success', environment_url: URL1, log_url: LOG }]);
    return [{ state: 'success', environment_url: URL7, log_url: LOG }];
  };
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.url, URL7);
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.deployment, 9001);
});

// FR 0035 R1.4
test('remote: an inactive deployment with a newer one on its way waits for the newer one', async (t) => {
  const { w, run } = await remoteWorld(t);
  w.fake.deployFor = (sha, environment) => {
    w.fake.deploy(sha, environment, [{ state: 'success', environment_url: URL1, log_url: LOG }, { state: 'inactive', log_url: LOG }]);
    return [{ state: 'in_progress', log_url: LOG }];
  };
  const r = await run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /no deployment of [0-9a-f]{7} with a URL in the environment test within limits\.deploy_minutes \(30 min\): the deployment 9001 of [0-9a-f]{7} is in_progress/);
});

// FR 0035 R1.5
test('remote: an inactive deployment with a newer successful one: uat runs against the newer URL', async (t) => {
  const { w, run } = await remoteWorld(t);
  w.fake.deployFor = (sha, environment) => {
    w.fake.deploy(sha, environment, [{ state: 'success', environment_url: URL1, log_url: LOG }, { state: 'inactive', log_url: LOG }]);
    return [{ state: 'success', environment_url: URL7, log_url: LOG }];
  };
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(readFrState(w.r, '0001')?.uatRemote?.url, URL7);
  const comment = w.fake.prs[0]?.comments.find((c) => c.startsWith('## uat on the test system')) ?? '';
  assert.match(comment, /> against https:\/\/pr-7\.test\.example\.com with/);
});

/** The one deployment of the head is inactive: what the run does, and how long it took. */
async function inactiveBeforeUat(t: TestContext, statuses: { state: string; environment_url?: string; log_url?: string }[]) {
  const world = await remoteWorld(t);
  world.w.fake.deployFor = () => statuses;
  const before = world.w.clock.t;
  const r = await world.run();
  return { ...world, r, waited: world.w.clock.t - before };
}

function assertInactive(x: Awaited<ReturnType<typeof inactiveBeforeUat>>): void {
  assert.equal(x.r.end, 'failed', x.r.message);
  assert.match(x.r.message, /the deployment 9000 of [0-9a-f]{7} in test is inactive/);
  assert.match(x.r.message, /uat did not run/);
  assert.match(x.r.message, /egon resume 0001/);
  assert.ok(x.waited < 30 * 60_000, `waited ${x.waited} ms`);
  assert.deepEqual(x.probed, []);
  assert.equal(readFrState(x.w.r, '0001')?.uatRemote, undefined);
  assert.equal(readFrState(x.w.r, '0001')?.fixRound, 0);
  assert.ok(!x.w.fake.prs[0]?.comments.some((c) => c.startsWith('## uat')), 'no comment of the stage');
}

// FR 0035 R2.5
test('remote: inactive before uat is Failed at once, with gh run rerun and egon resume', async (t) => {
  const x = await inactiveBeforeUat(t, [{ state: 'success', environment_url: URL1, log_url: LOG }, { state: 'inactive', log_url: LOG }]);
  assertInactive(x);
  assert.match(x.r.message, /gh run rerun 77 --failed -R o\/r/);
});

// FR 0035 R2.5: at a later look too.
test('remote: a deployment that goes inactive while egon waits for it is Failed at once', async (t) => {
  const { w, run, probed, meanwhile } = await remoteWorld(t);
  w.fake.deployFor = () => [{ state: 'in_progress', log_url: LOG }];
  meanwhile.onSleep = () => {
    const d = w.fake.deployments[0];
    if (d && d.statuses.length === 1) d.statuses.push({ state: 'inactive', log_url: LOG });
  };
  const before = w.clock.t;
  const r = await run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /the deployment 9000 of [0-9a-f]{7} in test is inactive/);
  assert.ok(w.clock.t - before < 30 * 60_000);
  assert.deepEqual(probed, []);
});

// FR 0035 R2.6
test('remote: an inactive status without a log URL takes the run of an older status', async (t) => {
  const x = await inactiveBeforeUat(t, [{ state: 'success', environment_url: URL1, log_url: LOG }, { state: 'inactive' }]);
  assertInactive(x);
  assert.match(x.r.message, /gh run rerun 77 --failed -R o\/r/);
});

// FR 0035 R2.7
test('remote: inactive without any log URL names egon resume and no gh run rerun', async (t) => {
  const x = await inactiveBeforeUat(t, [{ state: 'success', environment_url: URL1 }, { state: 'inactive' }]);
  assertInactive(x);
  assert.doesNotMatch(x.r.message, /gh run rerun/);
});

// FR 0035 R2.8
test('remote: after inactive before uat and a new deployment, egon resume runs uat against it', async (t) => {
  const x = await inactiveBeforeUat(t, [{ state: 'success', environment_url: URL1, log_url: LOG }, { state: 'inactive', log_url: LOG }]);
  assertInactive(x);
  const head = x.w.fake.deployments[0]?.sha ?? '';
  x.w.fake.deploy(head, 'test', [{ state: 'success', environment_url: URL7, log_url: LOG }]);
  assert.equal(await main(['resume', '0001'], x.w.ctx), EXIT.ok);
  const r = await x.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(readFrState(x.w.r, '0001')?.uatRemote?.url, URL7);
});

/** The options of the core's question about a red uat, as the person sees them. */
const options = () => MESSAGES.en.uat.options;
const OWN_LINE = 'expected 2 items in the basket';

/**
 * uat fails while the flag is there, and every fix round commits something: with one round allowed,
 * uat is red after round 1. `answers` are the person's, in order; after them nobody answers.
 */
async function usedUpWorld(t: TestContext, answers: readonly (() => string)[], limits = 'fix_rounds: 1') {
  const flag = join(tempDir(t), 'uat-is-red');
  writeFileSync(flag, '');
  const world = await remoteWorld(t, { uat: `test ! -e ${flag} || { echo "${OWN_LINE}"; exit 3; }`, limits });
  const { w } = world;
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    await w.build(s.cwd, { 'src/a.ts': `export const a = ${builds};\n` });
    return { status: 'done', summary: 'a' };
  };
  let n = 0;
  w.channel.answer = () => {
    const answer = answers[n];
    if (answer === undefined) return undefined;
    n += 1;
    // A person takes a while: the next question is asked at another time.
    w.clock.t += 60_000;
    return { text: answer(), sender: 'boris', by: 'Boris', at: new Date(w.clock.t).toISOString() };
  };
  return { ...world, repair: () => rmSync(flag, { force: true }), head: () => w.fake.deployments.at(-1)?.sha ?? '' };
}

type UsedUp = Awaited<ReturnType<typeof usedUpWorld>>;

const uatLogs = (w: UsedUp['w']) => readdirSync(join(frStateDir(w.r, '0001'), 'logs')).filter((f) => f.startsWith('uat-')).length;
const blockedFr = (w: UsedUp['w']) => w.fake.git.out(['show', 'main:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
const briefOf = (w: UsedUp['w'], round: number) => readFileSync(join(frStateDir(w.r, '0001'), 'briefs', `build-${round}.md`), 'utf8');

/** The run up to the question, stopped while it waits for the answer. */
async function asked(t: TestContext): Promise<UsedUp & { q: AskedQuestion }> {
  const world = await usedUpWorld(t, [
    () => {
      throw new Error('the run was stopped');
    },
  ]);
  await assert.rejects(world.run(), /the run was stopped/);
  assert.equal(world.w.channel.asked.length, 1, 'one question');
  return { ...world, q: world.w.channel.asked[0] as AskedQuestion };
}

// FR 0038 R2.3, R5.4
test('remote: red with the rounds used up starts no round and blocks nothing: a question is open', async (t) => {
  const { w } = await asked(t);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.fixRound, 1);
  assert.equal(state?.status, 'waiting_input');
  assert.equal(state?.questions.filter((q) => !q.answer && !q.ended).length, 1);
  assert.ok(!w.channel.events().includes('stopped'));
  assert.equal(w.fake.prs.length, 1, 'no blocking PR');
});

// FR 0038 R3.1
test('remote: the question names the URL, the commit and the fix rounds, with three options, the PR open', async (t) => {
  const { w, q, head } = await asked(t);
  assert.ok(q.text.includes(URL1), q.text);
  assert.ok(q.text.includes(head().slice(0, 7)), q.text);
  assert.match(q.text, /after 1 fix round\(s\)/);
  assert.ok(q.context.includes('/pull/1'), q.context);
  assert.deepEqual(q.options, [options().again, options().round, options().block]);
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
});

// FR 0038 R3.2
test('remote: no line of the output and no secret in the question', async (t) => {
  const { w, q } = await asked(t);
  // Both are in what uat printed: the comment has the line, and the secret's name for its value.
  assert.ok(uatComments(w).at(-1)?.includes(OWN_LINE));
  assert.ok(uatComments(w).at(-1)?.includes('[TEST_PASSWORD]'));
  const sent = [q.text, q.context, ...q.options].join('\n');
  assert.ok(!sent.includes(OWN_LINE), sent);
  assert.ok(!sent.includes(PASSWORD), sent);
  assert.doesNotMatch(sent, /TEST_PASSWORD/);
});

// FR 0038 R3.3
test('remote: after the comment that says failed, one that says that egon asks and why', async (t) => {
  const { w, head } = await asked(t);
  const [result, ask] = (w.fake.prs[0]?.comments ?? []).slice(-2);
  assert.match(result ?? '', /^## uat on the test system: failed/);
  assert.match(ask ?? '', new RegExp(`^## Red uat on ${head()}: egon asks\n`));
  assert.match(ask ?? '', /The fix rounds are used up \(1\)/);
  assert.match(ask ?? '', /stays open until a person answers/);
});

/** GitHub refuses every comment whose body `refused` names, until `heal`. */
function refusing(w: UsedUp['w'], refused: (body: string) => boolean): { tried: () => number; heal: () => void } {
  const real = w.fake.runner;
  const gh = w.ctx.gh;
  let tried = 0;
  Object.assign(w.ctx, {
    gh: new Gh(w.ctx.config.bins.gh, w.ctx.config.env, async (command, args, o) => {
      if (!args.some((x) => x.endsWith('/comments')) || !refused(String(o?.input ?? ''))) return real(command, args, o);
      tried += 1;
      return result('', 1, 'the network is down');
    }),
  });
  return { tried: () => tried, heal: () => Object.assign(w.ctx, { gh }) };
}

const askComments = (w: UsedUp['w']) => (w.fake.prs[0]?.comments ?? []).filter((c) => c.startsWith('## Red uat on'));

// FR 0038 R3.1, R3.3 (review): the question does not wait for the comment, and the comment comes later.
test('remote: a comment GitHub refuses holds no question up, and it is written while egon waits', async (t) => {
  const { w, run } = await usedUpWorld(t, []);
  const github = refusing(w, (body) => body.includes('egon asks'));
  let polls = 0;
  let seen: { comments: number; results: number } | undefined;
  w.channel.answer = () => {
    polls += 1;
    if (polls === 3) github.heal();
    if (polls < 5) return undefined;
    seen = { comments: askComments(w).length, results: uatComments(w).length };
    return { text: options().block, sender: 'boris', at: new Date(w.clock.t).toISOString() };
  };
  await run();
  assert.equal(w.channel.asked.length, 1, 'asked in the same run');
  assert.ok(github.tried() >= 2, 'tried again while it waits');
  assert.equal(seen?.comments, 1, 'written once, before the answer');
  assert.equal(seen?.results, 2, 'uat ran once for each head');
  assert.equal(readEvents(w.r).filter((e) => e.event === 'uat-comment-failed').length, 1, 'logged once for the row');
  assert.match(await blockedFr(w), /Stop condition 12/);
});

// FR 0038 R3.3 (review): the run that waits ends before the comment came; the next one writes it.
test('remote: a comment still missing when a run ends is written by the next run, and the question is not sent again', async (t) => {
  const { w, run } = await usedUpWorld(t, []);
  const github = refusing(w, (body) => body.includes('egon asks'));
  w.channel.answer = () => {
    throw new Error('the run was stopped');
  };
  await assert.rejects(run(), /the run was stopped/);
  assert.equal(w.channel.asked.length, 1);
  assert.equal(askComments(w).length, 0);
  github.heal();
  await assert.rejects(run(), /the run was stopped/);
  await assert.rejects(run(), /the run was stopped/);
  assert.equal(askComments(w).length, 1, 'written once');
  assert.equal(w.channel.asked.length, 1);
});

// FR 0038 R4.6 (review): the person's answer holds, whatever GitHub does to the block.
test('remote: a block GitHub refuses halfway is carried out by the next run, without a second question', async (t) => {
  const { w, run } = await usedUpWorld(t, [() => options().block]);
  const github = refusing(w, (body) => body.includes('Blocked.'));
  await assert.rejects(run());
  assert.equal(github.tried(), 1);
  assert.equal(readFrState(w.r, '0001')?.questions[0]?.answer?.text, options().block);
  // The FR was blocked before GitHub refused: said then, and the next run only puts its own away.
  const before = w.channel.notices.length;
  github.heal();
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 12/);
  assert.ok(blocked.includes(URL1), blocked);
  assert.equal(w.channel.asked.length, 1);
  assert.equal(uatComments(w).length, 2, 'uat ran once for each head');
  const stops = w.channel.notices.map((n, i) => ({ event: n.event, first: i < before })).filter((n) => n.event === 'stopped');
  assert.deepEqual(stops, [{ event: 'stopped', first: true }]);
});

// FR 0038 R4.1
test('remote: answered with running uat again, green: a second comment, the merge, nothing granted', async (t) => {
  const world = await usedUpWorld(t, [
    () => {
      world.repair();
      before = { probed: world.probed.length, logs: uatLogs(world.w) };
      return options().again;
    },
  ]);
  let before = { probed: 0, logs: 0 };
  const { w, run, probed } = world;
  const r = await run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(uatLogs(w), before.logs + 1);
  assert.deepEqual(probed.slice(before.probed), [URL1]);
  // Two results for the head: red, then green, the earlier comment still there.
  const comments = uatComments(w).filter((c) => c.includes(world.head()));
  assert.equal(comments.length, 2);
  assert.match(comments[0] ?? '', /^## uat on the test system: failed/);
  assert.match(comments[1] ?? '', /^## uat on the test system: passed/);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.uatRemote?.ok, true);
  assert.equal(state?.granted, undefined);
  assert.equal(state?.fixRound, 1);
  assert.equal(w.channel.asked.length, 1);
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

// FR 0038 R4.2
test('remote: answered with running uat again, still red: a second comment and a second question', async (t) => {
  const { w, run, head } = await usedUpWorld(t, [() => options().again, () => options().block]);
  await run();
  const comments = uatComments(w).filter((c) => c.includes(head()));
  assert.equal(comments.length, 2);
  assert.match(comments[1] ?? '', /^## uat on the test system: failed/);
  assert.equal(w.channel.asked.length, 2);
  assert.notEqual(w.channel.asked[0]?.id, w.channel.asked[1]?.id);
  assert.deepEqual(w.channel.asked[1]?.options, w.channel.asked[0]?.options);
});

// FR 0038 R4.3
test('remote: answered with running uat again, it takes the newest deployment of the head', async (t) => {
  const world = await usedUpWorld(t, [
    () => {
      world.repair();
      world.w.fake.deploy(world.head(), 'test', [{ state: 'success', environment_url: URL7, log_url: LOG }]);
      return options().again;
    },
  ]);
  const r = await world.run();
  assert.equal(r.end, 'idle', r.message);
  assert.equal(readFrState(world.w.r, '0001')?.uatRemote?.url, URL7);
  assert.match(uatComments(world.w).at(-1) ?? '', /> against https:\/\/pr-7\.test\.example\.com with/);
});

// FR 0038 R4: a stage that ends without a result is Failed, as ever.
test('remote: answered with running uat again, a newest deployment outside deploy_url is Failed', async (t) => {
  const world = await usedUpWorld(t, [
    () => {
      world.w.fake.deploy(world.head(), 'test', [{ state: 'success', environment_url: 'https://www.example.com', log_url: LOG }]);
      return options().again;
    },
  ]);
  const r = await world.run();
  assert.equal(r.end, 'failed');
  assert.match(r.message, /names https:\/\/www\.example\.com, which deploy_url does not allow/);
  assert.equal(readFrState(world.w.r, '0001')?.uatRemote, undefined, 'the red result is forgotten');
});

// FR 0038 R4.4
test('remote: answered with one more round: round 2 beyond the limit, granted, with the output in its brief', async (t) => {
  let brief = '';
  let granted: number | undefined;
  const { w, run } = await usedUpWorld(t, [
    () => options().round,
    () => {
      // Round 2 is built, and uat is red again: read here, since a block moves the run state aside.
      brief = briefOf(w, 2);
      granted = readFrState(w.r, '0001')?.granted;
      return options().block;
    },
  ]);
  await run();
  assert.equal(w.sessions.filter((s) => s.kind !== 'review').length, 3, 'the build and two rounds');
  assert.equal(granted, 1);
  assert.match(brief, /uat \(stage remote\): exit code 3 against https:\/\/pr-1\.test\.example\.com/);
  assert.ok(brief.includes(`> ${OWN_LINE}`), brief);
  assert.doesNotMatch(brief, /A hint from the person/);
  // The granted round is used up too: the second question counts it.
  assert.match(w.channel.asked[1]?.text ?? '', /after 2 fix round\(s\)/);
});

// FR 0038 R4.4, R4.5
test('remote: a reply in words is a granted round with the reply as a quoted hint', async (t) => {
  const hint = 'The basket is filled late: wait for the badge.';
  const world = await usedUpWorld(t, [
    () => {
      world.repair();
      return hint;
    },
  ]);
  const r = await world.run();
  assert.equal(r.end, 'idle', r.message);
  const state = readFrState(world.w.r, '0001');
  assert.equal(state?.granted, 1);
  assert.equal(state?.fixRound, 2);
  const brief = briefOf(world.w, 2);
  assert.match(brief, /### A hint from the person who answered egon's question about the red uat \(fake, Boris\)\n\n> The basket is filled late: wait for the badge\./);
  assert.ok(brief.includes(`> ${OWN_LINE}`), brief);
  assert.equal(world.w.fake.prs[0]?.state, 'MERGED');
});

// FR 0038 R4.6
test('remote: answered with block: stop 12, the evidence without a line of the output', async (t) => {
  const { w, run, head } = await usedUpWorld(t, [() => options().block]);
  await run();
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 12/);
  assert.match(blocked, /after 1 fix round\(s\)/);
  assert.ok(blocked.includes(URL1), blocked);
  assert.ok(blocked.includes(head()), blocked);
  assert.match(blocked, /Deployment: 9001 in test/);
  assert.match(blocked, /exit code 3/);
  assert.ok(blocked.includes('/pull/1'), blocked);
  assert.ok(!blocked.includes(OWN_LINE), blocked);
  assert.ok(!blocked.includes('TEST_PASSWORD'), blocked);
});

// FR 0038 R4.7
test('remote: nobody answers: stop 11 with the same evidence', async (t) => {
  const { w, run, head } = await usedUpWorld(t, [], 'fix_rounds: 1, answer_hours: 1');
  await run();
  const blocked = await blockedFr(w);
  assert.match(blocked, /Stop condition 11: a question stayed unanswered/);
  assert.ok(blocked.includes(URL1), blocked);
  assert.ok(blocked.includes(head()), blocked);
  assert.match(blocked, /Deployment: 9001 in test/);
  assert.ok(!blocked.includes(OWN_LINE), blocked);
});

// FR 0046 R4.3
test('remote: a commit pushed with open findings gets no uat, also where the CI/CD deployed it', async (t) => {
  const { w, run, probed } = await usedUpWorld(t, [
    () => {
      throw new Error('the run was stopped');
    },
  ]);
  const build = w.script;
  w.script = async (s) => (s.kind === 'review' ? { ...REVIEW_CLEAN, clean: false, evidence: [], tests: [], findings: [{ level: 'fix', source: 'code-review', where: 'src/a.ts', text: 'off by one' }] } : build(s));
  w.channel.ask = async (q) => {
    w.channel.asked.push(q);
    w.fake.deploy((await w.fake.refSha('refs/heads/fr/0001')) ?? '', 'test', [{ state: 'success', environment_url: URL1, log_url: LOG }]);
  };
  await assert.rejects(run(), /the run was stopped/);
  assert.equal(w.fake.deployments[0]?.sha, readFrState(w.r, '0001')?.reviewed?.sha);
  assert.equal(uatLogs(w), 0);
  assert.deepEqual(probed, []);
  assert.equal(uatComments(w).length, 0);
  assert.equal(w.channel.asked.length, 1);
  assert.equal(readFrState(w.r, '0001')?.status, 'waiting_input');
});

// FR 0038, out of scope: a failed deployment with the rounds used up stays stop 7.
test('remote: a failed deployment with the rounds used up is stop 7, not a question', async (t) => {
  const { w, run } = await usedUpWorld(t, []);
  w.fake.deployFor = () => [{ state: 'failure', description: 'the build of the image failed', log_url: LOG }];
  await run();
  assert.match(await blockedFr(w), /Stop condition 7/);
  assert.equal(w.channel.asked.length, 0);
});
