// egon-vm-night 2
//
// The nightly prune of egon's Docker VM (ADR-010 §2.12). launchd starts it every night as the
// VM's owner, never as root on the Mac, on Homebrew's node: `node egon-vm-night.mjs <vm folder>`.
// The owner is root inside the VM and reaches every project's daemon there: the job sends
// egon-vm.sh in on stdin, never as a file in the VM, and runs its `prune` for every project
// install recorded. It writes what came out to <vm folder>/state/status.json and the output to
// state/night.log; every project's daemon reads them, and doctor warns when the disk has less
// than a tenth free. A record it gets no project from is a failed step `record`, else that project
// would silently never be pruned. `egon host install` copies this file from the release, root's.
// It imports nothing but Node's own modules.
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

const PROJECT = /^[a-z0-9][a-z0-9-]{0,19}$/;

/**
 * The project one record names, or why the job gets none from it. The reason is in the job's own
 * words: Node's message for JSON it cannot parse can quote the file.
 */
function record(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return { why: `cannot be read (${error.code})` };
  }
  let p;
  try {
    p = JSON.parse(text);
  } catch {
    return { why: 'is not JSON' };
  }
  return typeof p?.project === 'string' && PROJECT.test(p.project) ? { project: p.project } : { why: 'names no project' };
}

/**
 * The users install recorded, one per project: projects/<project>.json. A record that gives none
 * fails for the project its file names, or for every project (`*`); install's to fix.
 */
function users(root) {
  const projects = [];
  const failed = [];
  let names = [];
  try {
    names = readdirSync(join(root, 'projects'));
  } catch {
    // No records: no project in the VM, nothing to prune.
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const path = join(root, 'projects', name);
    const { project, why } = record(path);
    if (project !== undefined) {
      projects.push({ project, user: `egon-${project}` });
      continue;
    }
    const stem = name.slice(0, -'.json'.length);
    failed.push({ project: PROJECT.test(stem) ? stem : '*', step: 'record' });
    log.push(`record ${path}: ${why}`, '');
  }
  return { projects, failed };
}

function main(root) {
  const { projects, failed } = users(root);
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
