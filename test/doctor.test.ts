import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { main } from '../core/cli.ts';
import { codeownersGaps, doctor, formatChecks, repairRunState, sessionChecks, testEnvChecks, uatSecretChecks, type Check } from '../core/doctor.ts';
import { EXIT } from '../core/errors.ts';
import { buildFrSet } from '../core/store.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo, type Repo } from '../core/repo.ts';
import { yourTurn } from '../core/text.ts';
import { readHalt, setHalt } from '../core/runstate.ts';
import { initialFrState, readFrState, updateFrState, writeFrState, type FrState, type Status } from '../core/state.ts';
import { LSREGISTER } from '../core/local-channel.ts';
import { GitHub } from '../core/github/client.ts';
import type { Fetch } from '../core/wrap/http.ts';
import type { Runner, RunOptions } from '../core/wrap/proc.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result, tempDir, testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { reservationMessage } from '../core/reservation.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { secretFile, secretsDir } from './helpers/secret.ts';
import { fakeSudo } from './helpers/sudo.ts';
import { agentExecText } from '../core/host/install.ts';
import { agentKeepNames } from '../core/env.ts';
import { project, type HostSystem } from '../core/host/system.ts';
import { parseVmAnswer, VM_PROBE } from '../core/vm.ts';
import type { Ctx } from '../core/context.ts';

const LOCAL_OK = '---\nclaude_token: keychain\nclaude_token_created: 2026-12-01\nchannels:\n  local:\n    notify: "off"\n---\n';

async function setup(t: TestContext, options: { local?: string; profile?: string; files?: Record<string, string>; exclude?: boolean; token?: string; http?: Fetch; env?: Record<string, string>; ghLogin?: boolean; ghVersion?: string; at?: string } = {}) {
  const repo = await makeRepo(t, options.at ? { at: options.at } : {});
  repo.write({
    '.claude/egon.md': options.profile ?? profileText('commands:\n  verify: "true"'),
    '.github/CODEOWNERS': '.claude/ @bo\nCLAUDE.md @bo\nAGENTS.md @bo\n.mcp.json @bo\n',
    'docs/features/draft/.gitkeep': '',
    'docs/features/ready/.gitkeep': '',
    'docs/specs/.gitkeep': '',
    ...options.files,
  });
  await repo.commit('docs: profile');
  await repo.push();
  if (options.exclude !== false) appendFileSync(join(repo.work, '.git', 'info', 'exclude'), '.egon/\n.claude/egon.local.md\n');
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), options.local ?? LOCAL_OK);
  const fake = new FakeGitHub(repo.origin, repo.env);
  fake.protection = { protected: true, requiredChecks: ['test'] };
  const gh = fakeRunner(async (call) => {
    if (call.args[0] === '--version') return result(`gh version ${options.ghVersion ?? '2.106.0'}\n`);
    if (call.args[0] === 'auth') return options.ghLogin === false ? result('', 1, 'You are not logged into any GitHub hosts.') : result('');
    return fake.runner(call.command, call.args, call.options);
  });
  const claude = fakeRunner(async () => result('2.1.333 (Claude Code)\n'));
  // A shortcut egon this machine may have installed must not decide the tests.
  const path = (repo.env['PATH'] ?? process.env['PATH'] ?? '').split(':').filter((dir) => !existsSync(join(dir, 'egon'))).join(':');
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris', PATH: path, ...options.env }, gh: gh.runner, claude: claude.runner, ...(options.http ? { http: options.http } : {}) });
  const keychain = new Keychain({}, fakeRunner(async () => (options.token === '' ? result('', 44) : result('sk-ant-oat01-x\n'))).runner);
  const userSettings = join(tempDir(t), 'settings.json');
  writeFileSync(userSettings, '{}');
  const github = async () => new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const rules = (list: { type: string; parameters?: unknown }[]) => {
    fake.rules = list;
  };
  return { repo, ctx, keychain, userSettings, connect: github, rules, gh, fake };
}

const find = (checks: readonly Check[], area: string) => checks.filter((c) => c.area === area);

test('ci logs: doctor reads a real log as a red check\'s would be read, not only the permission', async (t) => {
  // "CI logs are readable (Actions: read)" stood while gh kept every log with escape sequences
  // back (2026-12-14).
  const s = await setup(t);
  const run = async () => find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'ci logs');
  assert.deepEqual(await run(), [{ area: 'ci logs', level: 'ok', detail: 'no finished GitHub Actions run on main yet: no log to read' }]);
  s.fake.workflowRuns.push({ id: 31, jobs: [{ id: 41, name: 'test' }] });
  s.fake.jobLogs.set(41, '\u001b[32mok 1\u001b[0m\nok 2\n');
  assert.deepEqual(await run(), [{ area: 'ci logs', level: 'ok', detail: 'read the log of job "test" on main as egon would for a red check (2 lines in the brief)' }]);
  s.fake.jobLogs.delete(41);
  const [unread] = await run();
  assert.equal(unread?.level, 'warn');
  assert.match(unread?.detail ?? '', /^the log of a job on main could not be read: GitHub answered HTTP 404 Not Found; for a red check egon would ask a person/);
  // A call that fails is a warning too, never an error that keeps a daemon from starting.
  const failing = async () => {
    throw new Error('network down');
  };
  const [down] = find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: failing }), 'ci logs');
  assert.deepEqual([down?.level, down?.detail.startsWith('the log of a job on main could not be read: network down')], ['warn', true]);
});

test('gh: 2.97 or later, which hands a CI log with escape sequences over on request', async (t) => {
  const old = await setup(t, { ghVersion: '2.96.0' });
  const [gh] = find(await doctor(old.ctx, { keychain: old.keychain, userSettings: old.userSettings, connect: old.connect }), 'gh');
  assert.equal(gh?.level, 'error');
  assert.match(gh?.detail ?? '', /^gh version 2\.96\.0: egon needs gh 2\.97 or later/);
  assert.equal(gh?.fix, 'brew upgrade gh');
});

test('keychain: locked where nothing may ask (over SSH) is an error with its fix; settings with files only need none', async (t) => {
  const s = await setup(t);
  const lockedText = 'security: SecKeychainCopySettings <NULL>: User interaction is not allowed.';
  const locked = new Keychain({}, fakeRunner(async () => result('', 36, lockedText)).runner);
  const checks = await doctor(s.ctx, { keychain: locked, userSettings: s.userSettings, connect: s.connect });
  assert.deepEqual(find(checks, 'keychain'), [
    {
      area: 'keychain',
      level: 'error',
      detail: 'the login keychain is locked, and this terminal cannot ask to unlock it (as over SSH): nothing in it can be read or stored',
      fix: 'security unlock-keychain in the terminal egon runs in; it asks for your login password. Each SSH login needs its own unlock: for Claude Code, /exit, unlock, then claude --continue',
    },
  ]);
  assert.ok(checks.findIndex((c) => c.area === 'keychain') < checks.findIndex((c) => c.area === 'claude token'), 'before what reads from it');
  assert.match(find(checks, 'claude token')[0]?.detail ?? '', /cannot be read: the login keychain is locked/);
  assert.deepEqual(find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'keychain'), [{ area: 'keychain', level: 'ok', detail: 'the login keychain is open' }]);

  const path = secretFile(secretsDir(t), 'claude-token', 'sk-ant-oat01-x\n');
  const files = await setup(t, { local: `---\nclaude_token: file:${path}\nclaude_token_created: 2026-12-01\nchannels:\n  local:\n    notify: "off"\n---\n` });
  const asked = fakeRunner(async () => result('', 36, lockedText));
  assert.deepEqual(find(await doctor(files.ctx, { keychain: new Keychain({}, asked.runner), userSettings: files.userSettings, connect: files.connect }), 'keychain'), []);
  assert.deepEqual(asked.calls, [], 'the keychain is not asked');
});

// FR 0015 R2.2
test('test env: a secret of uat that is not stored is an error that names it and the command', async (t) => {
  const stored = new Map([['egon-uat-secret o/r/TEST_USER', Buffer.from('tester@example.test').toString('base64')]]);
  const { runner } = fakeRunner(async (call) => {
    const value = stored.get(`${call.args[call.args.indexOf('-s') + 1]} ${call.args[call.args.indexOf('-a') + 1]}`);
    return value === undefined ? result('', 44) : result(`${value}\n`);
  });
  const store = { kind: 'keychain' as const, repo: { owner: 'o', name: 'r' }, keychain: new Keychain({}, runner) };
  const checks = await uatSecretChecks(store, ['TEST_USER', 'TEST_PASSWORD']);
  assert.deepEqual(checks.map((c) => c.level), ['error']);
  assert.equal(checks[0]?.detail, 'the uat secret TEST_PASSWORD is not stored (the Keychain (egon-uat-secret))');
  assert.match(checks[0]?.fix ?? '', /egon secret uat TEST_PASSWORD/);
  const dir = tempDir(t);
  const files = await uatSecretChecks({ kind: 'files', dir }, ['TEST_PASSWORD']);
  assert.match(files[0]?.fix ?? '', /egon host secret uat TEST_PASSWORD/);
  stored.set('egon-uat-secret o/r/TEST_PASSWORD', Buffer.from('a long password').toString('base64'));
  const ok = await uatSecretChecks(store, ['TEST_USER', 'TEST_PASSWORD']);
  assert.deepEqual(ok.map((c) => c.level), ['ok']);
  assert.doesNotMatch(ok[0]?.detail ?? '', /a long password|tester@/);
});

// FR 0014 R8.1
test('test env: the stages and their commands; attended with local, the Docker endpoint the commands get', async (t) => {
  const ctx = testCtx();
  Object.assign(ctx.config, { bins: { ...ctx.config.bins, docker: join(tempDir(t), 'no-docker') } });
  const local = parseProfile(profileText('test_env: [local]\ncommands:\n  up: npm start\n  uat: npm run uat'));
  const attended = await testEnvChecks(ctx, local, undefined);
  assert.deepEqual(attended.map((c) => c.level), ['ok', 'ok']);
  assert.equal(attended[0]?.detail, 'stage local: up `npm start`, uat `npm run uat`, no down');
  assert.match(attended[1]?.detail ?? '', /no Docker context found: up, uat and down get no DOCKER_HOST/);
  const root = tempDir(t);
  const agent = { user: '_egon_p_agent', workDir: join(root, 'p', 'work'), home: join(root, 'p', 'home', 'agent'), claudeConfigDir: '', sudo: 'sudo', dockerHost: `unix://${join(root, '_vm', 'sock', 'p', 'docker.sock')}` };
  const plain = await testEnvChecks(ctx, local, agent);
  assert.equal(plain[1]?.level, 'ok');
  assert.match(plain[1]?.detail ?? '', /no instance in the profile: up runs as a plain process/);
  assert.deepEqual(await testEnvChecks(ctx, parseProfile(profileText('')), undefined), [{ area: 'test env', level: 'ok', detail: 'none: no instance and no uat (test_env)' }]);
  const remote = await testEnvChecks(ctx, parseProfile(profileText('test_env: [remote]\ndeploy_url: ["https://pr-*.test.example.com"]\nuat_secrets: [TEST_PASSWORD]\ncommands:\n  uat: npm run uat')), undefined);
  assert.equal(remote[0]?.detail, 'stage remote: uat `npm run uat`');
  assert.equal(remote[1]?.detail, "remote: the deployment of a PR's head in the environment test, within 30 min, at a URL of https://pr-*.test.example.com; uat gets TEST_PASSWORD");
  assert.equal(remote.length, 2, 'no Docker line without local');
});

// --- egon's Docker VM, asked live (FR 0036) ---
// launchd is a stub; docker is a script on the core's own PATH that logs its arguments, so the
// shell lines doctor runs are run as they are.

const LAUNCHD_RUNNING = 'system/works.egon.vm = {\n\tactive count = 1\n\tpath = /Library/LaunchDaemons/works.egon.vm.plist\n\tstate = running\n\n\tpid = 512\n\tresource coalition = {\n\t\tstate = active\n\t}\n}\n';
const ROOT_MOUNT = '/dev/vda1 /vm ext4 ro,relatime 0 0\n';
const OWN_MOUNTS = 'overlay / overlay rw,relatime 0 0\nproc /proc proc rw 0 0\n';

interface VmWorld {
  readonly launchctl?: { readonly out?: string; readonly code?: number };
  readonly socket?: boolean;
  /** `docker info` answers, or ends with 1. */
  readonly daemon?: boolean;
  readonly container?: { readonly out?: string; readonly code?: number; readonly err?: string; /** The client ignores TERM and goes on. */ readonly hangs?: boolean };
  readonly night?: unknown;
  readonly now?: Date;
}

