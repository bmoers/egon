// The nightly job of the tools (ADR-010 §2.10), templates/egon-tools.mjs, against stand-ins for
// brew, claude, git and node on its PATH: nothing reaches Homebrew. It runs as launchd starts it,
// `node egon-tools.mjs <state>`, and its report is what the daemons read.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../core/config.ts';
import { parseToolsStatus } from '../core/tools.ts';
import { tempDir } from './helpers/ctx.ts';

const SCRIPT = join(loadConfig({}).pluginRoot, 'templates', 'egon-tools.mjs');

/** brew as a stand-in: every call into calls, its answers and failures from files in $T. */
const BREW = `#!/bin/sh
echo "$*" >> "$T/calls"
for last; do :; done
case "$1" in
  update) if [ -f "$T/fail-update" ]; then echo "Error: Failed to download the API" >&2; exit 1; fi ;;
  outdated) cat "$T/outdated.json" ;;
  upgrade)
    echo "$last NO_AUTO_UPDATE=$HOMEBREW_NO_AUTO_UPDATE" >> "$T/upgrade-env"
    if [ -f "$T/fail-$last" ]; then echo "Error: $last: SHA256 mismatch" >&2; exit 1; fi
    cp "$T/next-$last" "$T/v-$last" ;;
esac
`;

/**
 * The job's clock as a stand-in, loaded before the script, which has no setting for its pause or
 * its limit: a pause ends at once, moves the clock on, is noted in $T/pauses, and at the pause
 * whose number $T/free-at holds, every claim is cleared, as the runs do.
 */
const CLOCK = `
import timers from 'node:timers/promises';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
const T = process.env.T;
let now = 1000;
let pauses = 0;
performance.now = () => now;
timers.setTimeout = async (ms) => {
  now += ms;
  pauses += 1;
  appendFileSync(join(T, 'pauses'), ms + '\\n');
  if (existsSync(join(T, 'free-at')) && Number(readFileSync(join(T, 'free-at'), 'utf8')) === pauses) for (const f of readdirSync(join(T, 'busy'))) writeFileSync(join(T, 'busy', f), '');
};
syncBuiltinESMExports();
`;

interface Outdated {
  readonly formulae?: { name: string; installed_versions: string[]; current_version: string; pinned?: boolean }[];
  readonly casks?: { name: string; installed_versions: string[]; current_version: string }[];
}

function job(t: TestContext, versions: { claude: string; git: string; node: string; bun?: string }) {
  const root = tempDir(t);
  const bin = join(root, 'bin');
  const state = join(root, 'state');
  for (const dir of [bin, state]) mkdirSync(dir);
  writeFileSync(join(bin, 'brew'), BREW, { mode: 0o755 });
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "$(cat "$T/v-claude-code") (Claude Code)"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'git'), '#!/bin/sh\necho "git version $(cat "$T/v-git")"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'node'), '#!/bin/sh\necho "v$(cat "$T/v-node")"\n', { mode: 0o755 });
  // Only where a Bun project had install get it (FR 0022).
  if (versions.bun) writeFileSync(join(bin, 'bun'), '#!/bin/sh\ncat "$T/v-bun"\n', { mode: 0o755 });
  const put = (name: string, text: string) => writeFileSync(join(root, name), text);
  put('v-claude-code', versions.claude);
  put('v-git', versions.git);
  put('v-node', versions.node);
  if (versions.bun) put('v-bun', versions.bun);
  put('outdated.json', JSON.stringify({ formulae: [], casks: [] }));
  put('clock.mjs', CLOCK);
  const lines = (name: string) => (existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8').trimEnd().split('\n') : []);
  return {
    root,
    state,
    put,
    outdated: (o: Outdated) => put('outdated.json', JSON.stringify({ formulae: o.formulae ?? [], casks: o.casks ?? [] })),
    /** What comes next of a tool, once brew upgrades it. */
    next: (name: string, version: string) => put(`next-${name}`, version),
    run: () => {
      const r = spawnSync(process.execPath, ['--import', pathToFileURL(join(root, 'clock.mjs')).href, SCRIPT, state], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, T: root } });
      const status: unknown = existsSync(join(state, 'status.json')) ? JSON.parse(readFileSync(join(state, 'status.json'), 'utf8')) : undefined;
      return { code: r.status, stderr: r.stderr, status: status as Record<string, unknown> & { tools: Record<string, { before: string; after: string }> }, raw: status, log: existsSync(join(state, 'update.log')) ? readFileSync(join(state, 'update.log'), 'utf8') : '' };
    },
    calls: () => lines('calls'),
    /** What each brew upgrade found in HOMEBREW_NO_AUTO_UPDATE. */
    upgradeEnv: () => lines('upgrade-env'),
    /** The job's pauses, in ms. */
    pauses: () => lines('pauses').map(Number),
    /** A project's claim file beside the job's reports, with this text; its path. */
    claim: (project: string, text: string) => {
      mkdirSync(join(root, 'busy'), { recursive: true });
      const path = join(root, 'busy', project);
      writeFileSync(path, text);
      return path;
    },
  };
}

