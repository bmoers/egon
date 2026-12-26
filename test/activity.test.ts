// A run says what it is doing right now (FR 0054): the record in the run state, the lines of its
// terminal, egon watch, egon status and the local page. The clock of a run is the world's: a wait
// or a command "takes" what the test adds to it.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { RunActivities } from '../core/activity.ts';
import { ConsoleChannel } from '../core/channels.ts';
import { main } from '../core/cli.ts';
import { follow, followAll } from '../core/commands/watch.ts';
import { loadConfig } from '../core/config.ts';
import { EXIT } from '../core/errors.ts';
import { LocalChannel } from '../core/local-channel.ts';
import { locateRepo, type Repo } from '../core/repo.ts';
import type { RunDeps } from '../core/run.ts';
import { acquireLock, clearActivity, clearHalt, readActivity, setActivity, setHalt, setWatch, type Activity } from '../core/runstate.ts';
import { initialFrState, readFrState, updateFrState, writeFrState, type FrState } from '../core/state.ts';
import { Http } from '../core/wrap/http.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import type { FakeCheck } from './helpers/fake-github.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { defaultScript, makeWorld, VERIFY, type World, type WorldOptions } from './helpers/run-world.ts';

const SINCE = '2026-12-01T09:00:00.000Z';
const file = (r: Repo) => join(r.stateDir, 'activity.json');
/** The lines of a run's terminal that say what lasts, and how it ended. */
const lasting = (w: World) => w.ctx.captured.stdout.flatMap((t) => t.split('\n')).filter((l) => /^ {2}(now:|✓|✗)/.test(l));
/** Without what changes from run to run: the commits. */
const plain = (text: string) => text.replace(/\b[0-9a-f]{7}\b/g, '<sha>');

interface Seen {
  /** Every activity the run named while it called something out, each once in a row. */
  readonly all: (Activity | undefined)[];
  readonly run: (extra?: Partial<RunDeps>) => ReturnType<World['run']>;
}

/** A world that notes the run's activity at every command, session, wait and look at the test system. */
async function watched(t: TestContext, options: WorldOptions = {}, o: { command?: (script: string, w: World) => void; sleep?: (ms: number, w: World) => void } = {}): Promise<{ w: World } & Seen> {
  const w = await makeWorld(t, options);
  const all: (Activity | undefined)[] = [];
  const note = () => {
    const now = readActivity(w.r);
    if (all.length === 0 || JSON.stringify(all.at(-1)) !== JSON.stringify(now)) all.push(now);
  };
  const shell = w.ctx.runShell;
  Object.assign(w.ctx, {
    runShell: async (script: string, opts: Parameters<typeof shell>[1]) => {
      note();
      o.command?.(script, w);
      return shell(script, opts);
    },
    http: new Http(async () => {
      note();
      return { status: 200, text: async () => '' };
    }),
  });
  w.script = (s) => {
    note();
    return defaultScript(w, s);
  };
  const sleep = async (ms: number) => {
    note();
    w.clock.t += ms;
    o.sleep?.(ms, w);
  };
  return { w, all, run: (extra = {}) => w.run(undefined, { sleep, ...extra }) };
}

/** Each commit's checks are pending for the first `looks` looks at it, then green. */
function pendingFor(w: World, looks: number, names = ['quality']): void {
  const seen = new Map<string, number>();
  w.fake.checks.get = (sha: string): FakeCheck[] => {
    const n = (seen.get(sha) ?? 0) + 1;
    seen.set(sha, n);
    return names.map((name) => (n <= looks ? { name, status: 'in_progress', conclusion: null } : { name }));
  };
}

const mainSha = (w: World) => w.fake.git.out(['rev-parse', 'main'], { cwd: w.repo.origin });

// --- R1: the record --------------------------------------------------------------------------