function vmWorld(t: TestContext, w: VmWorld) {
  const root = tempDir(t);
  const bin = join(root, 'brew-bin');
  const log = join(root, 'docker.log');
  const pidFile = join(root, 'docker.pid');
  const socket = join(root, '_vm', 'sock', 'p', 'docker.sock');
  mkdirSync(bin);
  mkdirSync(join(root, '_vm', 'sock', 'p'), { recursive: true });
  mkdirSync(join(root, '_vm', 'state'), { recursive: true });
  if (w.socket !== false) writeFileSync(socket, '');
  if (w.night !== undefined) writeFileSync(join(root, '_vm', 'state', 'status.json'), JSON.stringify(w.night));
  writeFileSync(join(root, 'out'), w.container?.out ?? `${OWN_MOUNTS}${ROOT_MOUNT}disk 1000 400\n`);
  writeFileSync(join(root, 'err'), w.container?.err ?? '');
  writeFileSync(
    join(bin, 'docker'),
    `#!/bin/sh
echo "$DOCKER_HOST $*" >> '${log}'
[ "$DOCKER_HOST" = 'unix://${socket}' ] || exit 9
case "$1" in
  info) ${w.daemon === false ? "echo 'Cannot connect to the Docker daemon' >&2; exit 1" : 'echo 29.10.2'} ;;
  run) ${w.container?.hangs ? `echo $$ > '${pidFile}'; trap '' TERM; exec sleep 30` : ''}
    cat '${join(root, 'out')}'; cat '${join(root, 'err')}' >&2; exit ${w.container?.code ?? 0} ;;
esac
`,
    { mode: 0o755 },
  );
  const ctx = testCtx({ env: { PATH: `${bin}:/usr/bin:/bin` }, now: w.now ?? new Date('2026-12-12T10:15:00Z') });
  Object.assign(ctx.config, { bins: { ...ctx.config.bins, docker: 'docker' }, hostRoot: root });
  const real = ctx.runShell;
  const shell: { script: string; options: RunOptions }[] = [];
  const runShell: Ctx['runShell'] = async (script, options) => {
    shell.push({ script, options });
    if (/launchctl print/.test(script)) return result(w.launchctl?.out ?? LAUNCHD_RUNNING, w.launchctl?.code ?? 0);
    // A hanging container: a short limit, and no KILL of the core's, as behind sudo.
    return real(script, w.container?.hangs && options.timeoutMs === 60_000 ? { ...options, timeoutMs: 500, killGraceMs: 60_000 } : options);
  };
  Object.assign(ctx, { runShell });
  const agent = { workDir: join(root, 'p', 'work'), home: join(root, 'p', 'home', 'agent'), claudeConfigDir: '', sudo: 'sudo', dockerHost: `unix://${socket}` };
  const profile = parseProfile(profileText('test_env: [local]\ninstance: { cpus: 1 }\ncommands:\n  up: docker compose up\n  uat: npm run uat'));
  return {
    socket,
    pidFile,
    shell,
    docker: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []),
    /** What doctor says of Docker, without the line of the stages. */
    checks: async (as: { user?: string; sudo?: string } = {}) => (await testEnvChecks(ctx, profile, { ...agent, ...as })).slice(1),
  };
}

const nightOf = (free: number, more: Record<string, unknown> = {}) => ({ format: 1, at: '2026-12-12T04:15:00Z', disk: { total: 1000, free }, failed: [], ...more });
const levels = (checks: readonly Check[]) => checks.map((c) => c.level);

// FR 0036 R1.1
test('docker vm: launchd does not have the service: an error with both ways on, and Docker is not asked', async (t) => {
  const w = vmWorld(t, { launchctl: { code: 113 } });
  const checks = await w.checks();
  assert.deepEqual(levels(checks), ['error']);
  assert.match(checks[0]?.fix ?? '', /sudo launchctl bootstrap system \/Library\/LaunchDaemons\/works\.egon\.vm\.plist/);
  assert.match(checks[0]?.fix ?? '', /egon host install --yes/);
  assert.deepEqual(w.docker(), []);
  assert.match(w.shell[0]?.script ?? '', /launchctl print system\/works\.egon\.vm/);
  assert.equal(w.shell[0]?.options.asUser, undefined, 'as the user doctor runs as, without sudo');
});

// FR 0036 R1.2
test('docker vm: a service that does not run: an error with its state and the start, and Docker is not asked', async (t) => {
  const w = vmWorld(t, { launchctl: { out: LAUNCHD_RUNNING.replace('state = running', 'state = spawn scheduled') } });
  const checks = await w.checks();
  assert.deepEqual(levels(checks), ['error']);
  assert.match(checks[0]?.detail ?? '', /spawn scheduled/);
  assert.match(checks[0]?.fix ?? '', /sudo launchctl kickstart system\/works\.egon\.vm/);
  assert.deepEqual(w.docker(), []);
});

// FR 0036 R1.3
test('docker vm: the service runs without the socket: an error that names it, not a stopped VM', async (t) => {
  const w = vmWorld(t, { socket: false });
  const checks = await w.checks();
  assert.deepEqual(levels(checks), ['error']);
  assert.ok(checks[0]?.detail.includes(w.socket));
  assert.match(checks[0]?.fix ?? '', /egon host install --yes/);
  assert.doesNotMatch(`${checks[0]?.detail} ${checks[0]?.fix}`, /stopped/);
  assert.deepEqual(w.docker(), []);
});

// FR 0036 R1.4
test('docker vm: an answer of launchd without a state says nothing of the service, and the daemon is asked', async (t) => {
  // The state of a nested block is not the service's.
  const w = vmWorld(t, { launchctl: { out: LAUNCHD_RUNNING.replace('\tstate = running\n', '') } });
  const checks = await w.checks();
  assert.ok(!checks.some((c) => c.level !== 'ok' || /launchd|service/.test(c.detail)), JSON.stringify(checks));
  assert.match(checks[0]?.detail ?? '', /this project's own Docker daemon in egon's VM \(Docker 29\.10\.2\), 1 CPU, 1GiB, 10GiB/);
});

test('docker vm: a daemon that does not answer ends the checks with Docker\'s line', async (t) => {
  const w = vmWorld(t, { daemon: false, night: nightOf(50) });
  const checks = await w.checks();
  assert.deepEqual(levels(checks), ['error']);
  assert.match(checks[0]?.detail ?? '', /Cannot connect to the Docker daemon/);
  assert.equal(w.docker().length, 1);
});

// FR 0036 R1.5
test('docker vm: a mount of the Mac is an error with its place and type', async (t) => {
  const out = `${OWN_MOUNTS}${ROOT_MOUNT}mount0 /vm/Users/someone virtiofs ro 0 0\n:/x /vm/Volumes/My\\040Disk fuse.sshfs ro 0 0\ntmpfs /vm/run tmpfs ro 0 0\ndisk 1000 400\n`;
  const checks = await vmWorld(t, { container: { out }, night: nightOf(400) }).checks();
  const errors = checks.filter((c) => c.level === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0]?.detail ?? '', /\/Users\/someone \(virtiofs\), \/Volumes\/My Disk \(fuse\.sshfs\)/);
  assert.doesNotMatch(errors[0]?.detail ?? '', /\/vm\/|tmpfs/);
  assert.ok(errors[0]?.fix);
  assert.ok(!checks.some((c) => /mounts no file/.test(c.detail)));
});

// FR 0036 R1.6
test('docker vm: a disk that filled today: the share now, not the night\'s', async (t) => {
  const checks = await vmWorld(t, { container: { out: `${ROOT_MOUNT}disk 1000 50\n` }, night: nightOf(400) }).checks();
  const warnings = checks.filter((c) => c.level === 'warn');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]?.detail ?? '', /\b5 % /);
  assert.match(warnings[0]?.fix ?? '', /larger instance\.disk.*egon host install --yes/);
  assert.ok(!checks.some((c) => /40 %/.test(c.detail)));
  assert.ok(!checks.some((c) => c.level === 'error'));
});

// FR 0036 R1.7
test('docker vm: all well: one line with the mounts and the free share', async (t) => {
  const checks = await vmWorld(t, { night: nightOf(400) }).checks();
  assert.deepEqual([...new Set(levels(checks))], ['ok']);
  assert.equal(checks.filter((c) => /mounts no file of the Mac/.test(c.detail) && /40 % of its disk free/.test(c.detail)).length, 1);
  const first = await vmWorld(t, {}).checks();
  assert.ok(first.some((c) => c.level === 'ok' && /nightly prune has not run yet/.test(c.detail)));
});

// FR 0036 R1.8
test('docker vm: not asked: Docker\'s line, the mounts unchecked, and the low disk of the last report with its age', async (t) => {
  const err = "Unable to find image 'busybox:latest' locally\ndocker: Error response from daemon: pull access denied for busybox\n\nRun 'docker run --help' for more information\n";
  const checks = await vmWorld(t, { container: { out: '', code: 125, err }, night: nightOf(50), now: new Date('2026-12-13T10:15:00Z') }).checks();
  assert.ok(!checks.some((c) => c.level === 'error'));
  const warnings = checks.filter((c) => c.level === 'warn');
  assert.equal(warnings.length, 2);
  assert.match(warnings[0]?.detail ?? '', /pull access denied.*mounts are not checked/);
  assert.match(warnings[1]?.detail ?? '', /5 % .*2026-12-12 04:15 UTC.*30 hours ago/);
  // Without a report, or with one that has no disk, the free space is not known.
  for (const night of [undefined, { ...nightOf(0), disk: null }]) {
    const unknown = await vmWorld(t, { container: { out: '', code: 125, err }, night }).checks();
    assert.equal(unknown.filter((c) => c.level === 'warn').length, 1);
    assert.ok(unknown.some((c) => c.level === 'ok' && /free space .*is not known/.test(c.detail)));
  }
});

// FR 0036 R1.9
test('docker vm: an answer without the VM\'s root or without the disk is never taken as no mount', async (t) => {
  for (const out of [`${OWN_MOUNTS}disk 1000 400\n`, `${OWN_MOUNTS}${ROOT_MOUNT}`, `${ROOT_MOUNT}disk 1000\n`, '']) {
    const checks = await vmWorld(t, { container: { out }, night: nightOf(400) }).checks();
    assert.equal(checks.filter((c) => c.level === 'warn' && /could not be asked/.test(c.detail)).length, 1, out);
    assert.ok(!checks.some((c) => /mounts no file/.test(c.detail)), out);
  }
});

// FR 0036 R1.10
test('docker vm: a failed prune beside a full disk: two warnings', async (t) => {
  const night = nightOf(400, { failed: [{ project: 'p', step: 'volumes' }, { project: 'other', step: 'images' }] });
  const checks = await vmWorld(t, { container: { out: `${ROOT_MOUNT}disk 1000 50\n` }, night }).checks();
  const warnings = checks.filter((c) => c.level === 'warn');
  assert.equal(warnings.length, 2);
  assert.match(warnings[0]?.detail ?? '', /5 % /);
  assert.match(warnings[1]?.detail ?? '', /failed for this project \(volumes\)/);
  assert.match(warnings[1]?.fix ?? '', /night\.log/);
});

// FR 0036 R3.2
test('docker vm: one container as the agent, removed, without a network, the VM\'s root read-only', async (t) => {
  const sudo = fakeSudo(t);
  const w = vmWorld(t, { night: nightOf(400) });
  const checks = await w.checks({ user: '_egon_p_agent', sudo: sudo.path });
  assert.ok(checks.every((c) => c.level === 'ok'), JSON.stringify(checks));
  const [info, run, ...more] = w.docker();
  assert.match(info ?? '', / info /);
  assert.match(run ?? '', / run --rm --network none -v \/:\/vm:ro busybox /);
  assert.deepEqual(more.filter((l) => l.startsWith('unix:')), []);
  assert.deepEqual(sudo.calls().map((c) => c.user), ['_egon_p_agent', '_egon_p_agent']);
  assert.equal(w.shell.at(-1)?.options.timeoutMs, 60_000);
});

// FR 0036 R1: within a minute. The agent's docker client lies behind sudo, where the core's KILL
// does not reach it, and it holds stdout; it only passes TERM on to the container.
test('docker vm: a container that does not end is cut off at the limit, the client with it', async (t) => {
  const w = vmWorld(t, { container: { hangs: true }, night: nightOf(400) });
  const pid = () => Number(readFileSync(w.pidFile, 'utf8'));
  t.after(() => {
    try {
      process.kill(pid(), 'SIGKILL');
    } catch {
      // Gone, as it should be.
    }
  });
  const started = Date.now();
  const checks = await w.checks();
  assert.ok(Date.now() - started < 12_000, `${Date.now() - started} ms`);
  const warnings = checks.filter((c) => c.level === 'warn');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]?.detail ?? '', /could not be asked: .*within a minute; its mounts are not checked/);
  assert.throws(() => process.kill(pid(), 0), /ESRCH/, 'the client is gone');
});