const V = { claude: '2.1.332', git: '2.56.0', node: '26.14.0' };

test('the job: nothing outdated is a report with nothing done, readable by every user', (t) => {
  const j = job(t, V);
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(j.calls(), ['update --quiet', 'outdated --json=v2 --greedy-auto-updates']);
  assert.deepEqual(r.status.tools, { claude: { before: '2.1.332', after: '2.1.332' }, git: { before: '2.56.0', after: '2.56.0' }, node: { before: '26.14.0', after: '26.14.0' }, bun: { before: null, after: null } });
  assert.deepEqual([r.status['failed'], r.status['held'], r.status['later'], r.status['major']], [[], [], { failed: [], held: [] }, {}]);
  assert.equal(r.status['format'], 1);
  assert.ok(parseToolsStatus(r.raw), 'a report the daemons read');
  for (const file of ['status.json', 'update.log']) assert.equal(statSync(join(j.state, file)).mode & 0o777, 0o644, file);
  assert.match(r.log, /^\$ brew update --quiet$/m);
});

test('the job: claude, git and node within its major are upgraded; the report names from and to', (t) => {
  const j = job(t, V);
  j.outdated({
    formulae: [
      { name: 'git', installed_versions: ['2.56.0'], current_version: '2.56.1' },
      { name: 'node', installed_versions: ['26.14.0_2'], current_version: '26.15.0' },
      // Not egon's: left to its owner.
      { name: 'jq', installed_versions: ['1.7'], current_version: '1.8' },
    ],
    casks: [{ name: 'claude-code', installed_versions: ['2.1.332'], current_version: '2.1.339' }],
  });
  j.next('claude-code', '2.1.339');
  j.next('git', '2.56.1');
  j.next('node', '26.15.0');
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(j.calls().slice(2), ['upgrade --cask --greedy-auto-updates claude-code', 'upgrade --formula git', 'upgrade --formula node']);
  assert.deepEqual(r.status.tools, { claude: { before: '2.1.332', after: '2.1.339' }, git: { before: '2.56.0', after: '2.56.1' }, node: { before: '26.14.0', after: '26.15.0' }, bun: { before: null, after: null } });
  assert.deepEqual(r.status['failed'], []);
});

test('the job: a new major of node waits for a person, the rest goes on', (t) => {
  const j = job(t, V);
  j.outdated({ formulae: [{ name: 'node', installed_versions: ['26.14.0_2'], current_version: '27.0.0' }], casks: [{ name: 'claude-code', installed_versions: ['2.1.332'], current_version: '2.1.339' }] });
  j.next('claude-code', '2.1.339');
  const r = j.run();
  assert.equal(r.code, 0);
  assert.ok(!j.calls().some((c) => c.endsWith(' node')), 'node is not upgraded');
  assert.deepEqual(r.status['major'], { node: { version: '27.0.0', running: '26.14.0' } });
  assert.equal(r.status.tools['claude']?.after, '2.1.339');
});