test('FR 0054 R1.1: the check of the base names verify, main and the commit, since when, and no FR', async (t) => {
  const { w, all, run } = await watched(t);
  const base = (await mainSha(w)).slice(0, 7);
  await run();
  const first = all.find((a) => a !== undefined);
  assert.equal(first?.what, `verify on main at ${base}`);
  assert.equal(first?.since, SINCE);
  assert.equal(first?.fr, undefined);
  assert.equal(first?.limitSeconds, 30 * 60);
});

test('FR 0054 R1.2: after the merge the activity names the FR, the base, the merge commit and the open check', async (t) => {
  const { w, all, run } = await watched(t);
  pendingFor(w, 1, ['quality', 'ci']);
  assert.equal((await run()).end, 'idle');
  const merged = (await mainSha(w)).slice(0, 7);
  const waits = all.filter((a) => a?.what.includes('checks'));
  assert.deepEqual(waits.map((a) => [a?.fr, plain(a?.what ?? ''), a?.open]), [
    ['0001', 'wait for the checks of #1 at <sha>', ['quality', 'ci']],
    ['0001', 'wait for the checks on main at <sha> after the merge', ['quality', 'ci']],
  ]);
  assert.ok(waits[1]?.what.includes(merged), waits[1]?.what);
  assert.equal(waits[0]?.limitSeconds, 60 * 60);
});

test('FR 0054 R1.2: a required check GitHub has not listed yet is named as open too', async (t) => {
  const { w, all, run } = await watched(t);
  let looks = 0;
  w.fake.checks.get = () => ((looks += 1) === 1 ? [] : [{ name: 'quality' }]);
  assert.equal((await run()).end, 'idle');
  assert.deepEqual(all.find((a) => a?.what.includes('checks'))?.open, ['quality']);
});

test('FR 0054 R1: the commands of an FR, its sessions, the deployment and the test system, each by its name', async (t) => {
  const profile = profileText(
    [
      'test_env: [remote]',
      'deploy_url: ["https://pr-*.test.example.com"]',
      'commands:',
      '  setup: "true"',
      '  verify: "test ! -e src/a.test.ts || test -f src/a.ts"',
      '  pr: "true"',
      '  uat: "true"',
      '  post_merge: "true"',
    ].join('\n'),
  );
  const { w, all, run } = await watched(t, { profile });
  pendingFor(w, 1);
  w.fake.deployFor = () => [{ state: 'in_progress' }];
  const keychain = new Keychain({}, fakeRunner(async () => result('', 44)).runner);
  const sleep = async (ms: number) => {
    all.push(readActivity(w.r));
    w.clock.t += ms;
    // The CI/CD has deployed after the first look at the deployment.
    for (const d of w.fake.deployments) d.statuses.push({ state: 'success', environment_url: 'https://pr-1.test.example.com' });
  };
  assert.equal((await run({ keychain, sleep })).end, 'idle');
  const named = all.filter((a) => a !== undefined).map((a) => `${a.fr ?? '-'} ${plain(a.what)}`);
  assert.deepEqual([...new Set(named)], [
    '- setup on main at <sha>',
    '- verify on main at <sha>',
    '0001 setup',
    '0001 build session',
    '0001 verify',
    '0001 review session',
    '0001 pr',
    '0001 wait for the checks of #1 at <sha>',
    '0001 wait for the deployment to test at <sha>',
    '0001 wait for the test system, which does not answer yet',
    '0001 uat',
    '0001 wait for the checks on main at <sha> after the merge',
    '0001 post_merge',
  ]);
  assert.equal(existsSync(file(w.r)), false, 'gone when the run has ended');
});

test('FR 0054 R1: the pick session is named, without an FR', async (t) => {
  const frs = {
    'docs/features/ready/0001-a-small-feature.md': frText(),
    'docs/features/ready/0002-another.md': frText({ id: '0002', touches: '[lib/]' }),
  };
  const { w, all, run } = await watched(t, { frs });
  // The first choice is enough: the build then stops the run.
  const script = w.script;
  w.script = async (s) => {
    const out = await script(s);
    if (s.kind !== 'pick') throw new Error('enough');
    return out;
  };
  await assert.rejects(run(), /enough/);
  const pick = all.find((a) => a?.what === 'pick session');
  assert.ok(pick);
  assert.equal(pick.fr, undefined);
});