test('docker vm: the container\'s script ends on TERM by a handler, which a PID 1 needs, and gives its answer', async (t) => {
  // docker as a stand-in that runs the container's command here, with cat and df of its own.
  const bin = tempDir(t);
  const tool = (name: string, body: string) => writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  tool('docker', 'while [ "$1" != sh ]; do shift; done\nexec "$@"');
  tool('df', "printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/vda1 1000 600 400 60%% /vm\\n'");
  const start = () => spawn('/bin/sh', ['-c', `exec docker ${VM_PROBE}`], { env: { PATH: `${bin}:/usr/bin:/bin` }, stdio: ['ignore', 'pipe', 'inherit'], detached: true });

  tool('cat', `echo '${ROOT_MOUNT.trim()}'`);
  const well = start();
  let out = '';
  well.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  const [code] = await once(well, 'close');
  assert.deepEqual([code, parseVmAnswer(out)], [0, { macMounts: [], disk: { total: 1000, free: 400 } }]);

  tool('cat', 'echo started\nexec sleep 20');
  const hung = start();
  t.after(() => {
    try {
      process.kill(-(hung.pid ?? 0), 'SIGKILL');
    } catch {
      // Nothing left of the group.
    }
  });
  await once(hung.stdout, 'data');
  hung.kill('SIGTERM');
  // An exit code, not a signal: the default action of TERM does not exist for a PID 1.
  assert.deepEqual(await once(hung, 'exit'), [143, null]);
});

test('sessions: which role and which FR in ready/ runs with what, and why; a refused choice is a warning', () => {
  const ready = (id: string, frontmatter?: string) => [`docs/features/ready/${id}-a-small-feature.md`, Buffer.from(frText({ id, ...(frontmatter ? { frontmatter } : {}) }))] as const;
  const files = new Map([ready('0001', 'build: { model: sonnet, effort: low }'), ready('0002'), ready('0003', 'build: { effort: max }')]);

  // No build_allowed: an FR chooses freely; the profile's build is the default.
  const open = parseProfile(profileText('sessions:\n  review: { model: sonnet, effort: medium }'));
  // The table's rows say the same as the details; checked once below.
  const plain = (checks: readonly Check[]) => checks.map(({ row: _row, ...check }) => check);
  assert.deepEqual(plain(sessionChecks(open, buildFrSet(files, open))), [
    { area: 'sessions', level: 'ok', detail: 'pick: sonnet, effort medium; chooses the next FR, never chosen by an FR' },
    {
      area: 'sessions',
      level: 'ok',
      detail: 'build: opus, effort high for an FR without build: in its frontmatter; an FR may choose any model and effort with build: in its frontmatter',
      hint: 'the default and the limits are sessions.build, build_allowed and build_allowed_by_agent in .claude/egon.md, changed through a pull request; /egon:new asks each FR for its own',
    },
    {
      area: 'sessions',
      level: 'ok',
      detail: 'review: sonnet, effort medium, never chosen by an FR; /code-review low up to 50 changed lines, medium up to 400, high above',
      hint: 'the default builds with opus, the review runs sonnet: a review that sees less than the build may miss what it did; sessions.review in .claude/egon.md',
    },
    { area: 'sessions', level: 'ok', detail: 'FR 0001 builds with sonnet, effort low (its frontmatter)' },
    { area: 'sessions', level: 'ok', detail: "FR 0002 builds with opus, effort high (the profile's default; no build: in its frontmatter)" },
    { area: 'sessions', level: 'ok', detail: "FR 0003 builds with opus, effort max (its frontmatter, the model the profile's default)" },
    { area: 'sessions', level: 'ok', detail: "every session compacts its context at 1M tokens at most, or at its model's window (sessions.compact_window)" },
  ]);

  // A limit: what it leaves out is not taken, and doctor says so with the way out.
  assert.deepEqual(sessionChecks(open, buildFrSet(files, open))[3]?.row, { name: 'FR 0001', model: 'sonnet', effort: 'low', note: 'its frontmatter' });
  const limited = parseProfile(profileText('sessions:\n  build: { model: sonnet, effort: medium }\n  build_allowed:\n    model: [sonnet]\n    effort: [low, medium]'));
  const checks = sessionChecks(limited, buildFrSet(files, limited));
  assert.match(checks[1]?.detail ?? '', /an FR may choose model sonnet and effort low, medium with build: in its frontmatter$/);
  assert.equal(checks[2]?.hint, undefined, 'the review sees as much as the build');
  assert.deepEqual(plain(checks.slice(3)), [
    { area: 'sessions', level: 'ok', detail: 'FR 0001 builds with sonnet, effort low (its frontmatter)' },
    { area: 'sessions', level: 'ok', detail: "FR 0002 builds with sonnet, effort medium (the profile's default; no build: in its frontmatter)" },
    {
      area: 'sessions',
      level: 'warn',
      detail: 'FR 0003 asks for build: sonnet, effort max, which sessions.build_allowed does not allow: egon does not take it',
      fix: 'allow it in sessions.build_allowed of .claude/egon.md (a pull request), or change build: in the FR',
    },
    { area: 'sessions', level: 'ok', detail: "every session compacts its context at 1M tokens at most, or at its model's window (sessions.compact_window)" },
  ]);
  assert.match(formatChecks(checks), /\n {2}hint: the default and the limits are sessions\.build/);
  assert.match(formatChecks(checks), /\n {2}FR 0001 +sonnet +low +its frontmatter\n/);
  assert.match(formatChecks(checks), /✓ sessions +every session compacts its context at 1M tokens/);
  // auto: Claude Code's own default, and that it moved.
  const auto = parseProfile(profileText('sessions:\n  compact_window: auto'));
  assert.match(sessionChecks(auto, buildFrSet(new Map(), auto)).at(-1)?.detail ?? '', /Claude Code's own default says \(sessions\.compact_window: auto\); that default changed without notice in Claude Code 2\.1\.334$/);
  // egon's own FRs within a narrower limit of their own.
  const team = parseProfile(profileText('sessions:\n  build_allowed_by_agent:\n    model: [sonnet]'));
  assert.match(sessionChecks(team, buildFrSet(new Map(), team))[1]?.detail ?? '', /an FR may choose any model and effort with build: in its frontmatter; one egon writes, model sonnet and effort any$/);
});

test('settings lost, Keychain kept (a fresh clone): doctor names the lines for the token and the app, not a new one', async (t) => {
  const attributes = (service: string, account: string) =>
    `keychain: "/Users/mini/Library/Keychains/login.keychain-db"\nversion: 512\nclass: "genp"\nattributes:\n    "acct"<blob>="${account}"\n    "cdat"<timedate>=0x32303236313230353138333432335A00  "20261205183423Z\\000"\n    "svce"<blob>="${service}"\n`;
  const { runner, calls } = fakeRunner(async (call) => {
    const service = call.args[call.args.indexOf('-s') + 1];
    if (call.args.includes('-w')) return result('', 44);
    if (service === 'egon-claude-token' && call.args.includes('boris')) return result(attributes('egon-claude-token', 'boris'));
    if (service === 'egon-github-app-key') return result(attributes('egon-github-app-key', '6011685'));
    if (call.args[0] === 'show-keychain-info') return result('Keychain "<NULL>" no-timeout\n');
    return result('', 44);
  });
  const s = await setup(t, { profile: profileText('identity: app\ncommands:\n  verify: "true"'), local: '---\nchannels:\n  local:\n    notify: "off"\n---\n' });
  const checks = await doctor(s.ctx, { keychain: new Keychain({}, runner), userSettings: s.userSettings, connect: s.connect, repoName: { owner: 'o', name: 'r' } });
  assert.deepEqual(find(checks, 'claude token'), [
    {
      area: 'claude token',
      level: 'error',
      detail: 'the Keychain holds a Claude token (egon-claude-token, account boris, stored 2026-12-05), but .claude/egon.local.md does not name it',
      fix: 'record it in .claude/egon.local.md: claude_token: keychain and claude_token_created: "2026-12-05" (the day the token was made); /egon:setup does it after a yes',
    },
  ]);
  assert.deepEqual(find(checks, 'github app'), [
    {
      area: 'github app',
      level: 'error',
      detail: 'the Keychain holds the key of GitHub App 6011685 (egon-github-app-key), but .claude/egon.local.md names no app',
      fix: 'record it in .claude/egon.local.md: app_id: "6011685" and app_key: keychain; /egon:setup does it after a yes',
    },
  ]);
  assert.ok(calls.filter((c) => c.args[0] === 'find-generic-password').every((c) => !c.args.includes('-w')), 'what is said about the items, never their values');
});

test('a sound setup: no errors; the missing pin and the missing shortcut are warnings with their fix', async (t) => {
  const s = await setup(t);
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.deepEqual(checks.filter((c) => c.level === 'error'), []);
  assert.match(find(checks, 'claude token')[0]?.detail ?? '', /in the Keychain \(not shown\), valid until 2027-12-01/);
  assert.match(find(checks, 'gh')[0]?.detail ?? '', /logged in/);
  assert.equal(find(checks, 'notifications')[0]?.detail, 'off, and the bell');
  assert.equal(find(checks, 'base protection')[0]?.level, 'ok');
  assert.equal(find(checks, 'plugin')[0]?.level, 'warn');
  assert.equal(find(checks, 'shortcut')[0]?.level, 'warn');
  assert.match(find(checks, 'shortcut')[0]?.fix ?? '', /templates\/egon-shim to ~\/\.local\/bin\/egon/);
  assert.ok(!JSON.stringify(checks).includes('sk-ant'), 'the token is never shown');
  assert.match(formatChecks(checks), /\n0 errors, 2 warnings$/);
  // Warnings alone leave no step: a person may keep them.
  assert.doesNotMatch(formatChecks(checks, { turn: true }), /Your turn/);
});

test('doctor for a person: errors end in the block "Your turn", with /egon:setup; never for the core', () => {
  const checks: Check[] = [
    { area: 'gh', level: 'ok', detail: 'logged in' },
    { area: 'claude token', level: 'error', detail: 'no long-lived token', fix: 'in your own terminal: claude setup-token, then egon secret claude-token' },
    { area: 'plugin', level: 'warn', detail: 'not pinned', fix: 'pin a tag' },
  ];
  const turn = yourTurn({
    where: 'In Claude Code, in this checkout:',
    steps: [{ say: '/egon:setup goes through the 1 error and 1 warning with you, one at a time:', copy: ['/egon:setup'] }],
    after: 'Or fix each as its fix: line says, then check again with egon doctor',
  });
  assert.ok(formatChecks(checks, { turn: true }).endsWith(`1 error, 1 warning\n${turn.join('\n')}`), formatChecks(checks, { turn: true }));
  // The core's doctor in an autonomous project: egon host install says what comes next.
  assert.match(formatChecks(checks), /\n1 error, 1 warning$/);
});

test('doctor for a person: what needs attention first, with its fix; then every group, a mark per check', () => {
  const checks: Check[] = [
    { area: 'gh', level: 'ok', detail: 'logged in' },
    { area: 'claude token', level: 'error', detail: 'no long-lived token', fix: 'in your own terminal: claude setup-token, then egon secret claude-token' },
    { area: 'plugin', level: 'warn', detail: 'not pinned', fix: 'pin a tag' },
    { area: 'sessions', level: 'ok', detail: 'pick: sonnet, effort low', row: { name: 'pick', model: 'sonnet', effort: 'low', note: 'chooses the next FR' } },
    { area: 'sessions', level: 'ok', detail: 'build: opus, effort high', row: { name: 'build', model: 'opus', effort: 'high', note: 'for an FR without build:' }, hint: 'limits in .claude/egon.md' },
    { area: 'something new', level: 'ok', detail: 'there' },
  ];
  assert.equal(
    formatChecks(checks, { title: 'repo', width: 60 }),
    [
      'egon doctor · repo · 1 error, 1 warning',
      '',
      'Needs attention',
      '  ✗ claude token   no long-lived token',
      '                   fix: in your own terminal: claude',
      '                        setup-token, then egon secret',
      '                        claude-token',
      '  ! plugin         not pinned',
      '                   fix: pin a tag',
      '',
      'This Mac',
      '  ✓ gh             logged in',
      '  ✗ claude token   no long-lived token',
      '',
      'Repository',
      '  ! plugin         not pinned',
      '',
      'Sessions  model   effort',
      '  pick    sonnet  low     chooses the next FR',
      '  build   opus    high    for an FR without build:',
      '  hint: limits in .claude/egon.md',
      '',
      'Other',
      '  ✓ something new  there',
      '',
      '1 error, 1 warning',
    ].join('\n'),
  );
  // On a terminal: the marks and headings in colour; NO_COLOR leaves them plain.
  const coloured = formatChecks(checks, { color: true });
  assert.match(coloured, /\x1b\[31m✗\x1b\[0m claude token/);
  assert.match(coloured, /\x1b\[1mNeeds attention\x1b\[0m/);
  assert.doesNotMatch(formatChecks(checks), /\x1b\[/);
});

test('specs: doctor says how many, and names one the core cannot read (ADR-011)', async (t) => {
  const run = async (s: Awaited<ReturnType<typeof setup>>) => find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'specs')[0];
  const none = await run(await setup(t));
  assert.equal(none?.level, 'ok');
  assert.match(none?.detail ?? '', /^none in docs\/specs\/ yet/);
  const good = '# Jobs\n\n## Purpose\n\nP.\n\n## Requirements\n';
  const started = '# Mail\n\nStarted by FR 0004: describes what FRs added since; /egon:specs completes what was there before.\n\n## Purpose\n\nP.\n\n## Requirements\n';
  const counted = await run(await setup(t, { files: { 'docs/specs/jobs/spec.md': good, 'docs/specs/mail/spec.md': started } }));
  assert.equal(counted?.level, 'ok');
  assert.equal(counted?.detail, '2 in docs/specs/, each readable; 1 not complete yet (a line "Started by FR …"): /egon:specs completes them');
  // A purpose still the placeholder, as OpenSpec flags it.
  const tbd = '# Queue\n\n## Purpose\n\nTBD - created by FR 0005. Update Purpose after merge.\n\n## Requirements\n';
  const unwritten = await run(await setup(t, { files: { 'docs/specs/jobs/spec.md': good, 'docs/specs/queue/spec.md': tbd } }));
  assert.equal(unwritten?.level, 'ok');
  assert.equal(unwritten?.detail, '2 in docs/specs/, each readable; 1 without a purpose yet: /egon:specs writes it');
  const broken = await run(await setup(t, { files: { 'docs/specs/jobs/spec.md': good, 'docs/specs/mail/spec.md': '# Mail\n\n## Requirements\n' } }));
  assert.equal(broken?.level, 'warn');
  assert.match(broken?.detail ?? '', /the core cannot read docs\/specs\/mail\/spec\.md:3: '## Requirements' comes after '## Purpose'/);
  const off = await setup(t, { profile: profileText('commands:\n  verify: "true"\npaths:\n  specs: off') });
  assert.equal(await run(off), undefined);
  // The folder keeps a .gitkeep, and with areas each area's folder (ADR-011 §2.1).
  const areas = await setup(t, { profile: profileText('commands:\n  verify: "true"\nareas: [web]'), files: { 'docs/features/draft/web/.gitkeep': '', 'docs/features/ready/web/.gitkeep': '' } });
  const keep = find(await doctor(areas.ctx, { keychain: areas.keychain, userSettings: areas.userSettings, connect: areas.connect }), 'specs');
  assert.equal(keep[0]?.level, 'warn');
  assert.match(keep[0]?.detail ?? '', /^missing on origin\/main: docs\/specs\/web\/\.gitkeep; without it the specs folder does not exist/);
  assert.match(keep[0]?.fix ?? '', /\/egon:setup does it/);
});

test('fr folders: draft/ and ready/, and their areas, keep a .gitkeep, or they vanish once empty', async (t) => {
  const s = await setup(t);
  assert.equal(find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'fr folders')[0]?.level, 'ok');

  const a = await setup(t, { profile: profileText('commands:\n  verify: "true"\nareas: [web, api]'), files: { 'docs/features/ready/web/.gitkeep': '', 'docs/features/draft/web/.gitkeep': '' } });
  const check = find(await doctor(a.ctx, { keychain: a.keychain, userSettings: a.userSettings, connect: a.connect }), 'fr folders')[0];
  assert.equal(check?.level, 'warn');
  assert.match(check?.detail ?? '', /^missing on origin\/main: docs\/features\/draft\/api\/\.gitkeep, docs\/features\/ready\/api\/\.gitkeep; without it a folder vanishes once it is empty/);
  assert.match(check?.fix ?? '', /add these empty files through a pull request; \/egon:setup does it/);
});

test('no token, no channel, nothing excluded: an error and warnings, each with its fix', async (t) => {
  const s = await setup(t, { local: '---\noperation: attended\n---\n', exclude: false });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  const token = find(checks, 'claude token')[0];
  assert.equal(token?.level, 'error');
  assert.equal(token?.fix, 'in your own terminal: claude setup-token, then egon secret claude-token; it asks for the token, hidden, and notes it in .claude/egon.local.md');
  assert.equal(find(checks, 'channels')[0]?.level, 'warn');
  const exclude = find(checks, 'git exclude')[0];
  assert.equal(exclude?.level, 'warn');
  assert.match(exclude?.fix ?? '', /printf '%s\\n' '\.egon\/' '\.claude\/egon\.local\.md' >> .*info\/exclude/);
});

test('a token named but not in the Keychain is an error', async (t) => {
  const s = await setup(t, { token: '' });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.match(find(checks, 'claude token')[0]?.detail ?? '', /the Keychain has no item egon-claude-token for boris/);
  // The error's own steps are the fix (2026-12-06).
  assert.equal(find(checks, 'claude token')[0]?.fix, 'Store the token; it asks for it, hidden: egon secret claude-token');
});

test('a user-scope install, an apiKeyHelper and a wrong pin are errors', async (t) => {
  const pin = JSON.stringify({ extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'bmoers/egon', ref: 'v0.0.9' } } }, enabledPlugins: { 'egon@egon': true } });
  const s = await setup(t, { files: { '.claude/settings.json': pin } });
  writeFileSync(s.userSettings, JSON.stringify({ enabledPlugins: { 'egon@egon': true } }));
  writeFileSync(join(s.repo.work, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: '/bin/key' }));
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  const plugin = find(checks, 'plugin');
  assert.deepEqual(plugin.map((c) => c.level), ['error', 'error']);
  assert.match(plugin[0]?.detail ?? '', /pinned: v0\.0\.9/);
  assert.match(plugin[1]?.detail ?? '', /enabled in the user scope/);
  assert.match(find(checks, 'api key helper')[0]?.detail ?? '', /apiKeyHelper in \.claude\/settings\.json in the checkout/);
});