// FR 0022: bun, where a Bun project had install get it, within its major as node.
test('the job: bun is upgraded within its major, and a new major of it waits for a person', (t) => {
  const j = job(t, { ...V, bun: '1.4.4' });
  j.outdated({ formulae: [{ name: 'bun', installed_versions: ['1.4.4'], current_version: '1.4.5' }] });
  j.next('bun', '1.4.5');
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(j.calls().slice(2), ['upgrade --formula bun']);
  assert.deepEqual(r.status.tools['bun'], { before: '1.4.4', after: '1.4.5' });
  assert.ok(parseToolsStatus(r.raw));

  const major = job(t, { ...V, bun: '1.4.5' });
  major.outdated({ formulae: [{ name: 'bun', installed_versions: ['1.4.5'], current_version: '2.0.0' }] });
  const m = major.run();
  assert.equal(m.code, 0);
  assert.ok(!major.calls().some((c) => c.endsWith(' bun')), 'bun is not upgraded');
  assert.deepEqual(m.status['major'], { bun: { version: '2.0.0', running: '1.4.5' } });
  assert.deepEqual(parseToolsStatus(m.raw)?.major, { bun: { version: '2.0.0', running: '1.4.5' } });

  // A failed upgrade of bun goes under `later`, so a release before egon-tools 2 still reads the
  // report (code review of FR 0022); egon reads it with the rest.
  const fails = job(t, { ...V, bun: '1.4.4' });
  fails.outdated({ formulae: [{ name: 'bun', installed_versions: ['1.4.4'], current_version: '1.4.5' }] });
  fails.put('fail-bun', '');
  const f = fails.run();
  assert.equal(f.code, 1);
  assert.deepEqual([f.status['failed'], f.status['later']], [[], { failed: [{ tool: 'bun', step: 'upgrade' }], held: [] }]);
  assert.deepEqual(parseToolsStatus(f.raw)?.failed, [{ tool: 'bun', step: 'upgrade' }]);
});

test('the job: a failed upgrade is named with its step, brew\'s words stay in the log, the others go on', (t) => {
  const j = job(t, V);
  j.outdated({ formulae: [{ name: 'git', installed_versions: ['2.56.0'], current_version: '2.56.1' }], casks: [{ name: 'claude-code', installed_versions: ['2.1.332'], current_version: '2.1.339' }] });
  j.put('fail-claude-code', '');
  j.next('git', '2.56.1');
  const r = j.run();
  assert.equal(r.code, 1);
  assert.deepEqual(r.status['failed'], [{ tool: 'claude', step: 'upgrade' }]);
  assert.equal(r.status.tools['git']?.after, '2.56.1');
  assert.equal(r.status.tools['claude']?.after, '2.1.332');
  assert.match(r.log, /Error: claude-code: SHA256 mismatch/);
  assert.doesNotMatch(readFileSync(join(j.state, 'status.json'), 'utf8'), /SHA256/);
  assert.ok(parseToolsStatus(r.raw));
});

test('the job: brew update failing upgrades nothing; a formula a person pinned stays', (t) => {
  const down = job(t, V);
  down.put('fail-update', '');
  const r = down.run();
  assert.equal(r.code, 1);
  assert.deepEqual(down.calls(), ['update --quiet']);
  assert.deepEqual(r.status['failed'], [{ tool: 'brew', step: 'update' }]);

  const pinned = job(t, V);
  pinned.outdated({ formulae: [{ name: 'node', installed_versions: ['26.14.0_2'], current_version: '26.15.0', pinned: true }] });
  const p = pinned.run();
  assert.equal(p.code, 0);
  assert.deepEqual(p.status['held'], ['node']);
  assert.equal(pinned.calls().length, 2, 'no upgrade');
});

// FR 0048: the job upgrades nothing while a project's run says that it is busy.
const SINCE = '2026-12-22T02:28:06.000Z';
const claimOf = (pid: number, since = SINCE) => `${JSON.stringify({ pid, since })}\n`;
const GIT = { name: 'git', installed_versions: ['2.56.0'], current_version: '2.56.1' };
const CLAUDE = { name: 'claude-code', installed_versions: ['2.1.332'], current_version: '2.1.339' };
const MINUTE = 60_000;

/** A job with a newer git. */
function gitJob(t: TestContext) {
  const j = job(t, V);
  j.outdated({ formulae: [GIT] });
  j.next('git', '2.56.1');
  return j;
}

/** The ID of a process that has ended. */
function gonePid(): number {
  const r = spawnSync('/bin/sh', ['-c', 'exit 0']);
  assert.ok(r.pid > 0);
  return r.pid;
}

