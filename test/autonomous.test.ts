// Autonomous operation (ADR-010 §2.4, §2.5): one FR from start to merge with the agent as a user
// of its own, through a stand-in for sudo (helpers/sudo.ts). Every session, profile command and
// git call in a clone runs as the agent, with its HOME, in its clones; whatever it started ends
// after each; the core's own worktree and run state stay the core's.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultDeps, type ToolsDeps } from '../core/run.ts';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { fetchOrigin, type Repo } from '../core/repo.ts';
import { clearHalt, readLastFailure, setHalt } from '../core/runstate.ts';
import { stopOn } from '../core/shutdown.ts';
import { Git } from '../core/wrap/git.ts';
import { Stopping, stopStarting } from '../core/wrap/proc.ts';
import { readFrState, updateFrState } from '../core/state.ts';
import { parseToolsStatus } from '../core/tools.ts';
import { readEvents } from './helpers/events.ts';
import { fakeRunner, result, testCtx } from './helpers/ctx.ts';
import { defaultScript, makeWorld, REVIEW_CLEAN, VERIFY, type World, type WorldOptions } from './helpers/run-world.ts';
import { frText, profileText } from './helpers/fr.ts';
import { fakeSudo } from './helpers/sudo.ts';
import { agentKeepNames } from '../core/env.ts';
import { agentExecText } from '../core/host/install.ts';
import { project, type HostSystem } from '../core/host/system.ts';
import type { Ctx } from '../core/context.ts';

const AGENT = '_egon_o-r_agent';

/** Every folder and file below `dir` with its mode. */
function modes(dir: string): [string, number, boolean][] {
  const out: [string, number, boolean][] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const st = lstatSync(path);
    out.push([path, st.mode & 0o777, st.isDirectory()]);
    if (st.isDirectory()) out.push(...modes(path));
  }
  return out;
}

/** A run world as `egon host install` lays a project out: /…/host/o-r/repo, the agent through sudo. */
async function autonomousWorld(t: TestContext, options: WorldOptions = {}) {
  const w = await makeWorld(t, { ...options, at: 'host/o-r/repo' });
  const host = join(w.repo.root, 'host', 'o-r');
  const home = join(host, 'home', 'agent');
  mkdirSync(join(host, 'work'), { recursive: true });
  mkdirSync(join(w.r.main, '.claude'), { recursive: true });
  writeFileSync(join(w.r.main, '.claude', 'egon.local.md'), '---\noperation: autonomous\n---\n');
  appendFileSync(join(w.r.commonDir, 'info', 'exclude'), '.claude/egon.local.md\n');
  const sudo = fakeSudo(t);
  Object.assign(w.ctx.config, { hostRoot: join(w.repo.root, 'host'), bins: { ...w.ctx.config.bins, sudo: sudo.path } });
  Object.assign(w.ctx.config.env, { USER: '_egon_o-r', LOGNAME: '_egon_o-r', SHELL: '/bin/zsh' });
  return { w, host, home, sudo };
}

test('autonomous: build, review and merge with every session and profile command as the agent', async (t) => {
  const { w, host, home, sudo } = await autonomousWorld(t);

  const r = await w.run();
  assert.deepEqual(r, { end: 'idle', message: 'nothing to take' });
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');

  // Sessions: as the agent, in its clone, with its HOME; sudo sets USER and LOGNAME.
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  for (const call of w.calls) {
    assert.deepEqual(call.options.asUser, { user: AGENT, sudo: sudo.path });
    assert.equal(call.options.cwd, join(host, 'work', '0001'));
    const env = call.options.env ?? {};
    assert.equal(env['HOME'], home);
    assert.equal(env['TMPDIR'], join(home, 'tmp'));
    assert.equal(env['CLAUDE_CONFIG_DIR'], join(home, 'claude'));
    assert.deepEqual([env['USER'], env['LOGNAME'], env['SHELL']], [undefined, undefined, undefined]);
    assert.equal(env['EGON_STATE'], w.r.stateDir);
  }

  // Profile commands: verify on the base and of the FR, as the agent, in its clones.
  const commands = sudo.calls().filter((c) => c.command === '/bin/sh' && (c.args[1] ?? '').startsWith('exec 2>&1'));
  assert.ok(commands.length >= 2, `${commands.length} profile commands`);
  for (const c of commands) {
    assert.equal(c.user, AGENT);
    assert.equal(c.env['HOME'], home);
    assert.equal(c.env['USER'], AGENT);
  }
  // git in the clones as the agent; the clones made with --no-local.
  const clones = sudo.calls().filter((c) => c.command === 'git' && c.args.includes('clone'));
  assert.deepEqual(clones.map((c) => c.args.at(-1)), [join(host, 'work', 'base'), join(host, 'work', '0001')]);
  assert.ok(clones.every((c) => c.user === AGENT && c.args.includes('--no-local')));
  // Ended after every session and profile command, and once when the run started.
  assert.ok(sudo.sweeps().length >= w.calls.length + commands.length + 1, `${sudo.sweeps().length} sweeps`);
  assert.ok(sudo.calls().every((c) => c.user === AGENT), 'nothing runs as anyone but the agent');

  // finish removed the FR's clone; the clone of the base stays for the next base commit.
  assert.ok(!existsSync(join(host, 'work', '0001')));
  assert.ok(existsSync(join(host, 'work', 'base', '.git')));
});

