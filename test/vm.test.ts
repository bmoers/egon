// egon's Docker VM (ADR-010 §2.12): its size from the projects' instances, what install reads of
// its lima.yaml, the night's report, and what the run tells of it.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dockerHost } from '../core/cycle.ts';
import { parseLimaYaml, vmForwards, vmSets } from '../core/host/vm.ts';
import { parseProfile } from '../core/profile.ts';
import { vmNews } from '../core/run.ts';
import { buildCacheCap, parseVmStatus, sizeLine, vmLayout, vmLow, vmSize, vmUid } from '../core/vm.ts';
import { run } from '../core/wrap/proc.ts';
import { loadConfig } from '../core/config.ts';
import { tempDir, testCtx } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';

const ROOT = loadConfig({}).pluginRoot;
const inst = (cpus: number, memoryMiB: number, diskMiB: number) => ({ instance: { cpus, memoryMiB, diskMiB } });

// FR 0016 R6.1, R6.2
test('the VM: memory and disk the base plus the sum, CPUs the most one project needs', () => {
  assert.deepEqual(vmSize([inst(1, 1024, 10240)]), { cpus: 1, memoryMiB: 2048, diskMiB: 20480 });
  assert.equal(sizeLine(vmSize([inst(1, 1024, 10240), inst(2, 2048, 10240)])), '2 CPUs, 4GiB memory, 30GiB disk');
  assert.equal(sizeLine(vmSize([inst(1, 1536, 10240)])), '1 CPU, 2560MiB memory, 20GiB disk');
  assert.deepEqual(vmSize([]), { cpus: 1, memoryMiB: 1024, diskMiB: 10240 });
  assert.equal(buildCacheCap({ cpus: 1, memoryMiB: 1024, diskMiB: 10240 }), '2560MB');
  // The same ID at every install, which egon-vm.sh's cleanup of a stale user keys on.
  assert.equal(vmUid(451), 10451);
});

