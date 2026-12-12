// egon-vm-night 1
//
// The nightly prune of egon's Docker VM (ADR-010 §2.12). launchd starts it every night as the
// VM's owner, never as root on the Mac, on Homebrew's node: `node egon-vm-night.mjs <vm folder>`.
// The owner is root inside the VM and reaches every project's daemon there: the job sends
// egon-vm.sh in on stdin, never as a file in the VM, and runs its `prune` for every project
// install recorded. It writes what came out to <vm folder>/state/status.json and the output to
// state/night.log; every project's daemon reads them, and doctor warns when the disk has less
// than a tenth free. `egon host install` copies this file from the release, root's. It imports
// nothing but Node's own modules.
import { spawnSync } from 'node:child_process';
import { chmodSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FORMAT = 1;
const VM = 'egon';
const log = [];

function run(args, timeoutMs = 1_800_000, input = undefined) {
  const [command, ...rest] = args;
  const r = spawnSync(command, rest, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, ...(input === undefined ? {} : { input }) });
  const end = r.error ? r.error.message : r.signal ? `signal ${r.signal}` : `exit ${r.status}`;
  log.push(`$ ${args.join(' ')}`, ...[r.stdout, r.stderr].map((s) => (s ?? '').trimEnd()).filter((s) => s !== ''), end, '');
  return { ok: !r.error && r.status === 0, stdout: r.stdout ?? '' };
}

function publish(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  chmodSync(temp, 0o644);
  renameSync(temp, path);
}

/** The users install recorded, one per project: projects/<project>.json. */
function users(root) {
  const out = [];
  let names = [];
  try {
    names = readdirSync(join(root, 'projects'));
  } catch {
    // No records: no project in the VM, nothing to prune.
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const p = JSON.parse(readFileSync(join(root, 'projects', name), 'utf8'));
      if (typeof p.project === 'string' && /^[a-z0-9][a-z0-9-]{0,19}$/.test(p.project)) out.push({ project: p.project, user: `egon-${p.project}` });
    } catch {
      // A record nobody can read is install's to fix; the others still get pruned.
    }
  }
  return out;
}

function main(root) {
  const projects = users(root);
  const failed = [];
  let disk = null;
  // limactl needs a working folder its user may read (probe, 2026-12-11).
  process.chdir(process.env.HOME ?? root);
  if (projects.length > 0) {
    let script;
    try {
      script = readFileSync(join(root, 'egon-vm.sh'), 'utf8');
    } catch {
      script = undefined;
    }
    if (script === undefined) {
      for (const p of projects) failed.push({ project: p.project, step: 'script' });
    } else {
      const r = run(['limactl', 'shell', '--workdir', '/', VM, '--', 'sudo', 'sh', '-s', '--', 'prune', ...projects.map((p) => p.user)], 1_800_000, script);
      const seen = new Set();
      for (const line of r.stdout.split('\n')) {
        const [kind, ...rest] = line.trim().split(' ');
        const project = projects.find((p) => p.user === rest[0])?.project;
        if (kind === 'ok' && project) seen.add(project);
        if (kind === 'fail' && project) {
          seen.add(project);
          failed.push({ project, step: rest.slice(1).join(' ') || 'prune' });
        }
        if (kind === 'disk' && rest.length === 2) disk = { total: Number(rest[0]), free: Number(rest[1]) };
      }
      for (const p of projects) if (!seen.has(p.project)) failed.push({ project: p.project, step: 'prune' });
    }
  }
  const status = { format: FORMAT, at: new Date().toISOString(), disk, failed };
  publish(join(root, 'state', 'night.log'), `${log.join('\n')}\n`);
  publish(join(root, 'state', 'status.json'), `${JSON.stringify(status, null, 2)}\n`);
  return failed.length === 0 ? 0 : 1;
}

const root = process.argv[2];
if (!root) {
  console.error('usage: node egon-vm-night.mjs <vm folder>');
  process.exit(2);
}
try {
  process.exit(main(root));
} catch (error) {
  // A report every night, a failed one too: else doctor would say it has not run yet.
  log.push(String(error?.stack ?? error));
  publish(join(root, 'state', 'night.log'), `${log.join('\n')}\n`);
  publish(join(root, 'state', 'status.json'), `${JSON.stringify({ format: FORMAT, at: new Date().toISOString(), disk: null, failed: [{ project: '*', step: 'night' }] }, null, 2)}\n`);
  process.exit(1);
}