test('FR 0054 R1.3: a pause of a watching run and a wait for an answer have no activity', async (t) => {
  const pauses: (Activity | undefined)[] = [];
  const watching = { once: false, stopWatching: () => pauses.length > 0 };
  const { w, all, run } = await watched(t, {}, { sleep: (ms, world) => void (ms === 120_000 && pauses.push(readActivity(world.r))) });
  let whileAsking: Activity | undefined | 'not asked' = 'not asked';
  w.channel.answer = () => {
    whileAsking = readActivity(w.r);
    return { text: '80', sender: 'x', at: SINCE };
  };
  const script = w.script;
  w.script = async (s) => (s.kind === 'build' && s.n === 1 ? (await script(s), { status: 'question', question: { text: 'Default?', context: '', options: [] } }) : s.kind === 'resume' ? { status: 'done', summary: 'a' } : script(s));
  assert.equal((await run(watching)).end, 'idle');
  assert.ok(all.some((a) => a?.what === 'build session'), 'it had activities before');
  assert.equal(whileAsking, undefined);
  assert.deepEqual(pauses, [undefined]);
});

test('FR 0054 R1.4: a run that ends with an error during a command leaves no activity', async (t) => {
  let during: Activity | undefined;
  const { w, run } = await watched(t, {}, {
    command: (_, world) => {
      during = readActivity(world.r);
      throw new Error('the disk is full');
    },
  });
  await assert.rejects(run(), /the disk is full/);
  assert.match(during?.what ?? '', /^verify on main/);
  assert.equal(existsSync(file(w.r)), false);
});

