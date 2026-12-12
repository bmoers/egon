// egon's Docker VM (ADR-010 §2.12): its size from the projects' instances, what install reads of
// its lima.yaml, the night's report, and what the run tells of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

// FR 0016 R4.1, R4.3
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
  assert.deepEqual(status['failed'], [{ project: 'x-y', step: 'volumes' }]);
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