test('the pin of this version is fine', async (t) => {
  const { version } = JSON.parse(readFileSync(join(loadConfig({}).pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')) as { version: string };
  const pin = JSON.stringify({ extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'bmoers/egon', ref: `v${version}` } } } });
  const s = await setup(t, { files: { '.claude/settings.json': pin } });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.equal(find(checks, 'plugin')[0]?.level, 'ok');
});

test('autonomous needs a channel besides the terminal, and the repository where egon host install puts it', async (t) => {
  const s = await setup(t, { local: '---\noperation: autonomous\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n' });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.equal(find(checks, 'agent')[0]?.level, 'error');
  assert.match(find(checks, 'agent')[0]?.detail ?? '', /operation: autonomous needs the repository at \/var\/egon\/<project>\/repo/);
  assert.match(find(checks, 'channels').find((c) => c.level === 'error')?.detail ?? '', /needs at least one channel besides the terminal/);
});

// FR 0037 R1.2
test('channels.command counts as no channel: autonomous with it alone is an error, and a warning says egon does not send over it', async (t) => {
  const head = '---\noperation: autonomous\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n';
  const channels = async (local: string) => {
    const s = await setup(t, { local });
    return find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'channels');
  };
  const none = (await channels(`${head}---\n`)).filter((c) => c.level === 'error');
  const alone = await channels(`${head}channels:\n  command: /usr/local/bin/notify\n---\n`);
  assert.equal(none.length, 1);
  assert.deepEqual(alone.filter((c) => c.level === 'error'), none);
  assert.ok(alone.some((c) => c.level === 'warn' && /egon does not send over channels\.command yet/.test(c.detail)));
});

// FR 0037 R1.3, R1.4
test('channels.command beside one that works: a warning that names what works, and no error; without it, no word of it', async (t) => {
  const withCommand = await setup(t, { local: LOCAL_OK.replace('channels:\n', 'channels:\n  command: /usr/local/bin/notify\n') });
  const checks = await doctor(withCommand.ctx, { keychain: withCommand.keychain, userSettings: withCommand.userSettings, connect: withCommand.connect });
  assert.deepEqual(find(checks, 'local settings').filter((c) => c.level === 'error'), []);
  const channels = find(checks, 'channels');
  assert.deepEqual(channels.map((c) => c.level), ['warn']);
  assert.match(channels[0]?.detail ?? '', /egon does not send over channels\.command yet/);
  assert.match(channels[0]?.fix ?? '', /channels\.local/);
  assert.match(channels[0]?.fix ?? '', /channels\.telegram/);

  const without = await setup(t);
  const plain = await doctor(without.ctx, { keychain: without.keychain, userSettings: without.userSettings, connect: without.connect });
  assert.ok(!find(plain, 'channels').some((c) => `${c.detail} ${c.fix ?? ''}`.includes('channels.command')));
});

test('autonomous: no gh login of its own and no shortcut, since the core acts as the app and the daemon starts egon by its path', async (t) => {
  const s = await setup(t, { local: '---\noperation: autonomous\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n', ghLogin: false });
  // A commit on origin the core's repository has not fetched yet: autonomous, nothing else
  // fetches before the daemon runs (live, 2026-12-04: a pin one release behind).
  const other = join(tempDir(t), 'other');
  await s.repo.git.out(['clone', '--quiet', s.repo.origin, other], { cwd: tempDir(t) });
  writeFileSync(join(other, 'x.txt'), 'x\n');
  await s.repo.git.out(['add', 'x.txt'], { cwd: other });
  await s.repo.git.out(['commit', '--quiet', '-m', 'chore: x'], { cwd: other });
  await s.repo.git.out(['push', '--quiet', 'origin', 'main'], { cwd: other });
  const head = await s.repo.git.out(['rev-parse', 'HEAD'], { cwd: other });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.deepEqual(find(checks, 'origin').map((c) => [c.level, c.detail]), [['ok', 'fetched: the checks below read what GitHub has']]);
  assert.equal(await s.repo.git.out(['rev-parse', 'origin/main'], { cwd: s.repo.work }), head);
  assert.deepEqual(find(checks, 'gh').map((c) => [c.level, c.detail]), [['ok', 'gh version 2.106.0; no login of its own: autonomous, the core acts as the GitHub App']]);
  assert.ok(!s.gh.calls.some((c) => c.args[0] === 'auth'), 'gh auth status is not asked');
  assert.deepEqual(find(checks, 'shortcut'), []);

  const attended = await setup(t, { ghLogin: false });
  const without = await doctor(attended.ctx, { keychain: attended.keychain, userSettings: attended.userSettings, connect: attended.connect });
  assert.deepEqual(find(without, 'origin'), [], 'attended, doctor only reads');
  assert.deepEqual(find(without, 'gh').map((c) => [c.level, c.fix]), [['error', 'gh auth login (in your own terminal)']]);
  assert.equal(find(without, 'shortcut')[0]?.level, 'warn');
});