test("lima.yaml as Lima writes it: its size and forwards, compared with what install wants", () => {
  const l = vmLayout('/var/egon');
  const projects = [{ project: 'b-c', uid: 10452, instance: { cpus: 1, memoryMiB: 1024, diskMiB: 10240 } }, { project: 'a-b', uid: 10451, instance: { cpus: 1, memoryMiB: 1024, diskMiB: 10240 } }];
  const forwards = vmForwards(l, projects);
  // Root's socket in the VM, never the daemon's own in /run/user/ (review, 2026-12-11).
  assert.deepEqual(forwards, ['/run/egon/a-b/docker.sock -> /var/egon/_vm/sock/a-b/docker.sock', '/run/egon/b-c/docker.sock -> /var/egon/_vm/sock/b-c/docker.sock']);
  const sets = vmSets({ cpus: 1, memoryMiB: 3072, diskMiB: 30720 }, forwards);
  assert.deepEqual(sets.slice(0, 3), ['.cpus = 1', '.memory = "3GiB"', '.disk = "30GiB"']);
  assert.match(sets[3] ?? '', /^\.portForwards = \[\{"guestSocket":"\/run\/egon\/a-b\/docker\.sock","hostSocket":"\/var\/egon\/_vm\/sock\/a-b\/docker\.sock"\}/);
  assert.deepEqual(sets.slice(4), ['.provision |= map(select(.mode != "user"))', '.probes = []'], "no daemon of Lima's own user");
  const yaml = [
    '# ===================================================================== #',
    '# BASIC CONFIGURATION',
    'minimumLimaVersion: 2.0.0',
    'cpus: 1',
    'memory: 3GiB',
    'disk: "30GiB"',
    'mounts: null',
    'portForwards:',
    '- guestSocket: "/run/egon/a-b/docker.sock"',
    '  hostSocket: "/var/egon/_vm/sock/a-b/docker.sock"',
    '- guestSocket: /run/egon/b-c/docker.sock',
    '  hostSocket: /var/egon/_vm/sock/b-c/docker.sock',
    '',
  ].join('\n');
  assert.deepEqual(parseLimaYaml(yaml), { cpus: 1, memoryMiB: 3072, diskMiB: 30720, forwards });
  assert.ok(Number.isNaN(parseLimaYaml('cpus: null\nmemory: null\n')?.cpus), 'a template not sized yet differs from any size');
});

test("the night's report: read only in a format egon knows; low below a tenth free", () => {
  const night = parseVmStatus({ format: 1, at: '2026-12-12T04:15:00Z', disk: { total: 1000, free: 99 }, failed: [{ project: 'o-r', step: 'volumes' }, { project: 7 }] });
  assert.deepEqual(night, { at: '2026-12-12T04:15:00Z', disk: { total: 1000, free: 99 }, failed: [{ project: 'o-r', step: 'volumes' }] });
  assert.ok(night && vmLow(night));
  assert.equal(parseVmStatus({ format: 2, at: 'x', failed: [] }), undefined);
  assert.deepEqual(parseVmStatus({ format: 1, at: 'x', disk: null, failed: [] }), { at: 'x', failed: [] });
});

// FR 0016 R4.3
test('what the run tells of a night: the steps that failed for this project, and a disk that ran low', () => {
  const night = { at: 'x', disk: { total: 1000, free: 50 }, failed: [{ project: 'o-r', step: 'volumes' }, { project: 'x-y', step: 'images' }] };
  assert.deepEqual(vmNews(night, 'o-r'), { failed: ['volumes'], freePercent: 5 });
  assert.deepEqual(vmNews({ ...night, disk: { total: 1000, free: 500 } }, 'a-b'), undefined, "another project's failure is its own to tell");
  // Below a tenth is never shown as 10 %; a night that failed itself is every project's.
  assert.deepEqual(vmNews({ at: 'x', disk: { total: 1000, free: 96 }, failed: [{ project: '*', step: 'night' }] }, 'a-b'), { failed: ['night'], freePercent: 9 });
});

// FR 0016 R3
test('DOCKER_HOST autonomous: the project\'s own daemon in egon\'s VM, only with instance', async () => {
  const ctx = testCtx();
  const agent = { user: '_egon_o-r_agent', workDir: '/var/egon/o-r/work', claudeConfigDir: '', sudo: 'sudo', dockerHost: 'unix:///var/egon/_vm/sock/o-r/docker.sock' };
  const docker = parseProfile(profileText('test_env: [local]\ninstance: { cpus: 1 }\ncommands:\n  up: docker compose up\n  uat: npm run uat'));
  const plain = parseProfile(profileText('test_env: [local]\ncommands:\n  up: npm start\n  uat: npm run uat'));
  assert.equal(await dockerHost(ctx, { agent, profile: docker }), 'unix:///var/egon/_vm/sock/o-r/docker.sock');
  assert.equal(await dockerHost(ctx, { agent, profile: plain }), undefined);
});

// FR 0016 R4.1, R4.3; FR 0040 R1.1
test("the night's job: egon-vm.sh's prune for every recorded project, its report for the daemons", async (t) => {
  const root = tempDir(t);
  const bin = join(root, 'bin');
  for (const dir of [bin, join(root, 'projects'), join(root, 'state'), join(root, 'home')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'egon-vm.sh'), '# egon-vm 1\n');
  for (const p of ['o-r', 'x-y']) writeFileSync(join(root, 'projects', `${p}.json`), JSON.stringify({ project: p, uid: 1, instance: {} }));
  writeFileSync(join(root, 'projects', 'broken.json'), '{');
  // limactl as the VM answers, the script on its stdin: the prune of x-y fails at its volumes.
  writeFileSync(
    join(bin, 'limactl'),
    '#!/bin/sh\necho "$@" >> "$HOME/calls"\ncat > "$HOME/stdin"\necho "low 0"; echo "ok egon-o-r"; echo "fail egon-x-y volumes"; echo "disk 1000 400"\n',
    { mode: 0o755 },
  );
  const r = await run(process.execPath, [join(ROOT, 'templates', 'egon-vm-night.mjs'), root], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, 'home') }, timeoutMs: 30_000 });
  assert.equal(r.code, 1, r.stderr);
  const status = JSON.parse(readFileSync(join(root, 'state', 'status.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(status['format'], 1);
  assert.deepEqual(status['disk'], { total: 1000, free: 400 });
  assert.deepEqual(status['failed'], [{ project: 'broken', step: 'record' }, { project: 'x-y', step: 'volumes' }]);
  const calls = readFileSync(join(root, 'home', 'calls'), 'utf8');
  assert.equal(calls, 'shell --workdir / egon -- sudo sh -s -- prune egon-o-r egon-x-y\n', 'no file in the VM: the script on stdin');
  assert.equal(readFileSync(join(root, 'home', 'stdin'), 'utf8'), '# egon-vm 1\n');
  assert.match(readFileSync(join(root, 'state', 'night.log'), 'utf8'), /fail egon-x-y volumes/);
});

test('egon-vm.sh is a shell script sh reads, run as root in the VM only', async () => {
  const script = join(ROOT, 'templates', 'egon-vm.sh');
  assert.equal((await run('/bin/sh', ['-n', script], { timeoutMs: 10_000 })).code, 0);
  assert.match(readFileSync(script, 'utf8'), /^# egon-vm [0-9]+$/m);
});

test("the night's job without any record writes its report, with nothing failed", async (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, 'state'), { recursive: true });
  const r = await run(process.execPath, [join(ROOT, 'templates', 'egon-vm-night.mjs'), root], { env: { PATH: '/usr/bin:/bin', HOME: root }, timeoutMs: 30_000 });
  assert.equal(r.code, 0, r.stderr);
  const status = JSON.parse(readFileSync(join(root, 'state', 'status.json'), 'utf8')) as Record<string, unknown>;
  assert.deepEqual([status['format'], status['failed']], [1, []]);
});