test('R1.1: no folder busy: git is upgraded without a pause, the report has no waited', (t) => {
  const j = gitJob(t);
  assert.ok(!existsSync(join(j.root, 'busy')));
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(j.pauses(), []);
  assert.deepEqual(r.status.tools['git'], { before: '2.56.0', after: '2.56.1' });
  assert.ok(!('waited' in r.status));
  // Only what the job found: brew must not fetch newer data by itself before an upgrade.
  assert.deepEqual(j.upgradeEnv(), ['git NO_AUTO_UPDATE=1']);
});

test('R1.2: busy at the first look and free at the second: the upgrade runs after it', (t) => {
  const j = gitJob(t);
  j.claim('o-r', claimOf(process.pid));
  j.put('free-at', '1');
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(j.pauses(), [5 * MINUTE], 'one pause of five minutes');
  assert.deepEqual(r.status.tools['git'], { before: '2.56.0', after: '2.56.1' });
  assert.ok(!('waited' in r.status));
  assert.ok(r.log.includes(`o-r, process ${process.pid}, since ${SINCE}`), r.log);
  assert.ok(r.log.indexOf(`process ${process.pid}`) < r.log.indexOf('$ brew upgrade'), 'the upgrade comes after the looks');
});

test('R1.3: busy until the limit: nothing is upgraded, and the report says who, how long and what', (t) => {
  const j = job(t, V);
  j.outdated({ formulae: [GIT], casks: [CLAUDE] });
  j.claim('a-b', claimOf(process.pid));
  j.claim('idle', '');
  const r = j.run();
  assert.equal(r.code, 0, 'a night that waited did not fail');
  assert.ok(!j.calls().some((c) => c.startsWith('upgrade')), 'no brew upgrade');
  assert.equal(r.status['format'], 1);
  assert.deepEqual(r.status.tools, { claude: { before: '2.1.332', after: '2.1.332' }, git: { before: '2.56.0', after: '2.56.0' }, node: { before: '26.14.0', after: '26.14.0' }, bun: { before: null, after: null } });
  assert.deepEqual([r.status['failed'], r.status['held'], r.status['later'], r.status['major']], [[], [], { failed: [], held: [] }, {}]);
  assert.deepEqual(r.status['waited'], { minutes: 180, projects: ['a-b'], tools: ['claude', 'git'] });
  assert.deepEqual(j.pauses(), Array.from({ length: 36 }, () => 5 * MINUTE), 'every five minutes for three hours');
  assert.equal(r.log.split(`a-b, process ${process.pid}, since ${SINCE}`).length - 1, 37, 'at every look');
  assert.deepEqual(parseToolsStatus(r.raw)?.waited, { minutes: 180, projects: ['a-b'], tools: ['claude', 'git'] }, 'the daemons read it');
});

test('R1.4: a claim whose process is gone does not count', (t) => {
  const j = gitJob(t);
  j.claim('o-r', claimOf(gonePid()));
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(j.pauses(), []);
  assert.equal(r.status.tools['git']?.after, '2.56.1');
  assert.ok(!('waited' in r.status));
});

test('R1.5: a process of another user counts, though the job may not signal it', (t) => {
  const j = gitJob(t);
  j.claim('o-r', claimOf(1));
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!j.calls().some((c) => c.startsWith('upgrade')));
  assert.deepEqual(r.status['waited'], { minutes: 180, projects: ['o-r'], tools: ['git'] });
});

test('R1.6: a file that is no claim does not count: the log names its path, nothing repeats its text', (t) => {
  const own = String(process.pid);
  for (const text of [
    'do-not-repeat-me',
    `{"pid":"${own}","since":"${SINCE}"}`,
    `{"pid":0,"since":"${SINCE}"}`,
    `{"pid":-1,"since":"${SINCE}"}`,
    `{"pid":${own}.5,"since":"${SINCE}"}`,
    `{"pid":${own}}`,
    // What Date.parse takes for a date all the same.
    `{"pid":${own},"since":"2026 (do-not-repeat-me)"}`,
    `{"pid":${own},"since":"do-not-repeat-me 1"}`,
    `{"pid":${own},"since":"2026-13-45T99:00:00.000Z"}`,
    `[{"pid":${own},"since":"${SINCE}"}]`,
    'null',
    `{"pid":${own},"since":"${SINCE}"}${' '.repeat(1024)}`,
  ]) {
    const j = gitJob(t);
    const path = j.claim('o-r', text);
    const r = j.run();
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(j.pauses(), [], text);
    assert.equal(r.status.tools['git']?.after, '2.56.1', text);
    assert.ok(r.log.includes(path), `the path of ${text}`);
    for (const said of [r.log, JSON.stringify(r.raw), r.stderr]) assert.doesNotMatch(said, /do-not-repeat-me/);
  }
});