test('shortcut: the current copy is fine; an older one, without sudo for egon host, is named with how to update it', async (t) => {
  const template = readFileSync(join(import.meta.dirname, '..', 'templates', 'egon-shim'), 'utf8');
  const bin = tempDir(t);
  const s = await setup(t);
  const path = `${bin}:${s.ctx.config.env['PATH'] ?? ''}`;
  Object.assign(s.ctx.config.env, { PATH: path });
  writeFileSync(join(bin, 'egon'), template, { mode: 0o755 });
  const current = find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'shortcut');
  assert.deepEqual(current.map((c) => c.level), ['ok']);
  // A later release's text, as another project on this machine may have installed: still fine.
  writeFileSync(join(bin, 'egon'), `${template}# a comment of a later release\n`);
  assert.deepEqual(find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'shortcut').map((c) => c.level), ['ok']);
  // A newer number, from a later release another project installed: fine too.
  writeFileSync(join(bin, 'egon'), template.replace(/^# egon-shim \d+$/m, '# egon-shim 9'));
  assert.deepEqual(find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'shortcut').map((c) => c.level), ['ok']);
  // Before v0.12 the shortcut had no number and no sudo for egon host.
  writeFileSync(join(bin, 'egon'), template.replace(/^# egon-shim \d+\n/m, '').replace(/\nif \[ "\$1" = host \][\s\S]*?\nfi\n/, '\n'));
  const older = find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'shortcut');
  assert.deepEqual(older.map((c) => c.level), ['warn']);
  assert.match(older[0]?.detail ?? '', /is an older copy of the shortcut \(egon-shim 1, this release's is 4\)$/);
  assert.match(older[0]?.fix ?? '', /^egon update renews it; or copy .*templates\/egon-shim to .*\/egon \(\/egon:setup does it after a yes\)$/);
});

test('codeowners: the agent configuration at any depth; a rule at the root only does not cover', () => {
  assert.deepEqual(codeownersGaps(''), ['.claude/', 'CLAUDE.md', 'AGENTS.md', '.mcp.json']);
  assert.deepEqual(codeownersGaps('.claude/ @bo\nCLAUDE.md @bo\n**/AGENTS.md @bo\n.mcp.json @bo # mine\n'), []);
  assert.deepEqual(codeownersGaps('/.claude/ @bo\n**/.claude/** @bo'), ['CLAUDE.md', 'AGENTS.md', '.mcp.json']);
  assert.deepEqual(codeownersGaps('/.claude/ @bo'), ['.claude/', 'CLAUDE.md', 'AGENTS.md', '.mcp.json']);
  assert.deepEqual(codeownersGaps('CLAUDE.md\n'), ['.claude/', 'CLAUDE.md', 'AGENTS.md', '.mcp.json'], 'a rule without an owner covers nothing');
});

test('telegram: the bot of the token, no webhook; a wrong bot and a webhook are errors; the token is never shown', async (t) => {
  const answers = { username: 'sandbox_bot', url: '', groups: false };
  const urls: string[] = [];
  const http: Fetch = async (url) => {
    urls.push(url);
    const method = url.split('/').pop();
    const result = method === 'getMe' ? { id: 1, is_bot: true, username: answers.username, can_join_groups: answers.groups } : { url: answers.url };
    return { status: 200, text: async () => JSON.stringify({ ok: true, result }) };
  };
  const local = LOCAL_OK.replace('channels:\n', 'channels:\n  telegram:\n    user_id: "4242"\n    bot: sandbox_bot\n');
  const s = await setup(t, { local, http });
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect, repoName: { owner: 'o', name: 'r' } };
  const ok = find(await doctor(s.ctx, opts), 'telegram');
  assert.deepEqual(ok.map((c) => c.level), ['ok']);
  assert.match(ok[0]?.detail ?? '', /bot @sandbox_bot \(token in the Keychain, not shown\); answers only from user 4242/);
  assert.ok(urls.every((u) => u.startsWith('https://api.telegram.org/bot')));

  // A bot that may join groups: a warning with the way to keep it out (Bot API 10.5, getMe).
  answers.groups = true;
  assert.deepEqual(find(await doctor(s.ctx, opts), 'telegram').slice(1), [
    { area: 'telegram', level: 'warn', detail: '@sandbox_bot can be added to groups; egon takes nothing from them, so no one needs to', fix: 'in Telegram, @BotFather: /setjoingroups, choose @sandbox_bot, then Disable' },
  ]);
  answers.groups = false;

  answers.username = 'other_bot';
  answers.url = 'https://example.test/hook';
  const bad = find(await doctor(s.ctx, opts), 'telegram');
  assert.deepEqual(bad.map((c) => c.level), ['error', 'error']);
  assert.match(bad[0]?.detail ?? '', /the token belongs to @other_bot, not to @sandbox_bot/);
  assert.match(bad[1]?.detail ?? '', /webhook/);
  assert.ok(!JSON.stringify(bad).includes('sk-ant'));
});

test('telegram in a group (ADR-008 §2.2): the bot reads no talk, the group is not public, readers against answerers; a supergroup names its new ID', async (t) => {
  const world = { privacyOff: false, admin: false, public: false, moved: false, members: 6 };
  const http: Fetch = async (url, init) => {
    const method = url.split('/').pop();
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    const ok = (result: unknown) => ({ status: 200, text: async () => JSON.stringify({ ok: true, result }) });
    if (method === 'getChat' && world.moved) {
      return { status: 400, text: async () => JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: group chat was upgraded to a supergroup chat', parameters: { migrate_to_chat_id: -100999 } }) };
    }
    if (method === 'getMe') return ok({ id: 1, is_bot: true, username: 'sandbox_bot', can_join_groups: true, can_read_all_group_messages: world.privacyOff });
    if (method === 'getChat') return ok({ id: body['chat_id'], type: 'supergroup', title: 'egon team', ...(world.public ? { username: 'egonteam' } : {}) });
    if (method === 'getChatMember') return ok({ status: world.admin ? 'administrator' : 'member' });
    if (method === 'getChatMemberCount') return ok(world.members);
    return ok({ url: '' });
  };
  const local = LOCAL_OK.replace('channels:\n', 'channels:\n  telegram:\n    chat_id: "-1005"\n    people:\n      bo: "4242"\n      anna: "77"\n    bot: sandbox_bot\n');
  const s = await setup(t, { local, http });
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect, repoName: { owner: 'o', name: 'r' } };
  const fine = find(await doctor(s.ctx, opts), 'telegram');
  assert.deepEqual(fine.map((c) => c.level), ['ok', 'ok'], 'no warning for can_join_groups with a group');
  assert.match(fine[0]?.detail ?? '', /answers only from bo, anna, in the group -1005/);
  assert.equal(fine[1]?.detail, 'group "egon team" with 6 members, the bot among them; 2 may answer, and everyone in it reads the questions');
  assert.match(fine[1]?.hint ?? '', /\/setjoingroups/);

  Object.assign(world, { privacyOff: true, admin: true, public: true });
  const open = find(await doctor(s.ctx, opts), 'telegram').filter((c) => c.level === 'error');
  assert.deepEqual(open.map((c) => c.detail), [
    '@sandbox_bot has privacy mode off: it would get everything said in the group',
    'the group "egon team" is public (@egonteam): anyone could read egon\'s questions there',
    '@sandbox_bot is an administrator of the group "egon team": it would get everything said there',
  ]);

  Object.assign(world, { privacyOff: false, admin: false, public: false, moved: true });
  const moved = find(await doctor(s.ctx, opts), 'telegram').filter((c) => c.level === 'error');
  assert.deepEqual(moved.map((c) => [c.detail, c.fix]), [
    ['the group is a supergroup now, with the chat ID -100999: set channels.telegram.chat_id to "-100999" in .claude/egon.local.md', 'chat_id: "-100999" under channels.telegram in .claude/egon.local.md'],
  ]);
});

test('telegram: an autonomous project of the same repository polls the bot too: a warning', async (t) => {
  const http: Fetch = async (url) => {
    const method = url.split('/').pop();
    const result = method === 'getMe' ? { id: 1, is_bot: true, username: 'sandbox_bot' } : { url: '' };
    return { status: 200, text: async () => JSON.stringify({ ok: true, result }) };
  };
  const local = LOCAL_OK.replace('channels:\n', 'channels:\n  telegram:\n    user_id: "4242"\n    bot: sandbox_bot\n');
  const s = await setup(t, { local, http });
  const dscl = (marked: string): Runner => async (command, args) =>
    command === 'dscl' && args[2] === '/Users' && args[3] === 'Comment' ? { code: 0, signal: null, timedOut: false, stdout: marked, stderr: '', stdoutBytes: Buffer.from(marked) } : { code: 0, signal: null, timedOut: false, stdout: '', stderr: '', stdoutBytes: Buffer.alloc(0) };
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect, repoName: { owner: 'o', name: 'r' } };
  const alone = find(await doctor(s.ctx, { ...opts, run: dscl('_egon_x-y    egon:x/y:core\n') }), 'telegram');
  assert.deepEqual(alone.map((c) => c.level), ['ok']);
  const both = find(await doctor(s.ctx, { ...opts, run: dscl('_egon_o-r    egon:o/r:core\n_egon_o-r_agent    egon:o/r:agent\n') }), 'telegram');
  if (process.platform !== 'darwin') return;
  assert.deepEqual(both.map((c) => c.level), ['ok', 'warn']);
  assert.match(both[1]?.detail ?? '', /_egon_o-r runs this repository autonomously on this Mac and polls the same bot/);
});

test('telegram: no token in the Keychain is an error with the command to store it', async (t) => {
  const local = LOCAL_OK.replace('channels:\n', 'channels:\n  telegram:\n    user_id: "4242"\n');
  const s = await setup(t, { local });
  const keychain = new Keychain({}, fakeRunner(async (call) => (call.args.includes('egon-telegram-token') ? result('', 44) : result('sk-ant-oat01-x\n'))).runner);
  const checks = await doctor(s.ctx, { keychain, userSettings: s.userSettings, connect: s.connect, repoName: { owner: 'o', name: 'r' } });
  const telegram = find(checks, 'telegram')[0];
  assert.equal(telegram?.level, 'error');
  assert.equal(telegram?.fix, 'Store it; it asks for the token, hidden, and checks it with Telegram: egon secret telegram-token');
});

test('the Claude token in a file: read there and named; a file others can read is an error', async (t) => {
  const path = secretFile(secretsDir(t), 'claude-token', 'sk-ant-oat01-file\n');
  // token '': the Keychain has nothing, so an ok can only come from the file.
  const s = await setup(t, { local: LOCAL_OK.replace('claude_token: keychain', `claude_token: file:${path}`), token: '' });
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect };
  const ok = find(await doctor(s.ctx, opts), 'claude token')[0];
  assert.equal(ok?.level, 'ok');
  assert.equal(ok?.detail, `in ${path} (not shown), valid until 2027-12-01`);
  chmodSync(path, 0o644);
  const open = find(await doctor(s.ctx, opts), 'claude token')[0];
  assert.equal(open?.level, 'error');
  assert.ok(open?.detail.includes(`${path} can be read by others (mode 0644)`), open?.detail);
  assert.equal(open?.fix, `Close it to others: chmod 600 ${path}`);
  assert.ok(!JSON.stringify(open).includes('sk-ant-oat01-file'));
});

test('telegram: the token in a file is read there and named; without user_id an error that names egon telegram link', async (t) => {
  const http: Fetch = async (url) => {
    const method = url.split('/').pop();
    const result = method === 'getMe' ? { id: 1, is_bot: true, username: 'sandbox_bot' } : { url: '' };
    return { status: 200, text: async () => JSON.stringify({ ok: true, result }) };
  };
  const path = secretFile(secretsDir(t), 'telegram', 'tg-token-from-file\n');
  const local = (lines: string) => LOCAL_OK.replace('channels:\n', `channels:\n  telegram:\n${lines}    token: file:${path}\n`);
  const s = await setup(t, { local: local('    user_id: "4242"\n'), http, token: '' });
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect, repoName: { owner: 'o', name: 'r' } };
  const ok = find(await doctor(s.ctx, opts), 'telegram');
  assert.deepEqual(ok.map((c) => c.level), ['ok']);
  assert.ok(ok[0]?.detail.includes(`bot @sandbox_bot (token in ${path}, not shown)`), ok[0]?.detail);

  writeFileSync(join(s.repo.work, '.claude', 'egon.local.md'), local(''));
  const none = find(await doctor(s.ctx, opts), 'telegram');
  assert.deepEqual(none.map((c) => c.level), ['error']);
  assert.match(none[0]?.detail ?? '', /channels\.telegram has no user_id/);
  assert.equal(none[0]?.fix, 'egon telegram link, then user_id in .claude/egon.local.md');
});

test('base protection: a code owner review that survives a push is an error; dismissed on push is fine', async (t) => {
  const s = await setup(t);
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect };
  s.rules([{ type: 'pull_request', parameters: { require_code_owner_review: true, dismiss_stale_reviews_on_push: false } }]);
  const bad = find(await doctor(s.ctx, opts), 'base protection');
  assert.ok(bad.some((c) => c.level === 'error' && /keeps approvals after a push/.test(c.detail) && /dismiss_stale_reviews_on_push: true/.test(c.fix ?? '')));
  s.rules([{ type: 'pull_request', parameters: { require_code_owner_review: true, dismiss_stale_reviews_on_push: true } }]);
  assert.deepEqual(find(await doctor(s.ctx, opts), 'base protection').map((c) => c.level), ['ok']);
});