/**
 * The night's job over these records, a `null` text a record that cannot be read (a folder of its
 * name). limactl stands for a VM whose every prune goes through.
 */
async function night(t: TestContext, records: Record<string, string | null>, home = 'home') {
  const root = tempDir(t);
  const bin = join(root, 'bin');
  for (const dir of [bin, join(root, 'projects'), join(root, 'state'), join(root, 'home')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, 'egon-vm.sh'), '# egon-vm 1\n');
  for (const [name, text] of Object.entries(records)) {
    if (text === null) mkdirSync(join(root, 'projects', name));
    else writeFileSync(join(root, 'projects', name), text);
  }
  writeFileSync(
    join(bin, 'limactl'),
    '#!/bin/sh\necho "$@" >> "$HOME/calls"\ncat > /dev/null\nfor u in "$@"; do case "$u" in egon-*) echo "ok $u";; esac; done\necho "disk 1000 400"\n',
    { mode: 0o755 },
  );
  const r = await run(process.execPath, [join(ROOT, 'templates', 'egon-vm-night.mjs'), root], { env: { PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, home) }, timeoutMs: 30_000 });
  const report = readFileSync(join(root, 'state', 'status.json'), 'utf8');
  const calls = join(root, 'home', 'calls');
  return {
    code: r.code,
    report,
    status: JSON.parse(report) as Record<string, unknown>,
    log: readFileSync(join(root, 'state', 'night.log'), 'utf8'),
    calls: existsSync(calls) ? readFileSync(calls, 'utf8') : '',
    path: (name: string) => join(root, 'projects', name),
  };
}

const good = (project: string) => JSON.stringify({ project, uid: 1, instance: {} });

// FR 0040 R1.2
test("the night's job that fails of its own reports the night as failed for every project", async (t) => {
  // A home that is not there: the job cannot change into it.
  const r = await night(t, { 'o-r.json': good('o-r') }, 'no-home');
  assert.equal(r.code, 1);
  assert.deepEqual([r.status['format'], r.status['disk'], r.status['failed']], [1, null, [{ project: '*', step: 'night' }]]);
});

