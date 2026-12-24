// egon-tools 3
//
// The nightly job of an autonomous Mac (ADR-010 §2.10). launchd starts it every night as the
// owner of Homebrew's prefix, never as root, on Homebrew's node: `node egon-tools.mjs <state>`.
// It updates what egon runs on (the cask claude-code, git, node within its major, and bun within
// its major where a Bun project installed it) and writes what it did to <state>/status.json and
// brew's output to <state>/update.log; every project's daemon reads them and tells its person. It
// upgrades nothing while a project's run says in busy/<project>, beside <state>, that it is busy
// with an FR: it waits, and leaves the upgrades to the next night where a run stays busy.
// `egon host install` copies this file from the release into /var/egon/_tools/, root's. It imports
// nothing but Node's own modules: code a core user can change must never run as Homebrew's owner.
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

/** The format of status.json; egon reads only a format it knows. */
const FORMAT = 1;

/** The tools, as egon names them, Homebrew's name and kind, and how each tells its version. */
const TOOLS = [
  { tool: 'claude', name: 'claude-code', kind: 'cask', ask: ['claude', '--version'] },
  { tool: 'git', name: 'git', kind: 'formula', ask: ['git', '--version'] },
  // The formula follows the newest major; a new one waits for a person (a project may refuse it).
  { tool: 'node', name: 'node', kind: 'formula', ask: ['node', '--version'], inMajor: true },
  // Only where a Bun project had install get it; brew lists no outdated formula it lacks. Its
  // failures and holds go under `later`, which a release before egon-tools 2 does not read: in
  // `failed` or `held` that release would take the whole report as none (FR 0022).
  { tool: 'bun', name: 'bun', kind: 'formula', ask: ['bun', '--version'], inMajor: true, later: true },
];

/** How long the job waits between two looks at the claims, and from the first look until it gives up. */
const PAUSE_MS = 5 * 60_000;
const LIMIT_MS = 3 * 60 * 60_000;
/** A project's name, as egon host install gives it (ADR-010 §2.1). */
const PROJECT = /^[a-z0-9][a-z0-9-]{0,19}$/;
/** A claim is this long at most, and its date is written as the run writes it. */
const CLAIM_BYTES = 1024;
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$/;

const log = [];