// FR 0019, R6.1
test('base protection: with auto-unprotected on a base without protection, a warning that names the checks', async (t) => {
  const s = await setup(t, { profile: profileText('merge: auto-unprotected\nrequired_checks: [ci]\ncommands:\n  verify: "true"') });
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect };
  s.fake.protection = { protected: false, requiredChecks: [] };
  const checks = find(await doctor(s.ctx, opts), 'base protection');
  assert.deepEqual(checks.map((c) => [c.level, c.detail]), [['warn', 'main has no protection; egon merges by its own gate alone, with the checks ci (merge: auto-unprotected)']]);
  // On a protected base the value is as auto: ok, with the protection's checks and the profile's.
  s.fake.protection = { protected: true, requiredChecks: ['test'] };
  assert.deepEqual(find(await doctor(s.ctx, opts), 'base protection').map((c) => [c.level, c.detail]), [['ok', 'main is protected; required: test, ci']]);
  // A ruleset without a required check that keeps approvals after a push: the warning, and the
  // error of ADR-006 §2.2, which the unprotected values never skip.
  s.fake.protection = { protected: true, requiredChecks: [] };
  s.rules([{ type: 'pull_request', parameters: { require_code_owner_review: true, dismiss_stale_reviews_on_push: false } }]);
  const both = find(await doctor(s.ctx, opts), 'base protection');
  assert.deepEqual(both.map((c) => c.level), ['warn', 'error']);
  assert.match(both[0]?.detail ?? '', /^main has no protection with a required check; egon merges by its own gate alone/);
  assert.match(both[1]?.detail ?? '', /keeps approvals after a push: .*; egon does not merge by itself$/);
});

test('base protection: a private repository on GitHub Free, whose rules query answers 403, is a base without protection', async (t) => {
  const s = await setup(t, { profile: profileText('merge: auto-unprotected\nrequired_checks: [ci]\ncommands:\n  verify: "true"') });
  s.fake.protection = { protected: false, requiredChecks: [] };
  s.fake.rules = 'plan';
  const checks = find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'base protection');
  assert.deepEqual(checks.map((c) => [c.level, c.detail]), [['warn', 'main has no protection; egon merges by its own gate alone, with the checks ci (merge: auto-unprotected)']]);
});

// FR 0020: on a base without protection, a branch's code must not get a token that may write it.
const UNPROTECTED_PROFILE = profileText('merge: auto-unprotected\nrequired_checks: [ci]\ncommands:\n  verify: "true"');

async function ciToken(t: TestContext, workflow: string, options: { profile?: string; protection?: { protected: boolean; requiredChecks: string[] }; defaults?: 'read' | 'write' | 'forbidden' | number } = {}) {
  const s = await setup(t, { profile: options.profile ?? UNPROTECTED_PROFILE, files: { '.github/workflows/ci.yml': workflow } });
  s.fake.protection = options.protection ?? { protected: false, requiredChecks: [] };
  s.fake.workflowPermissions = options.defaults ?? 'forbidden';
  return find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'ci token');
}

// R3.1, R3.4
test('ci token: workflows that read, or the default read, are one ok', async (t) => {
  const read = await ciToken(t, 'on: pull_request\npermissions: { contents: read }\njobs:\n  ci: { runs-on: x }\n');
  assert.deepEqual(read.map((c) => [c.level, c.detail]), [['ok', "the workflows that run a branch's code have read-only tokens: .github/workflows/ci.yml"]]);
  const byDefault = await ciToken(t, 'on: pull_request\njobs:\n  ci: { runs-on: x }\n', { defaults: 'read' });
  assert.deepEqual(byDefault.map((c) => c.level), ['ok']);
});

// R3.2, R3.3
test('ci token: a job that writes, or that takes a default egon cannot read or that writes, is a warning', async (t) => {
  const write = await ciToken(t, 'on: pull_request\njobs:\n  test: { permissions: { contents: write } }\n  lint: { permissions: { contents: read } }\n');
  assert.deepEqual(write.map((c) => c.level), ['warn']);
  assert.match(write[0]?.detail ?? '', /^\.github\/workflows\/ci\.yml runs a branch's code: job\(s\) test may write the contents with the CI's token; with no protection on main, such code could push to it past egon's gate$/);
  assert.equal(write[0]?.fix, 'add "permissions: contents: read" at the top of .github/workflows/ci.yml; a job that must write goes into a workflow of its own that runs only on a push to main');
  const unread = await ciToken(t, 'on: pull_request\njobs:\n  ci: { runs-on: x }\n');
  assert.match(unread[0]?.detail ?? '', /job\(s\) ci take the repository's default, which egon's identity cannot read/);
  const writes = await ciToken(t, 'on: [push]\njobs:\n  ci: { runs-on: x }\n', { defaults: 'write' });
  assert.match(writes[0]?.detail ?? '', /job\(s\) ci take the repository's default, which is write/);
  const broken = await ciToken(t, 'on: [pull_request\n');
  assert.match(broken[0]?.detail ?? '', /^\.github\/workflows\/ci\.yml is not readable as YAML/);
  // Another failure than 403 is named as such, not as a missing permission.
  const failed = await ciToken(t, 'on: pull_request\njobs:\n  ci: { runs-on: x }\n', { defaults: 502 });
  assert.match(failed[0]?.detail ?? '', /take the repository's default, which egon could not read \(HTTP 502\)/);
});

// R3.5
test('ci token: no check with merge: auto, or on a base protected with a required check', async (t) => {
  const writer = 'on: pull_request\njobs:\n  test: { permissions: write-all }\n';
  assert.deepEqual(await ciToken(t, writer, { profile: profileText('commands:\n  verify: "true"') }), []);
  assert.deepEqual(await ciToken(t, writer, { protection: { protected: true, requiredChecks: ['ci'] } }), []);
  // A push to the base only: its code is the base's own, no check needed.
  assert.deepEqual((await ciToken(t, 'on: { push: { branches: [main] } }\njobs:\n  r: { permissions: write-all }\n')).map((c) => [c.level, c.detail]), [['ok', "no workflow on main runs a branch's code"]]);
});

test('notifications: osascript chosen on purpose is no warning', async (t) => {
  const s = await setup(t, { local: '---\nclaude_token: keychain\nclaude_token_created: 2026-12-01\nchannels:\n  local:\n    notify: osascript\n---\n' });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.deepEqual(find(checks, 'notifications').map((c) => [c.level, c.detail, c.fix]), [['ok', 'osascript, and the bell', undefined]]);
});

// terminal-notifier -diagnose (3.1) as it answered on macOS 15.7 before the app ever ran, and
// with exit 3, because it found a problem (live, 2026-12-02).
const DIAGNOSIS = (authorization: string, style: string) => `terminal-notifier 3.1.0
  bundle id           fr.julienxx.oss.terminal-notifier
  bundle path         /opt/homebrew/Cellar/terminal-notifier/3.1.0/terminal-notifier.app
  macOS               Version 15.7.4 (Build 24G517)
  NotificationCenter  running

  authorization       ${authorization}
  alerts              not supported
  alert style         ${style}
`;

async function notifierDoctor(t: TestContext, notify: string, diagnosis: string, code: number) {
  const bin = tempDir(t);
  writeFileSync(join(bin, 'terminal-notifier'), '#!/bin/sh\n');
  chmodSync(join(bin, 'terminal-notifier'), 0o755);
  const local = `---\nclaude_token: keychain\nclaude_token_created: 2026-12-01\nchannels:\n  local:\n    notify: ${notify}\n---\n`;
  const s = await setup(t, { local, env: { PATH: `${bin}:${process.env['PATH'] ?? ''}` } });
  const { runner, calls } = fakeRunner(async () => result(diagnosis, code));
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect, run: runner });
  return { check: find(checks, 'notifications')[0], calls, tn: join(bin, 'terminal-notifier') };
}

test('notifications: terminal-notifier macOS never asked about is a warning with the way to the prompt', async (t) => {
  const n = await notifierDoctor(t, 'auto', DIAGNOSIS('not requested yet', 'none'), 3);
  assert.deepEqual(n.calls.map((c) => [c.command, c.args]), [[n.tn, ['-diagnose']]]);
  assert.equal(n.check?.level, 'warn');
  assert.equal(n.check?.detail, `terminal-notifier (${n.tn}): macOS has never asked for its permission, so nothing shows; run falls back to osascript`);
  assert.equal(
    n.check?.fix,
    `register its app with LaunchServices, send one notification and allow it: ${LSREGISTER} -f '/opt/homebrew/Cellar/terminal-notifier/3.1.0/terminal-notifier.app', then '${n.tn}' -title egon -message 'Permission test'; then set its alert style to Banners in System Settings > Notifications > terminal-notifier (/egon:setup runs both after a yes); if macOS still does not ask, notify: osascript in .claude/egon.local.md`,
  );
});

test('notifications: terminal-notifier denied, or allowed without an alert style, is a warning; allowed with banners is fine', async (t) => {
  const denied = await notifierDoctor(t, 'terminal-notifier', DIAGNOSIS('denied', 'none'), 3);
  assert.equal(denied.check?.level, 'warn');
  assert.match(denied.check?.detail ?? '', /macOS answers "denied", so nothing shows$/);
  assert.match(denied.check?.fix ?? '', /or let macOS ask again: tccutil reset UserNotification 'fr\.julienxx\.oss\.terminal-notifier'$/);
  const silent = await notifierDoctor(t, 'terminal-notifier', DIAGNOSIS('authorized', 'none'), 3);
  assert.equal(silent.check?.level, 'warn');
  assert.match(silent.check?.fix ?? '', /alert style to Banners/);
  const fine = await notifierDoctor(t, 'terminal-notifier', DIAGNOSIS('authorized', 'banners'), 0);
  assert.equal(fine.check?.level, 'ok');
  assert.match(fine.check?.detail ?? '', /macOS: authorized, alert style banners$/);
});

test('notifications: a terminal-notifier without -diagnose stays ok and points to notify-test', async (t) => {
  const old = await notifierDoctor(t, 'terminal-notifier', '', 1);
  assert.equal(old.check?.level, 'ok');
  assert.match(old.check?.detail ?? '', /egon notify-test shows whether macOS lets it notify$/);
});

test('shortcut: the egon shim on PATH is fine; another egon on PATH is not it', async (t) => {
  const bin = tempDir(t);
  copyFileSync(join(loadConfig({}).pluginRoot, 'templates', 'egon-shim'), join(bin, 'egon'));
  const s = await setup(t, { env: { PATH: `${bin}:${process.env['PATH'] ?? ''}` } });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.deepEqual(find(checks, 'shortcut').map((c) => [c.level, c.detail]), [['ok', `${join(bin, 'egon')} runs the version this repository pins: egon run`]]);

  const other = tempDir(t);
  writeFileSync(join(other, 'egon'), '#!/bin/sh\necho some other egon\n');
  const o = await setup(t, { env: { PATH: `${other}:/usr/bin:/bin` } });
  const otherChecks = await doctor(o.ctx, { keychain: o.keychain, userSettings: o.userSettings, connect: o.connect });
  assert.equal(find(otherChecks, 'shortcut')[0]?.level, 'warn');
});

// --- doctor --fix (FR 0012) ----------------------------------------------------------------

/** FR 0001 in progress with its worktree, as the core lays it out; then its folder taken away. */
async function frInProgress(t: TestContext, status: Status = 'waiting_approval', options: Parameters<typeof setup>[1] = {}) {
  const s = await setup(t, options);
  const r: Repo = await locateRepo(s.ctx);
  const git = (args: string[]) => s.repo.git.out(args, { cwd: s.repo.work });
  const path = join(r.worktreesDir, '0001');
  await git(['worktree', 'add', '--quiet', '-b', 'fr/0001', path, 'HEAD']);
  writeFileSync(join(path, 'a.ts'), 'built\n');
  await s.repo.git.out(['add', 'a.ts'], { cwd: path });
  await s.repo.git.out(['commit', '--quiet', '-m', 'feat: a'], { cwd: path });
  writeFrState(r, initialFrState({ id: '0001', base: 'main', baseSha: 'b', worktree: path, startedAt: '2026-12-03T09:00:00.000Z' }));
  updateFrState(r, '0001', (x) => ({ ...x, status }), new Date('2026-12-03T10:00:00.000Z'));
  const lose = async () => {
    rmSync(path, { recursive: true, force: true });
    await git(['worktree', 'prune']);
  };
  const checks = () => doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  return { ...s, r, git, path, lose, checks };
}

const branchAt = async (w: Awaited<ReturnType<typeof frInProgress>>) => w.repo.git.out(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: w.path });

test('T1, FR 0051 R1.1: an FR in progress without its worktree is an error naming --fix; --fix recreates it from the local branch', async (t) => {
  const w = await frInProgress(t);
  await w.lose();
  const before = find(await w.checks(), 'run state').filter((c) => c.level === 'error');
  assert.equal(before.length, 1);
  assert.match(before[0]?.detail ?? '', /^FR 0001 \(waiting_approval\) has no worktree at /);
  assert.equal(before[0]?.fix, 'egon doctor --fix recreates it from fr/0001');
  assert.equal(existsSync(w.path), false, 'doctor alone changes nothing');
  const lines = await repairRunState(w.ctx, w.r);
  assert.deepEqual(lines, ['fixed: FR 0001: worktree .egon/worktrees/0001 recreated on fr/0001 (from the local branch)']);
  assert.equal(await branchAt(w), 'fr/0001');
  assert.ok(existsSync(join(w.path, 'a.ts')), 'the work of the branch is there');
  assert.deepEqual(find(await w.checks(), 'run state').filter((c) => c.level === 'error'), []);
});