// FR 0040 R1.3
test('a record that is no JSON is a failed step of its project; the others are pruned', async (t) => {
  const r = await night(t, { 'o-r.json': good('o-r'), 'x-y.json': good('x-y'), 'broken.json': 'not JSON' });
  assert.equal(r.calls, 'shell --workdir / egon -- sudo sh -s -- prune egon-o-r egon-x-y\n');
  assert.deepEqual(r.status['failed'], [{ project: 'broken', step: 'record' }]);
  assert.deepEqual(r.status['disk'], { total: 1000, free: 400 });
  assert.ok(r.log.includes(r.path('broken.json')), r.log);
  assert.equal(r.code, 1);
});

// FR 0040 R1.4
test('a record without a project name is a failed step of the project its file names, with no prune for it', async (t) => {
  const r = await night(t, {
    'o-r.json': good('o-r'),
    'a-b.json': 'null',
    'p-q.json': JSON.stringify({ project: 'P Q', uid: 1, instance: {} }),
    'r-s.json': JSON.stringify({ uid: 1 }),
    // A record the job cannot read at all.
    'u-v.json': null,
  });
  assert.deepEqual(
    r.status['failed'],
    ['a-b', 'p-q', 'r-s', 'u-v'].map((project) => ({ project, step: 'record' })),
  );
  assert.equal(r.calls, 'shell --workdir / egon -- sudo sh -s -- prune egon-o-r\n');
  for (const name of ['a-b.json', 'p-q.json', 'r-s.json', 'u-v.json']) assert.ok(r.log.includes(r.path(name)), r.log);
  assert.equal(r.code, 1);
});

// FR 0040 R1.5
test("a file whose name is no project's fails for every project", async (t) => {
  const r = await night(t, { 'o-r.json': good('o-r'), 'Not A Project.json': '{' });
  assert.deepEqual(r.status['failed'], [{ project: '*', step: 'record' }]);
  assert.ok(r.log.includes(r.path('Not A Project.json')), r.log);
  assert.equal(r.code, 1);
});

// FR 0040 R1.6
test('only a record that cannot be read: nothing called in the VM, the report with that failure', async (t) => {
  const r = await night(t, { 'broken.json': '{' });
  assert.equal(r.calls, '');
  assert.deepEqual([r.status['format'], r.status['disk'], r.status['failed']], [1, null, [{ project: 'broken', step: 'record' }]]);
  assert.equal(r.code, 1);
});

// FR 0040 R1.7
test("neither the report nor the log repeats anything of a record's content", async (t) => {
  const r = await night(t, { 'broken.json': 'do-not-repeat-me', 'p-q.json': JSON.stringify({ project: 'DO NOT REPEAT ME', note: 'do-not-repeat-me' }) });
  assert.deepEqual(r.status['failed'], ['broken', 'p-q'].map((project) => ({ project, step: 'record' })));
  for (const text of [r.report, r.log]) assert.doesNotMatch(text, /do.not.repeat/i);
});

// FR 0040 R1.8
test('a failed record keeps the report in its format: the readers take it as any failed step', async (t) => {
  const r = await night(t, { 'broken.json': '{' });
  assert.equal(r.status['format'], 1);
  const read = parseVmStatus(r.status);
  assert.deepEqual(read?.failed, [{ project: 'broken', step: 'record' }]);
  assert.ok(read);
  assert.deepEqual(vmNews(read, 'broken'), { failed: ['record'] });
  assert.equal(vmNews(read, 'o-r'), undefined);
});

// FR 0040 R2.1
test("the night's job carries number 2, so an older release's install does not put the old one back", () => {
  assert.equal(readFileSync(join(ROOT, 'templates', 'egon-vm-night.mjs'), 'utf8').split('\n')[0], '// egon-vm-night 2');
});
