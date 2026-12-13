// egon-tools 2
//
// The nightly job of an autonomous Mac (ADR-010 §2.10). launchd starts it every night as the
// owner of Homebrew's prefix, never as root, on Homebrew's node: `node egon-tools.mjs <state>`.
// It updates what egon runs on (the cask claude-code, git, node within its major, and bun within
// its major where a Bun project installed it) and writes what it did to <state>/status.json and
// brew's output to <state>/update.log; every project's daemon reads them and tells its person. `egon host install` copies this file from the release
// into /var/egon/_tools/, root's. It imports nothing but Node's own modules: code a core user can
// change must never run as Homebrew's owner.
import { spawnSync } from 'node:child_process';
import { chmodSync, renameSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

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

const log = [];

/** Runs a command; its output goes to the log, never anywhere else. */
function run(args, timeoutMs = 1_800_000) {
  const [command, ...rest] = args;
  const r = spawnSync(command, rest, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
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

const majorOf = (v) => Number(/^v?([0-9]+)/.exec(String(v))?.[1] ?? Number.NaN);

/** Writes a file so that a reader sees the old or the new one, readable by every user. */
function publish(path, text) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  chmodSync(temp, 0o644);
  renameSync(temp, path);
}

function main(state) {
  const before = Object.fromEntries(TOOLS.map((t) => [t.tool, version(t.ask)]));
  const failed = [];
  const held = [];
  const later = { failed: [], held: [] };
  const major = {};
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
      const args = t.kind === 'cask' ? ['brew', 'upgrade', '--cask', '--greedy-auto-updates', t.name] : ['brew', 'upgrade', '--formula', t.name];
      if (!run(args).ok) failedOf(t).push({ tool: t.tool, step: 'upgrade' });
    }
  }
  const after = Object.fromEntries(TOOLS.map((t) => [t.tool, version(t.ask)]));
  const status = {
    format: FORMAT,
    at: new Date().toISOString(),
    owner: userInfo().username,
    tools: Object.fromEntries(TOOLS.map((t) => [t.tool, { before: before[t.tool], after: after[t.tool] }])),
    failed,
    held,
    later,
    major,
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
process.exit(main(state));