test('merged, post_merge green, cut off in finish (egon host stop): no error, the next run finishes it; --fix leaves it', async (t) => {
  const w = await frInProgress(t);
  updateFrState(w.r, '0001', (x) => ({ ...x, status: 'running', postMerged: { sha: 'm', ok: true } }), new Date('2026-12-06T00:00:00.000Z'));
  // finish removed the worktree, and was cut off before the branch: still no error, no recreated worktree.
  await w.lose();
  assert.deepEqual(find(await w.checks(), 'run state').filter((c) => c.level === 'error'), []);
  assert.deepEqual(await repairRunState(w.ctx, w.r), []);
  assert.equal(existsSync(w.path), false);
  // And with the branch gone too, before it wrote complete.
  await w.git(['branch', '-D', 'fr/0001']);
  const state = find(await w.checks(), 'run state');
  assert.deepEqual(state.filter((c) => c.level === 'error'), []);
  assert.ok(state.some((c) => c.level === 'ok' && /^FR 0001 \(running\) is merged and post_merge is green; .* the next run finishes it$/.test(c.detail)), JSON.stringify(state));
  assert.deepEqual(await repairRunState(w.ctx, w.r), [], 'nothing to repair');

  // Before post_merge is green, a missing worktree with no branch is still a person's to look at.
  updateFrState(w.r, '0001', (x) => ({ ...x, postMerged: { sha: 'm', ok: false } }), new Date('2026-12-06T00:01:00.000Z'));
  assert.equal(find(await w.checks(), 'run state').filter((c) => c.level === 'error').length, 1);
});

test('T2, FR 0051 R1.2: only origin/fr/<id> left and no work in the run state: --fix creates the local branch at its commit and the worktree on it', async (t) => {
  const w = await frInProgress(t);
  await w.git(['push', '--quiet', 'origin', 'fr/0001']);
  await w.git(['fetch', '--quiet', 'origin']);
  const remote = await w.git(['rev-parse', 'refs/remotes/origin/fr/0001']);
  await w.lose();
  await w.git(['branch', '-D', 'fr/0001']);
  assert.equal(find(await w.checks(), 'run state').find((c) => c.level === 'error')?.fix, 'egon doctor --fix recreates it from origin/fr/0001');
  const lines = await repairRunState(w.ctx, w.r);
  assert.deepEqual(lines, ['fixed: FR 0001: worktree .egon/worktrees/0001 recreated on fr/0001 (from origin/fr/0001)']);
  assert.equal(await w.git(['rev-parse', 'refs/heads/fr/0001']), remote);
  assert.equal(await branchAt(w), 'fr/0001');
});

test('T3, FR 0051 R1.3: a folder in the way with only .DS_Store is replaced; one with a file of its own stays an error', async (t) => {
  const w = await frInProgress(t);
  await w.lose();
  mkdirSync(w.path, { recursive: true });
  writeFileSync(join(w.path, '.DS_Store'), 'finder');
  assert.match((await repairRunState(w.ctx, w.r))[0] ?? '', /^fixed: FR 0001/);
  assert.equal(await branchAt(w), 'fr/0001');

  const v = await frInProgress(t);
  await v.lose();
  mkdirSync(v.path, { recursive: true });
  writeFileSync(join(v.path, 'notes.txt'), 'mine');
  const error = find(await v.checks(), 'run state').find((c) => c.level === 'error');
  assert.match(error?.detail ?? '', /is not a git worktree, but holds files: notes\.txt/);
  assert.deepEqual(await repairRunState(v.ctx, v.r), [`not fixed: FR 0001: ${error?.detail.replace(/^FR 0001 \(waiting_approval\): /, '')}`]);
  assert.equal(readFileSync(join(v.path, 'notes.txt'), 'utf8'), 'mine');
});

test('T4, FR 0051 R1.4: no branch fr/<id> anywhere: nothing changes, the error stays with the reason', async (t) => {
  const w = await frInProgress(t);
  await w.lose();
  await w.git(['branch', '-D', 'fr/0001']);
  const error = find(await w.checks(), 'run state').find((c) => c.level === 'error');
  assert.match(error?.detail ?? '', /has no worktree at .* and no branch fr\/0001, here or on origin/);
  assert.deepEqual(await repairRunState(w.ctx, w.r), [`not fixed: FR 0001: no branch fr/0001, here or on origin, to recreate the worktree from`]);
  assert.equal(existsSync(w.path), false);
  assert.deepEqual(find(await w.checks(), 'run state').filter((c) => c.level === 'error').map((c) => c.fix), ["a person decides which branch holds the FR's work (egon status shows the FR)"]);
});

// --- doctor --fix and the FR's work (FR 0051) ----------------------------------------------

const BUILT_AT = '2026-12-03T09:30:00.000Z';
const VERIFIED_AT = '2026-12-03T09:40:00.000Z';
const buildSession = (endedAt: string) => ({ kind: 'build' as const, id: 's1', round: 0, startedAt: '2026-12-03T09:00:00.000Z', endedAt });

/**
 * FR 0001 as the core reserved and built it: fr/0001 starts at the reservation commit, which is
 * all origin's fr/0001 holds until a test pushes, and has one commit of work on top.
 */
async function reservedFr(t: TestContext) {
  const s = await setup(t);
  const r: Repo = await locateRepo(s.ctx);
  const git = (args: string[]) => s.repo.git.out(args, { cwd: s.repo.work });
  const path = join(r.worktreesDir, '0001');
  const inTree = (args: string[]) => s.repo.git.out(args, { cwd: path });
  await git(['worktree', 'add', '--quiet', '-b', 'fr/0001', path, 'HEAD']);
  await inTree(['commit', '--quiet', '--allow-empty', '-m', reservationMessage('0001', 'me')]);
  const reservation = await inTree(['rev-parse', 'HEAD']);
  await git(['push', '--quiet', 'origin', 'fr/0001']);
  writeFileSync(join(path, 'a.ts'), 'built\n');
  await inTree(['add', 'a.ts']);
  await inTree(['commit', '--quiet', '-m', 'feat: a']);
  const built = await inTree(['rev-parse', 'HEAD']);
  writeFrState(r, initialFrState({ id: '0001', base: 'main', baseSha: await git(['rev-parse', 'main']), reservation: { sha: reservation, instance: 'me', at: '2026-12-03T09:00:00.000Z' }, worktree: path, startedAt: '2026-12-03T09:00:00.000Z' }));
  const state = (patch: Partial<FrState>) => updateFrState(r, '0001', (x) => ({ ...x, ...patch }), new Date('2026-12-03T10:00:00.000Z'));
  state({ status: 'running' });
  const push = () => git(['push', '--quiet', 'origin', 'fr/0001']);
  /** The worktree goes, and the local branch: renamed as a block keeps it, or deleted. */
  const lose = async (keptAs?: string) => {
    rmSync(path, { recursive: true, force: true });
    await git(['worktree', 'prune']);
    await git(keptAs ? ['branch', '-m', 'fr/0001', keptAs] : ['branch', '-D', 'fr/0001']);
  };
  const checks = () => doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  const errors = async () => find(await checks(), 'run state').filter((c) => c.level === 'error');
  const branches = () => git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/fr/']);
  return { ...s, r, git, path, reservation, built, state, push, lose, checks, errors, branches };
}

/** Neither a branch nor a worktree was made; returns the one `not fixed:` line. */
async function refused(w: Awaited<ReturnType<typeof reservedFr>>): Promise<string> {
  const before = await w.branches();
  const lines = await repairRunState(w.ctx, w.r);
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.match(lines[0] ?? '', /^not fixed: FR 0001: /);
  assert.equal(await w.branches(), before);
  assert.equal(existsSync(w.path), false);
  return lines[0] ?? '';
}

test("FR 0051 R1.5: origin's branch holds the work: --fix creates fr/0001 at its commit", async (t) => {
  const w = await reservedFr(t);
  await w.push();
  w.state({ testsCommit: w.built, verified: { sha: w.built, at: VERIFIED_AT }, finalized: { sha: w.built, at: VERIFIED_AT }, reviewed: { sha: w.built, at: VERIFIED_AT, file: 'r.json', clean: true }, sessions: [buildSession(BUILT_AT)] });
  await w.lose();
  assert.equal((await w.errors())[0]?.fix, 'egon doctor --fix recreates it from origin/fr/0001');
  assert.deepEqual(await repairRunState(w.ctx, w.r), ['fixed: FR 0001: worktree .egon/worktrees/0001 recreated on fr/0001 (from origin/fr/0001)']);
  assert.equal(await w.git(['rev-parse', 'refs/heads/fr/0001']), w.built);
  assert.equal(await w.repo.git.out(['rev-parse', 'HEAD'], { cwd: w.path }), w.built);
});

test('FR 0051 R1.6: origin has the reservation alone and the work is on a kept branch: nothing is made, and it is named', async (t) => {
  const w = await reservedFr(t);
  w.state({ verified: { sha: w.built, at: VERIFIED_AT }, finalized: { sha: w.built, at: VERIFIED_AT }, sessions: [buildSession(BUILT_AT)] });
  await w.lose('fr/0001-blocked-1');
  const line = await refused(w);
  assert.ok(line.includes(w.built.slice(0, 7)), line);
  assert.match(line, /fr\/0001-blocked-1/);
  const [error] = await w.errors();
  assert.equal(line, `not fixed: FR 0001: ${error?.detail.replace(/^FR 0001 \(running\) has no worktree at [^:]*: /, '')}`, 'the check gives the same reason');
  assert.equal(error?.fix, "a person decides which branch holds the FR's work; where it is fr/0001-blocked-1: git branch -m fr/0001-blocked-1 fr/0001, then egon doctor --fix");
  assert.equal(await w.branches(), 'fr/0001-blocked-1');
  for (const c of await w.checks()) assert.doesNotMatch(`${c.detail}\n${c.fix ?? ''}`, /--fix recreates/);
  // The way on it names works.
  await w.git(['branch', '-m', 'fr/0001-blocked-1', 'fr/0001']);
  assert.deepEqual(await repairRunState(w.ctx, w.r), ['fixed: FR 0001: worktree .egon/worktrees/0001 recreated on fr/0001 (from the local branch)']);
});

test('FR 0051 R1: of several kept branches, the highest number that descends from the reservation and holds every named commit', async (t) => {
  const w = await reservedFr(t);
  w.state({ finalized: { sha: w.built, at: VERIFIED_AT } });
  await w.git(['branch', 'fr/0001-blocked-2', w.built]);
  await w.git(['branch', 'fr/0001-blocked-10', w.built]);
  // Higher, but without the finalized commit, and without the reservation.
  await w.git(['branch', 'fr/0001-blocked-11', w.reservation]);
  await w.git(['branch', 'fr/0001-blocked-12', 'main']);
  await w.lose('fr/0001-blocked-1');
  const line = await refused(w);
  assert.match(line, /fr\/0001-blocked-10$/);
  assert.match((await w.errors())[0]?.fix ?? '', /git branch -m fr\/0001-blocked-10 fr\/0001, then egon doctor --fix$/);
});

test('FR 0051 R1: a kept branch is named also where origin has no branch at all', async (t) => {
  const w = await reservedFr(t);
  w.state({ finalized: { sha: w.built, at: VERIFIED_AT } });
  await w.git(['push', '--quiet', 'origin', '--delete', 'fr/0001']);
  await w.lose('fr/0001-blocked-1');
  assert.match(await refused(w), /no branch fr\/0001, here or on origin.*fr\/0001-blocked-1$/);
  assert.match((await w.errors())[0]?.fix ?? '', /git branch -m fr\/0001-blocked-1 fr\/0001/);
});

test('FR 0051 R1.7: built and never verified: the build session is the work, and the kept branch is named', async (t) => {
  const w = await reservedFr(t);
  w.state({ sessions: [buildSession(BUILT_AT)] });
  await w.lose('fr/0001-blocked-1');
  const line = await refused(w);
  assert.match(line, /a build session ended without a verify after it/);
  assert.match(line, /fr\/0001-blocked-1$/);
});

test("FR 0051 R1.8: a fix round after the push: a build session ended since the last verify", async (t) => {
  const w = await reservedFr(t);
  await w.push();
  w.state({ verified: { sha: w.built, at: VERIFIED_AT }, reviewed: { sha: w.built, at: VERIFIED_AT, file: 'r.json', clean: false }, sessions: [buildSession(BUILT_AT), { ...buildSession('2026-12-03T09:50:00.000Z'), id: 's2', round: 1 }] });
  await w.lose();
  assert.match(await refused(w), /a build session ended since the last verify/);
  assert.equal((await w.errors())[0]?.fix, "a person decides which branch holds the FR's work (egon status shows the FR)");
});