test('FR 0054 R1.4: SIGINT during a command: the cleanup of egon run leaves no activity', async (t) => {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  const core = join(loadConfig({}).pluginRoot, 'core');
  const script = join(repo.root, 'run.ts');
  writeFileSync(
    script,
    [
      `import { RunActivities } from '${core}/activity.ts';`,
      `import { leaveNothing } from '${core}/commands/run.ts';`,
      `import { loadConfig } from '${core}/config.ts';`,
      `import { createContext } from '${core}/context.ts';`,
      `import { locateRepo } from '${core}/repo.ts';`,
      `import { acquireLock } from '${core}/runstate.ts';`,
      `import { installShutdown, onShutdown } from '${core}/shutdown.ts';`,
      `const ctx = createContext(loadConfig(process.env, '${repo.work}'));`,
      `const repo = await locateRepo(ctx);`,
      `installShutdown(() => undefined);`,
      `onShutdown(() => leaveNothing(ctx, repo));`,
      `acquireLock(repo, 'run', new Date());`,
      `await new RunActivities(ctx, repo).during({ what: 'verify on main at 2eec98a' }, () => ctx.runShell('exec sleep 30', {}));`,
    ].join('\n'),
  );
  const proc = spawn(process.execPath, [script], { stdio: 'ignore', env: { ...repo.env } });
  t.after(() => proc.kill('SIGKILL'));
  for (let i = 0; i < 200 && !existsSync(file(r)); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(readActivity(r)?.what, 'verify on main at 2eec98a', 'another process reads it while the run lives');
  proc.kill('SIGINT');
  assert.equal(await new Promise((resolve) => proc.on('exit', resolve)), 130);
  assert.equal(existsSync(file(r)), false);
  assert.equal(existsSync(join(r.stateDir, 'lock')), false);
});

test('FR 0054 R1: an activity that cannot be written changes nothing else about the run', async (t) => {
  const { w, run } = await watched(t);
  mkdirSync(join(file(w.r), 'in the way'), { recursive: true });
  assert.deepEqual(await run(), { end: 'idle', message: 'nothing to take' });
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
});

/** A checkout whose lock a run holds, with an activity of that run; `pid` as if another process were it. */
async function checkout(t: TestContext, a: Partial<Activity> = {}, pid = process.pid) {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  acquireLock(r, 'run', ctx.now());
  if (pid !== process.pid) writeFileSync(join(r.stateDir, 'lock'), JSON.stringify({ pid, host: hostname(), command: 'run', since: SINCE }));
  setActivity(r, { pid, since: SINCE, what: 'verify on main at 2eec98a', ...a });
  return { repo, ctx, r };
}
const GONE = 999_999_9;

test('FR 0054 R1.5: what a killed run left is shown nowhere, not by its own lock and not beside a new run', async (t) => {
  const { ctx, r } = await checkout(t, {}, GONE);
  assert.equal(await main(['status'], ctx), EXIT.ok);
  await followAll(ctx, r, { sleep: async () => {}, stop: () => true });
  // A new run holds the lock now, and the record is still the old one's.
  writeFileSync(join(r.stateDir, 'lock'), JSON.stringify({ pid: process.pid, host: hostname(), command: 'run', since: SINCE }));
  assert.equal(await main(['status'], ctx), EXIT.ok);
  await followAll(ctx, r, { sleep: async () => {}, stop: () => true });
  assert.doesNotMatch(ctx.captured.stdout.join('\n'), /2eec98a|now:/);
  assert.doesNotMatch((await page(t, ctx, r)).body, /2eec98a/);
  // The same record of the run that lives shows.
  setActivity(r, { pid: process.pid, since: SINCE, what: 'verify on main at 2eec98a' });
  assert.equal(await main(['status'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.at(-1) ?? '', /^now: verify on main at 2eec98a/m);
});

test('FR 0054 R1.5: a new run takes an old record away before it works', async (t) => {
  const { w, run } = await watched(t);
  setActivity(w.r, { pid: GONE, since: SINCE, what: 'verify on main at 2eec98a' });
  setHalt(w.r, { fr: '0001', reason: 'red', at: SINCE });
  assert.equal((await run()).end, 'refused');
  assert.equal(existsSync(file(w.r)), false);
});

test('FR 0054 R1: a record that is no activity counts as none', async (t) => {
  const { r } = await checkout(t);
  for (const text of ['{ broken', '[]', 'null', '{"pid":1}', JSON.stringify({ pid: process.pid, since: 'yesterday', what: 'x' }), JSON.stringify({ pid: process.pid, since: SINCE, what: 7 })]) {
    writeFileSync(file(r), text);
    assert.equal(readActivity(r), undefined, text);
  }
});

// --- R2: the terminal of a run ---------------------------------------------------------------

test('FR 0054 R2.1: checks that take four minutes: one line now, and one with ✓ and the duration', async (t) => {
  const { w, run } = await watched(t);
  // Only the merge commit's checks take their time.
  let left = 4;
  w.fake.checks.get = () => (w.fake.prs[0]?.state === 'MERGED' && left-- > 0 ? [{ name: 'quality', status: 'in_progress', conclusion: null }] : [{ name: 'quality' }]);
  const during: string[][] = [];
  assert.equal((await run({ sleep: async (ms) => { w.clock.t += ms; during.push(lasting(w)); } })).end, 'idle');
  assert.deepEqual(lasting(w).map(plain), [
    '  now: FR 0001: wait for the checks on main at <sha> after the merge, open: quality, at most 30 min',
    '  ✓ wait for the checks on main at <sha> after the merge (4 min)',
  ]);
  assert.equal(during.at(-1)?.length, 1, 'the line now: is there before the wait ends');
});

test('FR 0054 R2.2: a red verify on the base ends with ✗ and its duration, and its notice follows', async (t) => {
  const { w, run } = await watched(t, { profile: profileText('commands:\n  verify: "false"') }, { command: (_, world) => void (world.clock.t += 60_000) });
  w.channels = [new ConsoleChannel(w.ctx)];
  assert.equal((await run()).end, 'base_red');
  const out = w.ctx.captured.stdout.map(plain);
  const at = out.indexOf('  ✗ verify on main at <sha> (1 min)');
  assert.equal(out[at - 1], '  now: verify on main at <sha>, at most 30 min');
  assert.match(out[at + 1] ?? '', /^\[waiting\] /);
});

test('FR 0054 R2.3: ten looks at a pull request that waits for a person print no line', async (t) => {
  let pauses = 0;
  const { w, run } = await watched(t, { profile: profileText(`${VERIFY}\nmerge: manual`) }, { sleep: (ms) => void (ms === 120_000 && (pauses += 1)) });
  const looks: string[] = [];
  const checks = w.fake.checks.get.bind(w.fake.checks);
  w.fake.checks.get = (sha: string) => {
    looks.push(readActivity(w.r)?.what ?? '');
    return checks(sha);
  };
  assert.equal((await run({ once: false, stopWatching: () => pauses >= 10 })).end, 'waiting_approval');
  assert.ok(looks.filter((l) => l.startsWith('wait for the checks of #1')).length >= 10, 'every look had its activity');
  assert.deepEqual(lasting(w), []);
});

test('FR 0054 R2: a line now: comes after five seconds, while the work goes on; nothing below that', async (t) => {
  const { ctx, r } = await checkout(t);
  clearActivity(r);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse(SINCE) });
  Object.assign(ctx, { now: () => new Date() });
  const activities = new RunActivities(ctx, r);
  await activities.during({ what: 'uat', fr: '0001', limitSeconds: 72 }, async () => {
    t.mock.timers.tick(4_900);
    assert.deepEqual(ctx.captured.stdout, []);
    t.mock.timers.tick(100);
    assert.deepEqual(ctx.captured.stdout, ['  now: FR 0001: uat, at most 1 min 12 s']);
    t.mock.timers.tick(60_000);
  });
  assert.deepEqual(ctx.captured.stdout.slice(1), ['  ✓ uat (1 min 5 s)']);
  await activities.during({ what: 'verify' }, async () => t.mock.timers.tick(4_000));
  await assert.rejects(activities.during({ what: 'pr' }, async () => { t.mock.timers.tick(6_000); throw new Error('no'); }), /no/);
  assert.deepEqual(ctx.captured.stdout.slice(2), ['  now: pr', '  ✗ pr (6 s)']);
  assert.equal(readActivity(r), undefined);
});

test('FR 0054 R2: a wait that runs into its limit ends with ✗ and names what is still open', async (t) => {
  const { w, run } = await watched(t, { profile: profileText(`${VERIFY}\nlimits: { ci_minutes: 3 }`) });
  pendingFor(w, 1_000);
  assert.equal((await run()).end, 'failed');
  assert.deepEqual(lasting(w).map(plain), [
    '  now: FR 0001: wait for the checks of #1 at <sha>, open: quality, at most 3 min',
    '  ✗ wait for the checks of #1 at <sha>, open: quality (3 min)',
  ]);
});

test('FR 0054 R2: a check\'s name reaches no terminal with its control characters', async (t) => {
  const { w, run } = await watched(t);
  pendingFor(w, 1, ['qual\u001b[2Jity\nnow: FR 0009']);
  w.fake.protection = { protected: true, requiredChecks: [] };
  await run();
  assert.ok(lasting(w).length > 0);
  assert.doesNotMatch(w.ctx.captured.stdout.join('\n'), /\u001b|^now: FR 0009/m);
});

test('FR 0054: an activity is no notice: no channel hears of one', async (t) => {
  const { w, run } = await watched(t);
  pendingFor(w, 2);
  await run();
  assert.ok(lasting(w).length > 0);
  assert.deepEqual(w.channel.notices.map((n) => n.event), ['started', 'merged', 'info']);
});

// --- R3: egon watch and egon status ----------------------------------------------------------

const running = (over: Partial<FrState> = {}): FrState => ({ ...initialFrState({ id: '0001', base: 'main', baseSha: 'abc', worktree: '/w', startedAt: SINCE }), ...over });

test('FR 0054 R3.1: egon watch <id> names the checks it waits for, again when they change, and ends with the FR', async (t) => {
  const what = 'wait for the checks on main at abc1234 after the merge';
  const { ctx, r } = await checkout(t, { fr: '0001', what, open: ['ci', 'lint'] });
  writeFrState(r, running({ stage: 'deploy' }));
  let looks = 0;
  await follow(ctx, r, '0001', {
    sleep: async () => {
      looks += 1;
      if (looks === 2) setActivity(r, { pid: process.pid, since: SINCE, fr: '0001', what, open: ['lint'] });
      if (looks === 4) {
        clearActivity(r);
        writeFrState(r, running({ stage: 'deploy', status: 'complete' }));
      }
    },
    stop: () => looks > 8,
  });
  assert.deepEqual(ctx.captured.stdout, [`now: FR 0001: ${what}, open: ci, lint, since ${SINCE}`, `now: FR 0001: ${what}, open: lint, since ${SINCE}`, 'FR 0001: deploy / complete']);
});

test('FR 0054 R3: egon watch <id> leaves a session to its own lines, and another FR\'s activity alone', async (t) => {
  const { ctx, r } = await checkout(t, { fr: '0001', what: 'build session', session: true });
  writeFrState(r, running());
  let looks = 0;
  const o = { sleep: async () => void (looks += 1), stop: () => looks > 1 };
  await follow(ctx, r, '0001', o);
  setActivity(r, { pid: process.pid, since: SINCE, fr: '0002', what: 'verify' });
  looks = 0;
  await follow(ctx, r, '0001', o);
  // While a session of the FR runs, only the session shows.
  setActivity(r, { pid: process.pid, since: SINCE, fr: '0001', what: 'verify' });
  writeFrState(r, running({ sessions: [{ kind: 'build', id: 'abcdef1234', round: 0, startedAt: SINCE }] }));
  looks = 0;
  await follow(ctx, r, '0001', o);
  assert.deepEqual(ctx.captured.stdout, ['FR 0001: build session abcdef12, round 0']);
});

test('FR 0054 R3.2: egon watch between two FRs says the check of the base, and waits for the next FR only in a pause', async (t) => {
  const { ctx, r } = await checkout(t);
  let looks = 0;
  let checking = 0;
  await followAll(ctx, r, {
    sleep: async () => {
      looks += 1;
      if (looks === 2) {
        checking = ctx.captured.stdout.length;
        // Between the check and the pause the run works on, on nothing it names.
        clearActivity(r);
      }
      if (looks === 4) setWatch(r, { since: SINCE, next: SINCE, end: 'idle', message: 'nothing to take' });
    },
    stop: () => looks > 6,
  });
  assert.equal(checking, 1);
  assert.deepEqual(ctx.captured.stdout, [`now: verify on main at 2eec98a, since ${SINCE}`, 'waiting for the next FR; the run says: nothing to take']);
});

test('FR 0054 R3.3: egon status has a line now: with the pull request and since when; none without an activity', async (t) => {
  const { ctx, r } = await checkout(t, { fr: '0001', what: 'wait for the checks of #7 at abc1234', open: ['ci'], limitSeconds: 3600 });
  assert.equal(await main(['status'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.at(-1) ?? '', new RegExp(`^now: FR 0001: wait for the checks of #7 at abc1234, open: ci, at most 60 min, since ${SINCE}$`, 'm'));
  assert.equal(await main(['status', '--json'], ctx), EXIT.ok);
  assert.equal((JSON.parse(ctx.captured.stdout.at(-1) ?? '{}') as { activity?: Activity }).activity?.what, 'wait for the checks of #7 at abc1234');
  clearActivity(r);
  assert.equal(await main(['status'], ctx), EXIT.ok);
  assert.doesNotMatch(ctx.captured.stdout.at(-1) ?? '', /now:/);
});

/** What egon watch 0001 prints at one look. */
async function lookAt(w: World): Promise<string[]> {
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  await follow(ctx, w.r, '0001', { sleep: async () => {}, stop: () => true });
  return ctx.captured.stdout.map(plain);
}

test('FR 0054 R3.1: a review the last run was stopped in hides nothing of what the next run does', async (t) => {
  const { w, run } = await watched(t);
  const script = w.script;
  w.script = (s) => {
    if (s.kind === 'review') throw new Error('stopped');
    return script(s);
  };
  await assert.rejects(run(), /stopped/);
  w.script = script;
  pendingFor(w, 1);
  const looks: string[][] = [];
  const sleep = async (ms: number) => {
    looks.push(await lookAt(w));
    w.clock.t += ms;
  };
  assert.equal((await run({ sleep })).end, 'idle');
  assert.deepEqual(looks, [
    [`now: FR 0001: wait for the checks of #1 at <sha>, open: quality, at most 60 min, since ${SINCE}`],
    ['now: FR 0001: wait for the checks on main at <sha> after the merge, open: quality, at most 30 min, since 2026-12-01T09:01:00.000Z'],
  ]);
  assert.deepEqual(await lookAt(w), ['FR 0001: deploy / complete']);
  // Lost, not failed: it does not count against the next one.
  const reviews = readFrState(w.r, '0001')?.sessions.filter((s) => s.kind === 'review');
  assert.deepEqual(reviews?.map((s) => s.outcome), [undefined, 'done']);
});

test('FR 0054 R3.1: nor does a lost build of an FR whose pull request a person merged meanwhile', async (t) => {
  const { w, run } = await watched(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  assert.equal((await run()).end, 'waiting_approval');
  updateFrState(w.r, '0001', (s) => ({ ...s, sessions: [...s.sessions, { kind: 'build', id: 'abcdef1234', round: 1, startedAt: SINCE }] }));
  await w.mergeByHand(1);
  pendingFor(w, 1);
  const looks: string[][] = [];
  assert.equal((await run({ sleep: async (ms) => { looks.push(await lookAt(w)); w.clock.t += ms; } })).end, 'idle');
  assert.equal(looks.length, 1);
  assert.match(looks[0]?.join('\n') ?? '', /^now: FR 0001: wait for the checks on main at <sha> after the merge/);
  assert.deepEqual(await lookAt(w), ['FR 0001: deploy / complete']);
});

test('FR 0054 R3.2: egon watch says that no run is active once the run was killed, between two FRs and during one', async (t) => {
  const { ctx, r } = await checkout(t, {}, GONE);
  let looks = 0;
  const o = { sleep: async () => void (looks += 1), stop: () => looks > 2 };
  await followAll(ctx, r, o);
  assert.deepEqual(ctx.captured.stdout, ['no run is active; waiting for one']);
  writeFrState(r, running());
  looks = 0;
  await followAll(ctx, r, o);
  assert.deepEqual(ctx.captured.stdout.slice(1), ['no run is active; waiting for one']);
  await follow(ctx, r, '0001', o);
  assert.deepEqual(ctx.captured.stdout.slice(2), ['FR 0001: build / running']);
});

// --- R4: the local page ----------------------------------------------------------------------

/** The page and its version for app.js, as the browser gets them with the key. */
async function page(t: TestContext, ctx: ReturnType<typeof testCtx>, r: Repo): Promise<{ body: string; banner: string; card: string; version: () => Promise<string>; again: () => Promise<{ body: string; banner: string; card: string }> }> {
  const local = new LocalChannel(ctx, r, { notify: 'off' });
  const key = await local.start();
  t.after(() => local.close());
  const cookie = ((await fetch(key, { redirect: 'manual' })).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const get = async (path: string) => (await fetch(new URL(path, key), { headers: { cookie } })).text();
  const again = async () => {
    const body = await get('/');
    return { body, banner: /<div class="banner[^]*?<\/div><\/div>/.exec(body)?.[0] ?? '', card: /<article class="card fr" id="fr-0001"[^]*?<\/article>/.exec(body)?.[0] ?? '' };
  };
  return { ...(await again()), again, version: async () => (JSON.parse(await get('/count')) as { state: string }).state };
}
const time = `<time datetime="${SINCE}">`;

test('FR 0054 R4.1: the head says that verify runs on main at its commit, and since when', async (t) => {
  const { ctx, r } = await checkout(t);
  const p = await page(t, ctx, r);
  assert.match(p.banner, /^<div class="banner tone-running" role="status">/);
  assert.ok(p.banner.includes(`Working since ${time}`), p.banner);
  assert.match(p.banner, /<p>verify on main at 2eec98a<\/p>/);
});

test('FR 0054 R4.2: head and card say what the FR waits for, with the open checks; the page notices each change', async (t) => {
  const waits = { fr: '0001', what: 'wait for the checks of #7 at abc1234' };
  const { ctx, r } = await checkout(t, { ...waits, open: ['ci', 'lint'] });
  writeFrState(r, running({ stage: 'review' }));
  const p = await page(t, ctx, r);
  assert.match(p.banner, /<p>FR 0001: wait for the checks of #7 at abc1234, open: ci, lint<\/p>/);
  assert.match(p.card, /wait for the checks of #7 at abc1234, open: ci, lint/);
  assert.ok(p.card.includes(`since ${time}`), p.card);
  const before = await p.version();
  assert.equal(await p.version(), before);
  setActivity(r, { pid: process.pid, since: SINCE, ...waits, open: ['lint'] });
  assert.notEqual(await p.version(), before);
  // A session of the FR shows itself on the card; another FR's activity is not this card's.
  writeFrState(r, running({ sessions: [{ kind: 'build', id: 'abcdef1234', round: 0, startedAt: SINCE }] }));
  assert.doesNotMatch((await p.again()).card, /wait for the checks/);
  writeFrState(r, running());
  setActivity(r, { pid: process.pid, since: SINCE, fr: '0002', what: 'verify' });
  const other = await p.again();
  assert.match(other.banner, /<p>FR 0002: verify<\/p>/);
  assert.doesNotMatch(other.card, /verify/);
});

test('FR 0054 R4.3: once the wait is over and the run pauses, the page says why it watches; halted, it says the halt', async (t) => {
  const { ctx, r } = await checkout(t, { fr: '0001', what: 'wait for the checks of #7 at abc1234' });
  writeFrState(r, running());
  const p = await page(t, ctx, r);
  const before = await p.version();
  assert.match(p.banner, /Working since/);
  setHalt(r, { fr: '0001', reason: 'red on main', at: SINCE });
  const halted = await p.again();
  assert.match(halted.banner, /Halted since/);
  assert.doesNotMatch(halted.body, /Working since|wait for the checks/);
  clearHalt(r);
  clearActivity(r);
  setWatch(r, { since: SINCE, next: SINCE, end: 'waiting_approval', message: 'a person approves #7' });
  const paused = await p.again();
  assert.match(paused.banner, /Watching since[^]*a person approves #7/);
  assert.doesNotMatch(paused.body, /Working since|wait for the checks/);
  assert.notEqual(await p.version(), before);
});

test('FR 0054 R4.4: a check named as markup is text on the page', async (t) => {
  const { ctx, r } = await checkout(t, { fr: '0001', what: 'wait for the checks of #7 at abc1234', open: ['<b>ci</b>'] });
  writeFrState(r, running());
  const p = await page(t, ctx, r);
  assert.doesNotMatch(p.body, /<b>/);
  for (const part of [p.banner, p.card]) assert.ok(part.includes('open: &lt;b&gt;ci&lt;/b&gt;'), part);
});

test('FR 0054: the record in the run state is private to its owner', async (t) => {
  const { r } = await checkout(t);
  assert.deepEqual(JSON.parse(readFileSync(file(r), 'utf8')), { pid: process.pid, since: SINCE, what: 'verify on main at 2eec98a' });
  assert.equal(statSync(file(r)).mode & 0o777, 0o600);
});