test('R1.6: a claim of at most 1024 bytes counts, and only its process ID and date are said', (t) => {
  const j = gitJob(t);
  const claim = `{"pid":${process.pid},"since":"2026-12-22T03:28:06+01:00","note":"do-not-repeat-me"}`;
  j.claim('o-r', claim.padEnd(1024));
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.status['waited'], { minutes: 180, projects: ['o-r'], tools: ['git'] });
  assert.ok(r.log.includes(`o-r, process ${process.pid}, since ${SINCE}`), r.log);
  assert.doesNotMatch(r.log + JSON.stringify(r.raw), /do-not-repeat-me/);
});

test('R1.1: a link, a folder, a name that is no project\'s and a file the job cannot read are no claim', (t) => {
  const j = gitJob(t);
  j.claim('Not_a_project', claimOf(process.pid));
  j.claim('a'.repeat(21), claimOf(process.pid));
  mkdirSync(join(j.root, 'busy', 'folder'));
  j.put('elsewhere', claimOf(process.pid));
  symlinkSync(join(j.root, 'elsewhere'), join(j.root, 'busy', 'link'));
  const closed = j.claim('closed', claimOf(process.pid));
  chmodSync(closed, 0o000);
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(j.pauses(), []);
  assert.equal(r.status.tools['git']?.after, '2.56.1');
  assert.ok(r.log.includes(closed), 'a file it could not take as a claim');
});

test('R1.7: nothing to upgrade but a new major: no claim is looked at', (t) => {
  const j = job(t, V);
  j.outdated({ formulae: [{ name: 'node', installed_versions: ['26.14.0_2'], current_version: '27.0.0' }] });
  j.claim('o-r', claimOf(process.pid));
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(j.pauses(), []);
  assert.deepEqual(r.status['major'], { node: { version: '27.0.0', running: '26.14.0' } });
  assert.ok(!('waited' in r.status));
  assert.doesNotMatch(r.log, /o-r/);
});

test('R1.3: a busy night still names what is pinned and a new major, and lists neither as left', (t) => {
  const j = job(t, V);
  j.outdated({ formulae: [{ ...GIT, pinned: true }, { name: 'node', installed_versions: ['26.14.0_2'], current_version: '27.0.0' }], casks: [CLAUDE] });
  j.claim('o-r', claimOf(process.pid));
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.status['held'], r.status['major']], [['git'], { node: { version: '27.0.0', running: '26.14.0' } }]);
  assert.deepEqual((r.status['waited'] as { tools: string[] }).tools, ['claude']);
});

// R5.1 is the test of bun within its major above.
test('R5.5: a busy night leaves bun as it is and names it', (t) => {
  const j = job(t, { ...V, bun: '1.4.4' });
  j.outdated({ formulae: [{ name: 'bun', installed_versions: ['1.4.4'], current_version: '1.4.5' }] });
  j.next('bun', '1.4.5');
  j.claim('o-r', claimOf(process.pid));
  const r = j.run();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.status.tools['bun'], { before: '1.4.4', after: '1.4.4' });
  assert.deepEqual(r.status['waited'], { minutes: 180, projects: ['o-r'], tools: ['bun'] });
  assert.deepEqual(r.status['later'], { failed: [], held: [] });
});

test('R6.1: the job carries the number 3, so an older release\'s install does not put the old one back', () => {
  assert.equal(readFileSync(SCRIPT, 'utf8').split('\n')[0], '// egon-tools 3');
});

test('the job imports nothing but Node\'s own modules, and carries its number (ADR-010 §2.10)', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  const imports = [...text.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.ok(imports.length > 0);
  assert.ok(imports.every((i) => i?.startsWith('node:')), imports.join(', '));
  assert.match(text, /^\/\/ egon-tools [0-9]+$/m);
});