test('FR 0051 R1: a time that cannot be read, and a commit git does not know, refuse', async (t) => {
  const w = await reservedFr(t);
  await w.push();
  w.state({ verified: { sha: w.built, at: 'not a time' }, sessions: [buildSession(BUILT_AT)] });
  await w.lose();
  assert.match(await refused(w), /a build session ended since the last verify/);
  w.state({ testsCommit: '0123456789012345678901234567890123456789', verified: { sha: w.built, at: VERIFIED_AT } });
  assert.match(await refused(w), /0123456/);
});

test('FR 0051 R1.9: a kept branch of an earlier try does not descend from the reservation and is not named', async (t) => {
  const w = await reservedFr(t);
  w.state({ sessions: [buildSession(BUILT_AT)] });
  await w.git(['branch', 'fr/0001-blocked-1', 'main']);
  await w.lose();
  assert.doesNotMatch(await refused(w), /blocked/);
  const [error] = await w.errors();
  assert.doesNotMatch(`${error?.detail}\n${error?.fix}`, /blocked/);
  assert.match(error?.fix ?? '', /^a person decides which branch holds the FR's work/);
});

test('FR 0051 R1.10: a hand-over that origin lacks: the reason names its commit', async (t) => {
  const w = await reservedFr(t);
  w.state({ conversation: { by: 'boris', at: '2026-12-03T09:00:00.000Z', path: 'docs/features/ready/0001-a.md', handedIn: { round: 0, sha: w.built, at: BUILT_AT } } });
  await w.lose();
  const line = await refused(w);
  assert.ok(line.includes(w.built.slice(0, 7)), line);
});

test('T5: --fix appends the missing exclude entries, once', async (t) => {
  const s = await setup(t, { exclude: false });
  const r = await locateRepo(s.ctx);
  const exclude = join(r.commonDir, 'info', 'exclude');
  const lines = await repairRunState(s.ctx, r);
  assert.deepEqual(lines, [`fixed: ${exclude}: added .egon/, .claude/egon.local.md`]);
  const after = readFileSync(exclude, 'utf8');
  assert.deepEqual(after.split('\n').filter((l) => l === '.egon/' || l === '.claude/egon.local.md'), ['.egon/', '.claude/egon.local.md']);
  assert.deepEqual(await repairRunState(s.ctx, r), []);
  assert.equal(readFileSync(exclude, 'utf8'), after);
});

test('T6: a halt and a Failed FR stay as they are, and stay reported', async (t) => {
  const w = await frInProgress(t, 'failed');
  setHalt(w.r, { fr: '0001', reason: 'post_merge red', at: '2026-12-03T10:00:00.000Z' });
  assert.deepEqual(await repairRunState(w.ctx, w.r), []);
  assert.ok(readHalt(w.r));
  assert.equal(readFrState(w.r, '0001')?.status, 'failed');
  const details = find(await w.checks(), 'run state').map((c) => c.detail).join('\n');
  assert.match(details, /the queue is halted: post_merge red/);
  assert.match(details, /FR 0001 is Failed/);
});

test('T7: doctor --fix is refused inside a session; doctor itself is a reading command', async (t) => {
  const w = await frInProgress(t, 'waiting_approval', { env: { EGON_SESSION: 'build' } });
  await w.lose();
  assert.equal(await main(['doctor', '--fix'], w.ctx), EXIT.refused);
  assert.match(w.ctx.captured.stderr.join('\n'), /egon doctor: --fix is refused inside a session \(build\)/);
  assert.equal(existsSync(w.path), false);
  const { commands } = await import('../core/cli.ts');
  assert.equal(commands.find((c) => c.name === 'doctor')?.writes, false);
});

test('T8: doctor --fix is refused while a living process holds the lock, and changes nothing', async (t) => {
  const w = await frInProgress(t);
  await w.lose();
  mkdirSync(w.r.stateDir, { recursive: true });
  writeFileSync(join(w.r.stateDir, 'lock'), JSON.stringify({ pid: process.ppid, host: hostname(), command: 'run', since: '2026-12-03T09:00:00.000Z' }));
  assert.equal(await main(['doctor', '--fix'], w.ctx), EXIT.refused);
  assert.match(w.ctx.captured.stderr.join('\n'), /another egon process holds this repository: 'run'/);
  assert.equal(existsSync(w.path), false);
});

test('T9: what egon cleanup would remove is a warning naming it; --fix does not remove it', async (t) => {
  const s = await setup(t);
  const r = await locateRepo(s.ctx);
  mkdirSync(join(r.worktreesDir, '0005'), { recursive: true });
  writeFileSync(join(r.worktreesDir, '0005', '.DS_Store'), 'finder');
  const warning = find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'run state').find((c) => c.level === 'warn');
  assert.equal(warning?.detail, 'egon cleanup would remove 1 item(s) that finished FRs left behind');
  assert.equal(warning?.fix, 'egon cleanup lists them; egon cleanup --yes removes them');
  await repairRunState(s.ctx, r);
  assert.ok(existsSync(join(r.worktreesDir, '0005', '.DS_Store')));
});

test('instance: doctor names this checkout, and warns about a reservation under its name without run state here; another instance\'s is no finding (ADR-013)', async (t) => {
  const s = await setup(t);
  const run = async () => find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'instance');
  assert.deepEqual(await run(), [
    { area: 'instance', level: 'ok', detail: 'this checkout is the instance owner (your GitHub login)' },
    // FR 0026, R5: what its run takes by itself, and by which login it tells.
    { area: 'instance', level: 'ok', detail: 'take: mine: its run takes the FRs owner moved to ready/, and those without ready_by' },
  ]);

  const inOrigin = (args: string[]) => s.fake.git.out(args, { cwd: s.repo.origin });
  const main = await inOrigin(['rev-parse', 'refs/heads/main']);
  const reserveAs = async (id: string, instance: string) =>
    inOrigin(['update-ref', `refs/heads/fr/${id}`, await inOrigin(['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit-tree', await inOrigin(['rev-parse', `${main}^{tree}`]), '-p', main, '-m', reservationMessage(id, instance)])]);
  await reserveAs('0015', 'mona');
  await reserveAs('0016', 'owner');
  const checks = await run();
  assert.equal(checks.length, 3);
  assert.equal(checks[2]?.level, 'warn');
  assert.match(checks[2]?.detail ?? '', /^fr\/0016 on origin is reserved under this instance's name since [0-9T:.Z-]+, but FR 0016 has no run state here$/);
  assert.match(checks[2]?.fix ?? '', /^restore the run state, or delete the branch \(git push origin --delete fr\/0016\); if another checkout has the same name/);

  // FR 0028, R4: another instance's reservation older than 24 hours without an open pull request
  // is a warning with its instance, its date and the ways on; a young one is not asked about.
  const pulls = () => s.fake.restCalls().filter((c) => /pulls\?state=open&head=/.test(c));
  assert.deepEqual(pulls(), [], 'mona\'s is minutes old');
  const at = new Date(s.ctx.now().getTime() - 30 * 60 * 60 * 1000).toISOString();
  const old = await s.fake.git.out(['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', 'commit-tree', await inOrigin(['rev-parse', `${main}^{tree}`]), '-p', main, '-m', reservationMessage('0017', 'mona')], { cwd: s.repo.origin, env: { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } });
  await inOrigin(['update-ref', 'refs/heads/fr/0017', old]);
  const withOld = await run();
  assert.equal(withOld.length, 4);
  assert.equal(withOld[3]?.level, 'warn');
  assert.match(withOld[3]?.detail ?? '', /^fr\/0017 on origin was reserved by mona on [0-9T:.Z-]+, more than 24 hours ago, and FR 0017 has no open pull request: nobody may be working on it$/);
  assert.equal(withOld[3]?.fix, 'on the machine that holds it: egon resume 0017 --rebuild, or egon implement cancel 0017; if that machine is gone: git push origin --delete fr/0017, and the FR is free');
  assert.equal(pulls().length, 2, 'the FR\'s branch and its blocking branch, for the old one alone');
  // GitHub does not answer: a warning that says so, not an error of this checkout's instance.
  s.fake.forcePullsStatus = 502;
  const unasked = await run();
  assert.equal(unasked.length, 4);
  assert.equal(unasked[3]?.level, 'warn');
  assert.match(unasked[3]?.detail ?? '', /^GitHub could not be asked whether fr\/0017, reserved elsewhere more than 24 hours ago, has an open pull request: GitHub GET .*HTTP 502/);
  s.fake.forcePullsStatus = undefined;
  // With an open blocking pull request it is not left behind.
  const gh = await s.connect();
  await gh.call('POST', gh.path('pulls'), { head: 'fr/0017-block', base: 'main', title: 'docs: block 0017', body: '' }, [201]);
  assert.equal((await run()).length, 3);

  // Named in the local settings and set to take all, without a login: nobody is asked.
  const named = await setup(t, { local: `${LOCAL_OK.replace(/\n---\n[^]*$/, '')}\ninstance: studio\ntake: all\n---\n` });
  named.fake.user = () => 401;
  assert.deepEqual(find(await doctor(named.ctx, { keychain: named.keychain, userSettings: named.userSettings, connect: named.connect }), 'instance'), [
    { area: 'instance', level: 'ok', detail: 'this checkout is the instance studio' },
    { area: 'instance', level: 'ok', detail: 'take: all: its run takes every eligible FR, whoever moved it to ready/' },
  ]);
  assert.equal(named.fake.restCalls().includes('GET user'), false);
  // take: mine needs the person's login, with a name of its own or without.
  const nameless = await setup(t);
  nameless.fake.user = () => 401;
  const [none] = find(await doctor(nameless.ctx, { keychain: nameless.keychain, userSettings: nameless.userSettings, connect: nameless.connect }), 'instance');
  assert.equal(none?.level, 'error');
  assert.match(none?.detail ?? '', /take: mine.*gh has no login/);
  assert.match(none?.fix ?? '', /gh auth login.*take: all/);
  // Set to take all and without a name: the name is what is missing.
  const all = await setup(t, { local: `${LOCAL_OK.replace(/\n---\n[^]*$/, '')}\ntake: all\n---\n` });
  all.fake.user = () => 401;
  const [noName] = find(await doctor(all.ctx, { keychain: all.keychain, userSettings: all.userSettings, connect: all.connect }), 'instance');
  assert.match(noName?.detail ?? '', /no name among the instances/);
});

// ADR-010 §2.13
test('agent domain: no wrapper yet is a warning; a profile name the wrapper does not keep an error; through it, Background', async (t) => {
  const s = await setup(t, {
    at: 'host/o-r/repo',
    local: '---\noperation: autonomous\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n',
    profile: profileText('commands:\n  verify: "true"\nenv_pass: [XDG_CONFIG_HOME]'),
  });
  const host = join(s.repo.root, 'host');
  mkdirSync(join(host, 'o-r', 'work'), { recursive: true });
  const sudo = fakeSudo(t);
  Object.assign(s.ctx.config, { hostRoot: host, bins: { ...s.ctx.config.bins, sudo: sudo.path } });
  const domain = async () => find(await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect }), 'agent domain');

  const none = await domain();
  assert.deepEqual(none.map((c) => c.level), ['warn']);
  assert.match(none[0]?.detail ?? '', /runs in launchd's system domain, where no browser starts/);
  assert.match(none[0]?.fix ?? '', /egon host install --yes/);

  const sys = { launchDaemons: '/Library/LaunchDaemons', sudoersDir: '/etc/sudoers.d' } as HostSystem;
  const p = project({ config: { hostRoot: host } } as Ctx, sys, 'o-r', 'o/r');
  const exec = join(host, 'o-r', 'bin', 'agent-exec');
  mkdirSync(join(exec, '..'), { recursive: true });
  writeFileSync(exec, agentExecText(s.ctx.config.pluginRoot, p, agentKeepNames([], [])));
  const missing = await domain();
  assert.deepEqual(missing.map((c) => c.level), ['error']);
  assert.match(missing[0]?.detail ?? '', /the agent's wrapper .*agent-exec keeps no XDG_CONFIG_HOME, which this egon and the profile pass to _egon_o-r_agent/);

  writeFileSync(exec, agentExecText(s.ctx.config.pluginRoot, p, agentKeepNames(['XDG_CONFIG_HOME'], [])));
  const ok = await domain();
  assert.deepEqual(ok.map((c) => c.level), ['ok']);
  assert.match(ok[0]?.detail ?? '', /runs in its own launchd domain \(Background\) through .*agent-exec/);
  assert.ok(sudo.calls().some((c) => c.exec === exec && /launchctl managername/.test(c.args.join(' '))));
});