/** Runs a command; its output goes to the log, never anywhere else. */
function run(args, env = {}, timeoutMs = 1_800_000) {
  const [command, ...rest] = args;
  const r = spawnSync(command, rest, { encoding: 'utf8', env: { ...process.env, ...env }, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const end = r.error ? r.error.message : r.signal ? `signal ${r.signal}` : `exit ${r.status}`;
  log.push(`$ ${args.join(' ')}`, ...[r.stdout, r.stderr].map((s) => (s ?? '').trimEnd()).filter((s) => s !== ''), end, '');
  return { ok: !r.error && r.status === 0, stdout: r.stdout ?? '' };
}

/** The version a tool says of itself: 26.14.0 of "v26.14.0", 2.56.0 of "git version 2.56.0". */
function version(ask) {
  const r = spawnSync(ask[0], ask.slice(1), { encoding: 'utf8', timeout: 60_000 });
  if (r.error || r.status !== 0) return null;
  return /([0-9]+\.[0-9]+(?:\.[0-9]+)?)/.exec(r.stdout ?? '')?.[1] ?? null;
}

const versions = () => Object.fromEntries(TOOLS.map((t) => [t.tool, version(t.ask)]));

const majorOf = (v) => Number(/^v?([0-9]+)/.exec(String(v))?.[1] ?? Number.NaN);

/** Writes a file so that a reader sees the old or the new one, readable by every user. */
function publish(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  chmodSync(temp, 0o644);
  renameSync(temp, path);
}

/** Whether a process exists, whichever user it belongs to: EPERM is one the job may not signal. */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * A project's claim: `{ pid, since }`, 'none' for an empty file, undefined for one that is no
 * claim. The file belongs to a user the job does not trust: never more than a claim's length of it
 * is read, and only a number and a date come out.
 */
function readClaim(path) {
  let fd;
  try {
    // Neither through a link nor waiting for a writer, should the file have become another thing.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (!fstatSync(fd).isFile()) return undefined;
    const bytes = Buffer.alloc(CLAIM_BYTES + 1);
    const length = readSync(fd, bytes, 0, bytes.length, 0);
    if (length === 0) return 'none';
    if (length > CLAIM_BYTES) return undefined;
    const claim = JSON.parse(bytes.toString('utf8', 0, length));
    const pid = claim?.pid;
    const since = typeof claim?.since === 'string' && DATE.test(claim.since) ? Date.parse(claim.since) : Number.NaN;
    return Number.isSafeInteger(pid) && pid > 0 && !Number.isNaN(since) ? { pid, since: new Date(since).toISOString() } : undefined;
  } catch {
    // Not to be read, or no JSON: the error may quote the text, so it goes nowhere.
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The projects whose claim counts now; the log says who they are, and which file is no claim. */
function busyProjects(dir) {
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => PROJECT.test(name)).sort();
  } catch (error) {
    // No folder: a Mac whose install made none yet.
    if (error.code !== 'ENOENT') log.push(`${dir} cannot be read (${error.code})`);
  }
  const busy = [];
  for (const name of names) {
    const path = join(dir, name);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const claim = readClaim(path);
    if (claim === undefined) log.push(`${path} is no claim`);
    else if (claim !== 'none' && alive(claim.pid)) busy.push({ name, ...claim });
  }
  log.push(`${new Date().toISOString()} busy: ${busy.map((b) => `${b.name}, process ${b.pid}, since ${b.since}`).join('; ') || 'no project'}`, '');
  return busy.map((b) => b.name);
}

/** Waits while a project is busy; undefined once none is, else how long it waited and for whom. */
async function waitForProjects(dir) {
  // Not the time of day, which may be set while the job waits.
  const first = performance.now();
  for (;;) {
    const projects = busyProjects(dir);
    if (projects.length === 0) return undefined;
    const waited = performance.now() - first;
    if (waited >= LIMIT_MS) return { minutes: Math.floor(waited / 60_000), projects };
    await pause(Math.min(PAUSE_MS, LIMIT_MS - waited));
  }
}

async function main(state) {
  let before = versions();
  const failed = [];
  const held = [];
  const later = { failed: [], held: [] };
  const major = {};
  const wanted = [];
  let waited;
  const failedOf = (t) => (t.later ? later.failed : failed);
  if (!run(['brew', 'update', '--quiet']).ok) failed.push({ tool: 'brew', step: 'update' });
  else {
    // --greedy-auto-updates: should the cask ever say it updates itself, brew would skip it.
    const listed = run(['brew', 'outdated', '--json=v2', '--greedy-auto-updates']);
    let outdated;
    try {
      outdated = listed.ok ? JSON.parse(listed.stdout) : undefined;
    } catch {
      outdated = undefined;
    }
    if (!outdated) failed.push({ tool: 'brew', step: 'outdated' });
    for (const t of outdated ? TOOLS : []) {
      const entry = (t.kind === 'cask' ? outdated.casks : outdated.formulae)?.find((e) => e.name === t.name);
      if (!entry) continue;
      if (entry.pinned) {
        (t.later ? later.held : held).push(t.tool);
        continue;
      }
      const installed = entry.installed_versions?.[0] ?? before[t.tool];
      if (t.inMajor && majorOf(entry.current_version) !== majorOf(installed)) {
        major[t.tool] = { version: String(entry.current_version), running: before[t.tool] ?? String(installed) };
        continue;
      }
      wanted.push(t);
    }
    if (wanted.length > 0) {
      const gaveUp = await waitForProjects(join(dirname(state), 'busy'));
      if (gaveUp) waited = { ...gaveUp, tools: wanted.map((t) => t.tool) };
      // Anew after a wait of hours: what a person upgraded meanwhile is not this job's doing.
      before = versions();
    }
    for (const t of waited ? [] : wanted) {
      const args = t.kind === 'cask' ? ['brew', 'upgrade', '--cask', '--greedy-auto-updates', t.name] : ['brew', 'upgrade', '--formula', t.name];
      // What `brew outdated` found and no more: a few minutes later brew fetches newer data by
      // itself before an upgrade, and with it a new major this job would not have taken.
      if (!run(args, { HOMEBREW_NO_AUTO_UPDATE: '1' }).ok) failedOf(t).push({ tool: t.tool, step: 'upgrade' });
    }
  }
  const after = waited ? before : versions();
  const status = {
    format: FORMAT,
    at: new Date().toISOString(),
    owner: userInfo().username,
    tools: Object.fromEntries(TOOLS.map((t) => [t.tool, { before: before[t.tool], after: after[t.tool] }])),
    failed,
    held,
    later,
    major,
    // Beside the rest and not in `failed`: an earlier release does not look at a key it does not
    // know, and reads the report all the same (FR 0048).
    ...(waited ? { waited } : {}),
  };
  publish(join(state, 'update.log'), `${log.join('\n')}\n`);
  publish(join(state, 'status.json'), `${JSON.stringify(status, null, 2)}\n`);
  return failed.length === 0 && later.failed.length === 0 ? 0 : 1;
}

const state = process.argv[2];
if (!state) {
  console.error('usage: node egon-tools.mjs <state folder>');
  process.exit(2);
}
process.exit(await main(state));
