// Autonomous operation (ADR-010 §2.4, §2.5): one FR from start to merge with the agent as a user
// of its own, through a stand-in for sudo (helpers/sudo.ts). Every session, profile command and
// git call in a clone runs as the agent, with its HOME, in its clones; whatever it started ends
// after each; the core's own worktree and run state stay the core's.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setHalt } from '../core/runstate.ts';
import { readFrState } from '../core/state.ts';
import { makeWorld } from './helpers/run-world.ts';
import { fakeSudo } from './helpers/sudo.ts';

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
async function autonomousWorld(t: TestContext) {
  const w = await makeWorld(t, { at: 'host/o-r/repo' });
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
  assert.deepEqual(r, { end: 'updated', message: 'egon follows the pin: installed v0.1.10 (it ran v0.1.5)' });
  assert.deepEqual(installed, ['main'], 'the pin of the base, once');
  const notice = w.channel.notices.at(-1);
  assert.deepEqual([notice?.event, notice?.release, notice?.next], ['updated', 'v0.1.10', 'the daemon starts again with it within a few minutes']);
  assert.equal(readFrState(w.r, '0001'), undefined, 'no FR started on the old code');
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
  const failed = w.channel.notices.filter((n) => n.event === 'failed');
  assert.equal(failed.length, 1, 'said once while it waits');
  assert.equal(failed[0]?.line, 'the pin asks for egon v0.1.10, and installing it failed: claude plugin update egon@egon --scope project failed (exit 1): network');
  assert.equal(failed[0]?.next, 'egon host do update tries it by hand; egon host do status shows the run');
  assert.deepEqual(w.sessions, []);
});

test('autonomous: the pinned release installed already, yet the old one runs: said once as a fault, never an update every few minutes', async (t) => {
  const { w } = await autonomousWorld(t);
  await w.pushToBase({ '.claude/settings.json': pinTo('v0.1.10') }, 'chore: pin egon v0.1.10');
  let looks = 0;
  const r = await w.run(undefined, { installedRelease: '0.1.5', once: false, installPinned: async () => [], stopWatching: () => ++looks >= 3 });
  assert.equal(r.end, 'refused');
  assert.equal(w.channel.notices.filter((n) => n.event === 'updated').length, 0);
  const failed = w.channel.notices.filter((n) => n.event === 'failed');
  assert.equal(failed.length, 1);
  assert.equal(failed[0]?.line, 'the pin asks for egon v0.1.10, and installing it failed: it is installed already, but this run is still egon v0.1.5');
});