// ADR-010 §2.13
test('autonomous with the agent\'s wrapper: every session and command goes through it, with names sudo keeps', async (t) => {
  const { w, host, sudo } = await autonomousWorld(t);
  const exec = join(host, 'bin', 'agent-exec');
  mkdirSync(join(host, 'bin'), { recursive: true });
  const sys = { launchDaemons: '/Library/LaunchDaemons', sudoersDir: '/etc/sudoers.d' } as HostSystem;
  const p = project({ config: { hostRoot: join(w.repo.root, 'host') } } as Ctx, sys, 'o-r', 'o/r');
  // As install wrote it, but before a name this release passes: the run takes nothing and says so.
  writeFileSync(exec, agentExecText(w.ctx.config.pluginRoot, p, agentKeepNames([], []).filter((n) => n !== 'BASH_MAX_TIMEOUT_MS')));
  const waiting = await w.run();
  assert.equal(waiting.end, 'refused');
  assert.match(waiting.message ?? '', /the agent's wrapper .*agent-exec keeps no BASH_MAX_TIMEOUT_MS/);
  assert.equal(w.fake.prs.length, 0, 'no FR taken');
  assert.ok(!sudo.calls().some((c) => c.exec === exec && c.names.includes('BASH_MAX_TIMEOUT_MS')), 'nothing went through the wrapper with a name it would refuse');
  writeFileSync(exec, agentExecText(w.ctx.config.pluginRoot, p, agentKeepNames([], [])));

  const r = await w.run();
  assert.deepEqual(r, { end: 'idle', message: 'nothing to take' });
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  for (const call of w.calls) assert.deepEqual(call.options.asUser, { user: AGENT, sudo: sudo.path, exec });
  const calls = sudo.calls().filter((c) => !(c.command === '/bin/sh' && /kill -KILL -1/.test(c.args.join(' '))));
  assert.ok(calls.length > 0 && calls.every((c) => c.exec === exec), 'nothing but the sweep goes around the wrapper');
  // Every name the core hands over is one sudo keeps for the wrapper: none is dropped unseen.
  const keep = agentKeepNames([], []);
  const kept = (n: string) => keep.some((k) => (k.endsWith('*') ? n.startsWith(k.slice(0, -1)) : n === k));
  const names = new Set(calls.flatMap((c) => c.names));
  for (const name of names) assert.ok(kept(name), name);
  // The sweep needs no domain: through the first rule, so it works where the wrapper does not.
  assert.ok(sudo.sweeps().length >= 1 && sudo.sweeps().every((c) => c.exec === undefined), 'the sweep goes through sudo -u');
});

test('autonomous: a halt is said once and waited out; launchd would only start the run again', async (t) => {
  const { w } = await autonomousWorld(t);
  setHalt(w.r, { fr: '0001', reason: 'stop condition 9: red on main', at: '2026-12-01T08:00:00.000Z', cause: 'post_merge' });
  let looks = 0;
  const before = w.clock.t;
  const r = await w.run(undefined, { once: false, stopWatching: () => ++looks >= 3 });
  assert.equal(r.end, 'refused');
  assert.equal(looks, 3);
  assert.equal(w.channel.notices.filter((n) => n.event === 'halted').length, 1, 'said once');
  // The run state is the core's, in /var/egon: a person sees it through egon host do.
  assert.match(w.channel.notices[0]?.next ?? '', /^see egon host do status$/);
  assert.equal(w.clock.t - before, 3 * 120_000, 'it looked again every two minutes');
  assert.equal(w.sessions.length, 0);
});

test('autonomous: the agent\'s group reads the run state, never writes it, also what an earlier version left private (ADR-010 §2.4)', async (t) => {
  const { w } = await autonomousWorld(t);
  // Left by a version before: the core's alone, so the agent could not read the session's
  // settings or brief (live, 2026-12-04: "Refusing to read a file whose path could not be vetted").
  mkdirSync(join(w.r.stateDir, 'pick'), { recursive: true, mode: 0o700 });
  chmodSync(w.r.stateDir, 0o700);
  writeFileSync(join(w.r.stateDir, 'pick', 'brief.md'), 'old\n', { mode: 0o600 });
  const r = await w.run();
  assert.equal(r.end, 'idle');
  assert.equal(lstatSync(w.r.stateDir).mode & 0o777, 0o750);
  const all = modes(w.r.stateDir);
  assert.ok(all.some(([path]) => path.endsWith('session-settings.json')), 'the session settings are in it');
  assert.ok(all.some(([path]) => path.includes('/briefs/')), 'the briefs are in it');
  // docker's credential helper runs: the agent's group may execute it.
  for (const [path, mode, dir] of all) assert.equal(mode, dir || path.includes('/isolated/bin/') ? 0o750 : 0o640, path);
});

test('attended, the run state stays the core\'s alone', async (t) => {
  const w = await makeWorld(t);
  assert.equal((await w.run()).end, 'idle');
  assert.equal(lstatSync(w.r.stateDir).mode & 0o777, 0o700);
  const all = modes(w.r.stateDir);
  assert.ok(all.length > 5);
  for (const [path, mode, dir] of all) assert.equal(mode, dir || path.includes('/isolated/bin/') ? 0o700 : 0o600, path);
});

test('attended, a halt still ends the run at once', async (t) => {
  const w = await makeWorld(t);
  setHalt(w.r, { fr: '0001', reason: 'stop condition 9: red on main', at: '2026-12-01T08:00:00.000Z', cause: 'post_merge' });
  const r = await w.run(undefined, { once: false, stopWatching: () => true });
  assert.equal(r.end, 'refused');
  assert.equal(w.channel.notices.length, 1);
});

const pinTo = (ref: string) => `${JSON.stringify({ enabledPlugins: { 'egon@egon': true }, extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'o/egon', ref } } } }, null, 2)}\n`;

test('autonomous: the daemon follows a raised pin itself, installs exactly it and ends; launchd starts the new one (Boris, 2026-12-06)', async (t) => {
  const { w } = await autonomousWorld(t);
  await w.pushToBase({ '.claude/settings.json': pinTo('v0.1.10') }, 'chore: pin egon v0.1.10');
  const installed: string[] = [];
  const r = await w.run(undefined, {
    installedRelease: '0.1.5',
    once: false,
    installPinned: async (profile) => {
      installed.push(profile.base);
      return ['Installed v0.1.10 here.'];
    },
  });
  assert.deepEqual(r, { end: 'updated', message: 'egon follows the pin: installed v0.1.10 (it was running v0.1.5)' });
  assert.deepEqual(installed, ['main'], 'the pin of the base, once');
  const notice = w.channel.notices.at(-1);
  assert.deepEqual([notice?.event, notice?.release, notice?.next], ['updated', 'v0.1.10', 'the daemon restarts with it within a few minutes']);
  assert.equal(readFrState(w.r, '0001'), undefined, 'no FR started on the old code');
  assert.deepEqual(w.sessions, []);
});

// 2026-12-11: a release that cannot read a newer profile ended every five minutes and never followed the pin.
test('autonomous: the daemon follows a raised pin also when the profile holds keys only the newer release knows', async (t) => {
  const { w } = await autonomousWorld(t);
  const profile = readFileSync(join(w.repo.work, '.claude', 'egon.md'), 'utf8');
  await w.pushToBase({ '.claude/settings.json': pinTo('v0.1.10'), '.claude/egon.md': profile.replace('---\n', '---\nfuture_key: 1\n') }, 'chore: pin egon v0.1.10');
  const r = await w.run(undefined, { installedRelease: '0.1.5', once: false, installPinned: async () => ['Installed v0.1.10 here.'] });
  assert.deepEqual(r, { end: 'updated', message: 'egon follows the pin: installed v0.1.10 (it was running v0.1.5)' });
  assert.deepEqual(w.sessions, []);
});

test('a profile this release cannot read is still refused where the pin is its own', async (t) => {
  const { w } = await autonomousWorld(t);
  const profile = readFileSync(join(w.repo.work, '.claude', 'egon.md'), 'utf8');
  await w.pushToBase({ '.claude/settings.json': pinTo('v0.1.5'), '.claude/egon.md': profile.replace('---\n', '---\nfuture_key: 1\n') }, 'chore: a key of a later release');
  await assert.rejects(w.run(undefined, { installedRelease: '0.1.5' }), /future_key is not a known key/);
  assert.deepEqual(w.sessions, []);
});

test('autonomous: an install of the pin that fails is said, and the run waits; egon host do update is the way by hand', async (t) => {
  const { w } = await autonomousWorld(t);
  await w.pushToBase({ '.claude/settings.json': pinTo('v0.1.10') }, 'chore: pin egon v0.1.10');
  let looks = 0;
  const r = await w.run(undefined, {
    installedRelease: '0.1.5',
    once: false,
    installPinned: async () => {
      throw new Error('claude plugin update egon@egon --scope project failed (exit 1): network');
    },
    stopWatching: () => ++looks >= 2,
  });
  assert.equal(r.end, 'refused');
  // The run waits; it has not failed.
  assert.equal(w.channel.notices.filter((n) => n.event === 'failed').length, 0);
  const failed = w.channel.notices.filter((n) => n.event === 'waiting');
  assert.equal(failed.length, 1, 'said once while it waits');
  assert.equal(failed[0]?.line, 'the pin requires egon v0.1.10, but installing it failed: claude plugin update egon@egon --scope project failed (exit 1): network');
  assert.equal(failed[0]?.next, 'egon host do update tries it manually; egon host do status shows the run');
  assert.deepEqual(failed[0]?.waiting, { for: 'install', pinned: 'v0.1.10', running: 'v0.1.5' });
  assert.deepEqual(w.sessions, []);
});

test('autonomous: the pinned release installed already, yet the old one runs: said once as a fault, never an update every few minutes', async (t) => {
  const { w } = await autonomousWorld(t);
  await w.pushToBase({ '.claude/settings.json': pinTo('v0.1.10') }, 'chore: pin egon v0.1.10');
  let looks = 0;
  const r = await w.run(undefined, { installedRelease: '0.1.5', once: false, installPinned: async () => [], stopWatching: () => ++looks >= 3 });
  assert.equal(r.end, 'refused');
  assert.equal(w.channel.notices.filter((n) => n.event === 'updated').length, 0);
  // The run waits; it has not failed.
  assert.equal(w.channel.notices.filter((n) => n.event === 'failed').length, 0);
  const failed = w.channel.notices.filter((n) => n.event === 'waiting');
  assert.equal(failed.length, 1);
  assert.equal(failed[0]?.line, 'the pin requires egon v0.1.10, but installing it failed: it is already installed, but this run is still on egon v0.1.5');
});

// The tools of the Mac (ADR-010 §2.10): the nightly job's report, a new claude, a new node.
const tools = (over: Partial<ToolsDeps> = {}): ToolsDeps => ({
  report: () => undefined,
  claudeVersion: async () => '2.1.332',
  liveCheck: async () => ({ ok: true, detail: 'answered' }),
  nodeVersion: async () => process.versions.node,
  hostLevel: () => ({ level: 2, need: 2 }),
  gitVersion: async () => '2.56.1',
  gitCheck: async () => undefined,
  ...over,
});

const REPORT = {
  format: 1,
  at: '2026-12-01T02:30:11.000Z',
  owner: 'mini',
  tools: { claude: { before: '2.1.332', after: '2.1.339' }, git: { before: '2.56.0', after: '2.56.0' }, node: { before: '26.14.0', after: '26.14.0' } },
  failed: [],
  held: [],
  major: { node: { version: '27.0.0', running: '26.14.0' } },
};

test('autonomous: the nightly report is told once; a waiting major is said at every start of the run (Boris, 2026-12-07)', async (t) => {
  const { w } = await autonomousWorld(t);
  const report = parseToolsStatus(REPORT);
  const deps = { tools: tools({ report: () => report }) };
  assert.equal((await w.run(undefined, deps)).end, 'idle');
  assert.equal((await w.run(undefined, deps)).end, 'idle');
  const told = w.channel.notices.filter((n) => n.event === 'tools');
  assert.equal(told.length, 1, 'once, not at every run');
  assert.deepEqual(told[0]?.tools, { updated: [{ tool: 'claude', from: '2.1.332', to: '2.1.339' }], failed: [], majors: [{ tool: 'node', version: '27.0.0', running: '26.14.0' }] });
  assert.equal(told[0]?.next, 'egon host list shows the tools and the last nightly update');
  const major = /^node 27\.0\.0 is available; egon's tools stay on node 26\.14\.0 until a person upgrades them\. Once every project on this Mac supports it .* run as mini: brew upgrade node$/;
  assert.equal(w.ctx.captured.stdout.filter((l) => major.test(l)).length, 2, 'at both starts');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete', 'the tools stop nothing');
});

// FR 0048
for (const [id, projects, who] of [
  ['R2.1', ['o-r'], 'this project was still busy'],
  ['R2.2', ['x-y'], 'another project on this Mac was still busy'],
] as const) {
  test(`${id}: autonomous: a night that upgraded nothing because ${projects[0]} was busy is told once`, async (t) => {
    const { w } = await autonomousWorld(t);
    const report = parseToolsStatus({
      ...REPORT,
      tools: { ...REPORT.tools, claude: { before: '2.1.332', after: '2.1.332' } },
      major: {},
      waited: { minutes: 180, projects, tools: ['git'] },
    });
    assert.ok(report);
    const deps = { tools: tools({ report: () => report }) };
    assert.equal((await w.run(undefined, deps)).end, 'idle');
    assert.equal((await w.run(undefined, deps)).end, 'idle');
    const told = w.channel.notices.filter((n) => n.event === 'tools');
    assert.equal(told.length, 1, 'once, not at the next start');
    assert.equal(told[0]?.line, `the nightly update of egon's tools (2026-12-01 02:30 UTC) upgraded nothing and left git to the next night: it waited 180 minutes, and ${who}`);
    assert.equal(told[0]?.next, 'egon host list shows the tools and the last nightly update');
    const own = id === 'R2.1';
    assert.deepEqual(told[0]?.tools, { updated: [], failed: [], waited: { tools: ['git'], minutes: 180, own, others: own ? 0 : 1 } });
    assert.doesNotMatch(JSON.stringify(told[0]), /x-y/);
  });
}

test('R2.1: autonomous: two like nights in consecutive looks are each told, since each is a report of its own', async (t) => {
  const { w } = await autonomousWorld(t);
  const night = (at: string) => {
    const report = parseToolsStatus({ ...REPORT, at, tools: { ...REPORT.tools, claude: { before: '2.1.332', after: '2.1.332' } }, major: {}, waited: { minutes: 180, projects: ['o-r'], tools: ['git'] } });
    assert.ok(report);
    return report;
  };
  const told = () => w.channel.notices.filter((n) => n.event === 'tools');
  // The look that told the first night ends in a pause; the next one finds the second night.
  let pausesSince = 0;
  const report = () => night(pausesSince > 0 ? '2026-12-23T05:31:11.000Z' : '2026-12-22T05:30:58.000Z');
  let pauses = 0;
  await w.run(undefined, {
    once: false,
    stopWatching: () => {
      if (told().length > 0) pausesSince += 1;
      return ++pauses >= 6;
    },
    tools: tools({ report }),
  });
  assert.ok(pausesSince > 1, 'looks after the second night too');
  assert.deepEqual(told().map((n) => /\((.*) UTC\)/.exec(n.line)?.[1]), ['2026-12-22 05:30', '2026-12-23 05:31']);
});

test('autonomous: a new claude takes up no FR until one real session passes; a failure is said once and tried again after 30 minutes', async (t) => {
  const { w } = await autonomousWorld(t);
  const sessionsAtCheck: number[] = [];
  const deps = tools({
    claudeVersion: async () => '2.1.339',
    liveCheck: async () => {
      sessionsAtCheck.push(w.sessions.length);
      return sessionsAtCheck.length === 1 ? { ok: false, detail: 'the session failed: 401' } : { ok: true, detail: 'answered' };
    },
  });
  let looks = 0;
  await w.run(undefined, { once: false, stopWatching: () => ++looks >= 20, tools: deps });
  assert.deepEqual(sessionsAtCheck, [0, 0], 'twice, both before any session of the FR');
  const told = w.channel.notices.filter((n) => n.event === 'tools');
  assert.equal(told.length, 1);
  assert.equal(told[0]?.line, "claude 2.1.339 failed egon's check for new Claude Code versions, so no FR continues: the session failed: 401");
  assert.deepEqual(told[0]?.tools, { updated: [], failed: [], check: { version: '2.1.339' } });
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  assert.ok(w.ctx.captured.stdout.includes("claude 2.1.339 passed egon's check for new Claude Code versions"));

  // The same claude again: checked once, never again.
  await w.run(undefined, { tools: deps });
  assert.equal(sessionsAtCheck.length, 2);
});

test('autonomous: with no FR open, a run on an older node than Homebrew\'s ends, and launchd restarts it on the new one; never twice for one node', async (t) => {
  const { w } = await autonomousWorld(t);
  const deps = { tools: tools({ nodeVersion: async () => '99.0.0' }) };
  const r = await w.run(undefined, deps);
  assert.deepEqual(r, { end: 'updated', message: `Homebrew's node is 99.0.0, but this run uses ${process.versions.node}: the run ends, and launchd restarts it on the new one` });
  assert.deepEqual(w.sessions, [], 'before the next FR');
  // Started again, and still another node: the run goes on instead of ending every few minutes.
  assert.equal((await w.run(undefined, deps)).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
});

test('attended, the tools of autonomous operation play no part', async (t) => {
  const w = await makeWorld(t);
  const untouched = (): never => {
    throw new Error('the tools were asked');
  };
  const r = await w.run(undefined, { tools: { report: untouched, claudeVersion: untouched, liveCheck: untouched, nodeVersion: untouched, hostLevel: untouched, gitVersion: untouched, gitCheck: untouched } });
  assert.equal(r.end, 'idle');
  assert.equal(w.channel.notices.filter((n) => n.event === 'tools').length, 0);
});

test('autonomous: a Mac set up below the level this release needs is told once, and at every start of the run (ADR-010 §2.11)', async (t) => {
  const { w } = await autonomousWorld(t);
  let at = { level: 1, need: 2 };
  const deps = { tools: tools({ hostLevel: () => at }) };
  assert.equal((await w.run(undefined, deps)).end, 'idle');
  assert.equal((await w.run(undefined, deps)).end, 'idle');
  const told = w.channel.notices.filter((n) => n.event === 'tools');
  assert.equal(told.length, 1, 'once');
  assert.deepEqual(told[0]?.tools, { updated: [], failed: [], host: { level: 1, need: 2 } });
  const line = "egon host install must run once more on this Mac: it is set up at level 1, and this egon needs level 2. It keeps everything else. In your own terminal, in the project's checkout, run egon update first so that install also runs as this egon, then egon host install --yes";
  assert.equal(told[0]?.line, line);
  assert.equal(w.ctx.captured.stdout.filter((l) => l === line).length, 2, 'at both starts');

  // Set up again: nothing more to say; behind again later is news again.
  at = { level: 2, need: 2 };
  await w.run(undefined, deps);
  at = { level: 2, need: 3 };
  await w.run(undefined, deps);
  assert.deepEqual(w.channel.notices.filter((n) => n.event === 'tools').map((n) => n.tools?.host), [{ level: 1, need: 2 }, { level: 2, need: 3 }]);
});

// The claim of a busy run (ADR-010 §2.10, FR 0044): /var/egon/_tools/busy/<project>.

/** The project's claim file, as `egon host install` leaves it: there, and empty. */
function claimFile(w: World): { readonly path: string; readonly read: () => string } {
  const dir = join(w.repo.root, 'host', '_tools', 'busy');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'o-r');
  writeFileSync(path, '');
  return { path, read: () => readFileSync(path, 'utf8') };
}

/** `text` is a claim of this process: its ID, a date, and nothing else. */
function assertClaim(text: string, when: string): void {
  assert.notEqual(text, '', `${when}: no claim`);
  const claim = JSON.parse(text) as { pid: unknown; since: unknown };
  assert.deepEqual(Object.keys(claim).sort(), ['pid', 'since'], when);
  assert.equal(claim.pid, process.pid, when);
  assert.ok(typeof claim.since === 'string' && !Number.isNaN(Date.parse(claim.since)), `${when}: ${text}`);
}

/** Watches for `looks` pauses; what the file held in each. */
async function watchFor(w: World, looks: number, read: () => string) {
  const paused: string[] = [];
  const r = await w.run(undefined, {
    once: false,
    sleep: async (ms) => {
      w.clock.t += ms;
      if (ms === 120_000) paused.push(read());
    },
    stopWatching: () => paused.length >= looks,
  });
  return { r, paused };
}

test('FR 0044 R1.1: the claim stands while verify runs on the base and while the sessions run, and is gone when the run pauses', async (t) => {
  // verify runs in a clone below host/o-r/work/: what it sees of the claim, any user of the Mac sees.
  const verify = 'commands:\n  verify: "cat ../../../_tools/busy/o-r >> ../../../seen && { test ! -e src/a.test.ts || test -f src/a.ts; }"';
  const { w } = await autonomousWorld(t, { profile: profileText(verify) });
  const file = claimFile(w);
  const sessions: [string, string][] = [];
  const seen = join(w.repo.root, 'host', 'seen');
  let onBase = '';
  w.script = async (s) => {
    if (s.kind === 'build') onBase = readFileSync(seen, 'utf8');
    sessions.push([s.kind, file.read()]);
    if (s.kind === 'review') return REVIEW_CLEAN;
    await w.build(s.cwd);
    return { status: 'done', summary: 'built a' };
  };
  const { r, paused } = await watchFor(w, 1, file.read);
  assert.equal(r.end, 'idle');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assertClaim(onBase, 'verify on the base');
  assert.deepEqual(sessions.map(([kind]) => kind), ['build', 'review']);
  for (const [kind, text] of sessions) assertClaim(text, kind);
  assert.deepEqual(paused, [''], 'nothing left to take');
});

test('FR 0044 R1.2: no claim while the run waits for an answer; it is there again when the session goes on', async (t) => {
  const { w } = await autonomousWorld(t);
  const file = claimFile(w);
  const waiting: string[] = [];
  const sessions: string[] = [];
  w.channel.answer = () => {
    waiting.push(file.read());
    return waiting.length < 3 ? undefined : { text: '80', sender: 'owner', at: '2026-12-01T09:05:00.000Z' };
  };
  w.script = async (s) => {
    sessions.push(file.read());
    if (s.kind === 'build') return { status: 'question', question: { text: 'Default length?', context: 'T3', options: ['40', '80'] } };
    if (s.kind === 'review') return REVIEW_CLEAN;
    await w.build(s.cwd);
    return { status: 'done', summary: 'built a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(waiting, ['', '', ''], 'nothing is claimed while the question is open');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'resume', 'review']);
  for (const text of sessions) assertClaim(text, 'a session');
  assert.equal(file.read(), '', 'the run has ended');
});

test('FR 0044 R1.3: an FR that waits for an approval claims nothing between the looks', async (t) => {
  const { w } = await autonomousWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  const file = claimFile(w);
  let building = '';
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    building = file.read();
    await w.build(s.cwd);
    return { status: 'done', summary: 'built a' };
  };
  const { r, paused } = await watchFor(w, 2, file.read);
  assert.equal(r.end, 'waiting_approval');
  assertClaim(building, 'the build before it');
  assert.deepEqual(paused, ['', '']);
});

test('FR 0044 R1.4: a run that ends with an error while it drives an FR leaves no claim', async (t) => {
  const { w } = await autonomousWorld(t);
  const file = claimFile(w);
  let during = '';
  w.script = () => {
    during = file.read();
    throw new Error('the disk is full');
  };
  await assert.rejects(w.run(), /the disk is full/);
  assertClaim(during, 'the session that failed');
  assert.equal(file.read(), '');
});

test('FR 0044 R1.5: the cleanup of egon run on a signal clears its own claim, never another process\'s', async (t) => {
  const { w } = await autonomousWorld(t);
  const file = claimFile(w);
  setHalt(w.r, { fr: '0000', reason: 'red', at: 'then' });
  // The command registers its cleanup and ends at the halt; the claim is put there again, as a
  // signal in the middle of an FR finds it.
  assert.equal(await main(['run', '--once'], w.ctx), EXIT.refused);
  t.after(() => stopStarting(undefined));
  writeFileSync(file.path, `${JSON.stringify({ pid: process.pid, since: '2026-12-01T09:00:00.000Z' })}\n`);
  await stopOn('SIGTERM', () => undefined);
  assert.equal(file.read(), '');
  // A second egon run that never got the lock is stopped: the claim of the one that works stays.
  const other = `${JSON.stringify({ pid: 1, since: '2026-12-01T09:00:00.000Z' })}\n`;
  writeFileSync(file.path, other);
  await stopOn('SIGTERM', () => undefined);
  assert.equal(file.read(), other);
});

test('FR 0044 R1.6: without the folder, without the file or with one it cannot write, the run works as before and says nothing', async (t) => {
  for (const place of ['no folder', 'no file', 'read only'] as const) {
    const { w } = await autonomousWorld(t);
    const tools = join(w.repo.root, 'host', '_tools');
    const path = join(tools, 'busy', 'o-r');
    if (place !== 'no folder') mkdirSync(join(tools, 'busy'), { recursive: true });
    if (place === 'read only') writeFileSync(path, '', { mode: 0o444 });
    assert.deepEqual(await w.run(), { end: 'idle', message: 'nothing to take' }, place);
    assert.equal(w.fake.prs[0]?.state, 'MERGED', place);
    if (place === 'no folder') assert.ok(!existsSync(tools), 'no folder is made');
    if (place === 'no file') assert.deepEqual(readdirSync(join(tools, 'busy')), [], 'no file is made');
    assert.deepEqual(w.channel.events(), ['started', 'merged', 'info'], place);
    assert.doesNotMatch(JSON.stringify(w.channel.notices), /busy|claim/, place);
  }
});

test('FR 0044 R1: a claim a killed run left is cleared at the next start, also where that run only waits', async (t) => {
  const { w } = await autonomousWorld(t);
  const file = claimFile(w);
  writeFileSync(file.path, `${JSON.stringify({ pid: 99_999_999, since: '2026-12-01T03:00:00.000Z' })}\n`);
  setHalt(w.r, { fr: '0001', reason: 'red', at: '2026-12-01T08:00:00.000Z' });
  const { r, paused } = await watchFor(w, 1, file.read);
  assert.equal(r.end, 'refused');
  assert.deepEqual(paused, ['']);
});

test('FR 0044 R1: an attended run claims nothing, wherever its repository lies', async (t) => {
  const { w } = await autonomousWorld(t);
  const file = claimFile(w);
  writeFileSync(join(w.r.main, '.claude', 'egon.local.md'), '---\noperation: attended\ninstance: here\ntake: all\n---\n');
  const during: string[] = [];
  w.script = async (s) => {
    during.push(file.read());
    if (s.kind === 'review') return REVIEW_CLEAN;
    await w.build(s.cwd);
    return { status: 'done', summary: 'built a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(during, ['', '']);
});

// FR 0034 R2: a halt is said again where the run lives on.

/** Looks every two minutes for `minutes` after the first pause the run makes. */
async function looksFor(w: World, minutes: number, after: (minute: number) => Promise<void> | void = () => undefined) {
  let pauses = 0;
  return w.run(undefined, {
    once: false,
    sleep: async (ms) => {
      w.clock.t += ms;
      if (ms !== 120_000) return;
      pauses += 1;
      await after(pauses * 2);
    },
    stopWatching: () => pauses * 2 > minutes,
  });
}

const halts = (w: World) => w.channel.notices.filter((n) => n.event === 'halted');
const haltRecords = (w: World) => readEvents(w.r).filter((e) => e.event === 'notice:halted');

test('FR 0034 R2.1: started while the queue is halted, an autonomous run says the halt again', async (t) => {
  const { w } = await autonomousWorld(t);
  setHalt(w.r, { fr: '0001', reason: 'stop condition 9: red on main', at: '2026-12-01T08:00:00.000Z', cause: 'post_merge' });
  await looksFor(w, 62);
  const said = halts(w);
  assert.deepEqual(said.map((n) => n.since), [undefined, haltRecords(w)[0]?.at]);
  assert.ok(said[1]?.line.includes('stop condition 9: red on main'));
});

test('FR 0034 R2.2: the autonomous run that halted says it again, until egon resume', async (t) => {
  const { w } = await autonomousWorld(t, { profile: profileText(`${VERIFY}\n  post_merge: "exit 1"`) });
  let before = 0;
  const r = await looksFor(w, 190, (minute) => {
    if (minute !== 64) return;
    // 62 minutes after the halt: said twice. Then a person lifts it.
    before = halts(w).length;
    const lifted = clearHalt(w.r);
    assert.ok(lifted);
    updateFrState(w.r, '0001', (s) => {
      const { failure: _lifted, ...rest } = s;
      return { ...rest, status: 'running' };
    }, w.ctx.now());
  });
  assert.equal(r.end, 'idle');
  assert.equal(before, 2);
  const said = halts(w);
  assert.equal(said.length, 2, 'nothing after the halt is lifted');
  const [first, second] = said;
  assert.ok(first && second);
  assert.equal(second.since, haltRecords(w)[0]?.at);
  assert.match(second.line, /stop condition 9: post_merge failed/);
  assert.ok(second.line.startsWith(first.line));
  assert.deepEqual([second.fr, second.next, second.link], [first.fr, first.next, first.link]);
});

test('FR 0034 R2.3: within the time, the halt is said once', async (t) => {
  const { w } = await autonomousWorld(t);
  setHalt(w.r, { fr: '0001', reason: 'stop condition 9: red on main', at: '2026-12-01T08:00:00.000Z', cause: 'post_merge' });
  await looksFor(w, 6);
  assert.equal(halts(w).length, 1);
});

test('FR 0034 R1: a look that ends before the open FR does not end its state: it is said again with the time of the first', async (t) => {
  const { w, host } = await autonomousWorld(t, {
    profile: profileText(`local_env: [.env]\n${VERIFY}\nmerge: manual`),
    frs: { 'docs/features/ready/0001-a-small-feature.md': frText(), '.gitignore': '.env\n' },
  });
  writeFileSync(join(w.r.main, '.claude', 'egon.local.md'), '---\noperation: autonomous\nnotify_repeat: 4\n---\n');
  const env = join(host, 'env', '.env');
  mkdirSync(join(host, 'env'), { recursive: true });
  writeFileSync(env, 'GREETING=hello\n');
  await looksFor(w, 14, (minute) => {
    // Gone for the one look at minute 6, which ends before the FR that waits.
    if (minute === 6) rmSync(env);
    if (minute === 8) writeFileSync(env, 'GREETING=hello\n');
  });
  assert.equal(w.channel.notices.filter((n) => n.waiting?.for === 'local_env').length, 1, 'the hold was there');
  const said = w.channel.notices.filter((n) => n.event === 'waiting_approval');
  const first = readEvents(w.r).find((e) => e.event === 'notice:waiting_approval')?.at;
  assert.ok(first && said.length >= 3);
  assert.deepEqual(said.map((n) => n.since), [undefined, ...said.slice(1).map(() => first)]);
});

// FR 0045: a new git is checked before the run's first call to origin (ADR-010 §2.10).

/** Every call to origin the run makes with its own git, in order. */
function originCalls(w: World): string[] {
  const calls: string[] = [];
  const git = w.ctx.git;
  const real = git.run.bind(git);
  git.run = async (args, options) => {
    if (['fetch', 'ls-remote', 'push'].includes(args[0] ?? '') && args.includes('origin')) calls.push(args.join(' '));
    return real(args, options);
  };
  return calls;
}

const toolsTold = (w: World) => w.channel.notices.filter((n) => n.event === 'tools');
const fetchFailed = async (): Promise<never> => {
  throw new Error('git fetch origin failed: fatal: unable to access');
};

test('FR 0045 R1.1: a git that passes is checked once, before any session; the FR is merged and the version is not checked again', async (t) => {
  const { w } = await autonomousWorld(t);
  const origin = originCalls(w);
  const checks: [number, number][] = [];
  const deps = {
    tools: tools({
      gitVersion: async () => '2.98.0',
      gitCheck: async () => {
        checks.push([w.sessions.length, origin.length]);
      },
    }),
  };
  assert.equal((await w.run(undefined, deps)).end, 'idle');
  assert.deepEqual(checks, [[0, 0]], 'once, before any session and any call to origin');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
  assert.equal((await w.run(undefined, deps)).end, 'idle');
  assert.equal(checks.length, 1, 'not again for the same version, at a later start either');
});

test('FR 0045 R1.2: a git whose fetch fails: no session, no error, no failed notice, one tools notice', async (t) => {
  const { w } = await autonomousWorld(t);
  const origin = originCalls(w);
  const r = await w.run(undefined, { tools: tools({ gitVersion: async () => '2.98.0', gitCheck: fetchFailed }) });
  assert.equal(r.end, 'refused');
  assert.deepEqual(w.sessions, []);
  assert.deepEqual(origin, [], 'the run calls origin for nothing else');
  assert.equal(w.channel.notices.filter((n) => n.event === 'failed').length, 0);
  assert.equal(toolsTold(w).length, 1);
  assert.match(toolsTold(w)[0]?.line ?? '', /failed egon's check/);
  assert.equal(readLastFailure(w.r), undefined, 'no unexpected end');
});

test('FR 0045 R1.3: tried again after 30 minutes, however often the run looks, and the FR is built after the second', async (t) => {
  const { w } = await autonomousWorld(t);
  const checks: [number, number][] = [];
  const deps = tools({
    gitVersion: async () => '2.98.0',
    gitCheck: async () => {
      checks.push([w.clock.t, w.sessions.length]);
      if (checks.length === 1) await fetchFailed();
    },
  });
  let looks = 0;
  await w.run(undefined, { once: false, stopWatching: () => ++looks >= 25, tools: deps });
  assert.deepEqual(checks.map(([, sessions]) => sessions), [0, 0], 'twice, both before any session');
  const [first, second] = checks;
  assert.ok(first && second && second[0] - first[0] >= 30 * 60_000, 'at least 30 minutes apart');
  assert.equal(w.fake.prs[0]?.state, 'MERGED');
});

test('FR 0045 R1.4: an open FR: no session and no command of it while the check has not passed', async (t) => {
  const { w, sudo } = await autonomousWorld(t);
  let version = '2.56.1';
  let failing = false;
  const deps = {
    tools: tools({
      gitVersion: async () => version,
      gitCheck: async () => {
        if (failing) await fetchFailed();
      },
    }),
  };
  w.script = () => {
    throw new Error('the disk is full');
  };
  await assert.rejects(w.run(undefined, deps), /the disk is full/);
  assert.notEqual(readFrState(w.r, '0001')?.status, 'complete', 'the FR is open');
  w.script = (s) => defaultScript(w, s);
  version = '2.98.0';
  failing = true;
  const commands = () => sudo.calls().filter((c) => c.command === '/bin/sh' && (c.args[1] ?? '').startsWith('exec 2>&1')).length;
  const before = [w.sessions.length, commands()];
  let looks = 0;
  await w.run(undefined, { ...deps, once: false, stopWatching: () => ++looks >= 3 });
  assert.deepEqual([w.sessions.length, commands()], before, 'nothing of the FR started');
  // It goes on once the check passes.
  failing = false;
  w.clock.t += 31 * 60_000;
  await w.run(undefined, deps);
  assert.ok(w.sessions.length > (before[0] ?? 0));
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
});

test('FR 0045 R1.5: a git that does not answer for its version has failed, without a fetch', async (t) => {
  const { w } = await autonomousWorld(t);
  let fetches = 0;
  const r = await w.run(undefined, {
    tools: tools({
      gitVersion: async () => undefined,
      gitCheck: async () => {
        fetches += 1;
      },
    }),
  });
  assert.equal(r.end, 'refused');
  assert.equal(fetches, 0);
  assert.deepEqual(w.sessions, []);
  assert.match(toolsTold(w)[0]?.line ?? '', /git --version does not answer/);
});

test('FR 0045 R1.6: the check is the run\'s own fetch of origin: the core\'s git, the app\'s token, 120 seconds', async () => {
  const { runner, calls } = fakeRunner(async (call) => result(call.args[0] === '--version' ? 'git version 2.98.0\n' : ''));
  const git = new Git('git', { PATH: '/bin' }, runner);
  git.useToken(async () => 'ghs_app');
  const ctx = testCtx();
  Object.assign(ctx, { git });
  const deps = defaultDeps(ctx, { main: '/core' } as Repo, [], async () => {
    throw new Error('not asked');
  });
  assert.equal(await deps.tools?.gitVersion(), '2.98.0');
  assert.equal(calls.at(-1)?.options.cwd, '/core');
  await deps.tools?.gitCheck();
  const fetch = calls.at(-1);
  assert.deepEqual(fetch?.args, ['fetch', '--quiet', '--prune', '--no-tags', 'origin']);
  assert.equal(fetch?.options.cwd, '/core');
  assert.equal(fetch?.options.env?.['GH_TOKEN'], 'ghs_app');
  assert.equal(fetch?.options.timeoutMs, 120_000);
});

test('FR 0045 R1.7: an attended run makes no check of git and sends no tools notice', async (t) => {
  const w = await makeWorld(t);
  let asked = 0;
  const r = await w.run(undefined, {
    tools: tools({
      gitVersion: async () => {
        asked += 1;
        return undefined;
      },
      gitCheck: async () => {
        asked += 1;
      },
    }),
  });
  assert.equal(r.end, 'idle');
  assert.equal(asked, 0);
  assert.equal(toolsTold(w).length, 0);
});

test('FR 0045 R1: a git that changes while the run watches is checked before the look\'s own fetch, the pin and the report', async (t) => {
  const { w } = await autonomousWorld(t);
  const origin = originCalls(w);
  let version = '2.56.1';
  let calls = -1;
  let reports = 0;
  let asked = -1;
  let looks = 0;
  await w.run(undefined, {
    once: false,
    stopWatching: () => {
      if (++looks === 1) {
        version = '2.98.0';
        calls = origin.length;
        asked = reports;
      }
      return looks >= 4;
    },
    tools: tools({
      report: () => {
        reports += 1;
        return undefined;
      },
      gitVersion: async () => version,
      gitCheck: async () => {
        if (version === '2.98.0') await fetchFailed();
      },
    }),
  });
  assert.ok(calls > 0);
  assert.equal(origin.length, calls, 'no call to origin after the check failed');
  assert.equal(reports, asked, 'the night\'s report is not looked at');
  assert.equal(toolsTold(w).length, 1);
});

test('FR 0045 R2.1: a check that fails twice is said once, with git, the version and the reason', async (t) => {
  const { w } = await autonomousWorld(t);
  let checks = 0;
  let looks = 0;
  await w.run(undefined, {
    once: false,
    stopWatching: () => ++looks >= 20,
    tools: tools({
      gitVersion: async () => '2.98.0',
      gitCheck: async () => {
        checks += 1;
        await fetchFailed();
      },
    }),
  });
  assert.equal(checks, 2);
  const told = toolsTold(w);
  assert.equal(told.length, 1);
  assert.equal(told[0]?.line, "git 2.98.0 failed egon's check for a new git, so no FR continues: git fetch origin failed: fatal: unable to access");
  assert.equal(told[0]?.next, "egon checks again every 30 minutes; egon host do doctor tries the same fetch as the project's core user");
  assert.deepEqual(told[0]?.tools, { updated: [], failed: [], check: { tool: 'git', version: '2.98.0' } });
});

test('FR 0045 R2.1: a git that does not answer now and then does not say the same failed version again', async (t) => {
  const { w } = await autonomousWorld(t);
  const versions = ['2.98.0', undefined, '2.98.0'];
  for (const version of versions) {
    await w.run(undefined, { tools: tools({ gitVersion: async () => version, gitCheck: fetchFailed }) });
    w.clock.t += 31 * 60_000;
  }
  assert.deepEqual(toolsTold(w).map((n) => n.tools?.check?.version), ['2.98.0', 'unknown']);
});

test('FR 0045 R2: a git that stops answering again, after the version that passed was back, is said again', async (t) => {
  const { w } = await autonomousWorld(t);
  const ends: string[] = [];
  // No time passes: the second silence is a check of its own, not the line of the first.
  for (const version of ['2.98.0', undefined, '2.98.0', undefined]) {
    ends.push((await w.run(undefined, { tools: tools({ gitVersion: async () => version }) })).end);
  }
  assert.deepEqual(ends, ['idle', 'refused', 'idle', 'refused']);
  assert.deepEqual(toolsTold(w).map((n) => n.tools?.check?.version), ['unknown', 'unknown']);
});

test('FR 0045 R2: a version that fails again after the one that passed was back stays said', async (t) => {
  const { w } = await autonomousWorld(t);
  for (const version of ['2.56.1', '2.98.0', '2.56.1', '2.98.0']) {
    await w.run(undefined, { tools: tools({ gitVersion: async () => version, gitCheck: version === '2.98.0' ? fetchFailed : async () => undefined }) });
    w.clock.t += 31 * 60_000;
  }
  assert.deepEqual(toolsTold(w).map((n) => n.tools?.check?.version), ['2.98.0']);
});

test('FR 0045 R2: for a fetch ended at its time limit the reason says so with the seconds, beside what git said', async (t) => {
  const { w } = await autonomousWorld(t);
  const { runner } = fakeRunner(async () => ({ ...result('', 0, 'remote: Enumerating objects\n'), code: null, signal: 'SIGTERM' as const, timedOut: true }));
  const cut = { ...w.ctx, git: new Git('git', { PATH: '/bin' }, runner) };
  await w.run(undefined, { tools: tools({ gitVersion: async () => '2.98.0', gitCheck: () => fetchOrigin(cut, w.r) }) });
  const line = toolsTold(w)[0]?.line ?? '';
  assert.match(line, /120 seconds/);
  assert.match(line, /remote: Enumerating objects/);
  assert.ok(!line.includes('\n'), 'one line');
});

test('FR 0045 R2.3: a pass sends no notice; a line of the output names git and the version', async (t) => {
  const { w } = await autonomousWorld(t);
  await w.run(undefined, { tools: tools({ gitVersion: async () => '2.98.0' }) });
  assert.equal(toolsTold(w).length, 0);
  assert.ok(w.ctx.captured.stdout.includes("git 2.98.0 passed egon's check for a new git"));
});

test('FR 0045 R1: a check a signal cut off is no result', async (t) => {
  const { w } = await autonomousWorld(t);
  t.after(() => stopStarting(undefined));
  await assert.rejects(
    w.run(undefined, {
      tools: tools({
        gitCheck: async () => {
          stopStarting('SIGTERM');
          await fetchFailed();
        },
      }),
    }),
    Stopping,
  );
  assert.equal(toolsTold(w).length, 0);
});
