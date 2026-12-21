// Who runs sessions and profile commands (ADR-010 §2.1, §2.5): the core's own user when
// attended, the project's agent user through sudo when autonomous, and nothing through sudo
// inside a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentEnv, agentExecGap, agentFileNames, agentOf, asAgent, keptBy, emptyAgentFolder, hostLayout, hostProject, prepareAgent, removeAgentFolder, sweep, type Agent } from '../core/agent.ts';
import { Failure, UsageError } from '../core/errors.ts';
import { parseLocal } from '../core/local.ts';
import { locateRepo } from '../core/repo.ts';
import type { RunOptions } from '../core/wrap/proc.ts';
import { tempDir, testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';
import { fakeSudo } from './helpers/sudo.ts';

const AUTONOMOUS = parseLocal('---\noperation: autonomous\n---\n');

test('the host layout and the project of a repository: <root>/<project>/repo, lower case, at most 20 characters', (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, 'o-r', 'repo'), { recursive: true });
  assert.equal(hostProject(join(root, 'o-r', 'repo'), root), 'o-r');
  for (const path of [join(root, 'o-r'), join(root, 'o-r', 'repo', 'x'), join(root, 'O-R', 'repo'), join(root, 'a'.repeat(21), 'repo'), '/elsewhere/o-r/repo']) {
    assert.equal(hostProject(path, root), undefined, path);
  }
  const host = hostLayout('/var/egon', 'o-r');
  assert.deepEqual(
    [host.repo, host.work, host.secrets, host.agentHome, host.coreUser, host.agentUser],
    ['/var/egon/o-r/repo', '/var/egon/o-r/work', '/var/egon/o-r/secrets', '/var/egon/o-r/home/agent', '_egon_o-r', '_egon_o-r_agent'],
  );
  assert.throws(() => hostLayout('/var/egon', '../x'), Failure);
});

test('attended: the core\'s own user, clones in .egon/work, nothing through sudo', async (t) => {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  const agent = agentOf(ctx, r);
  assert.equal(agent.user, undefined);
  assert.equal(agent.workDir, join(r.main, '.egon', 'work'));
  assert.equal(agent.claudeConfigDir, join(r.main, '.egon', 'claude'));
  assert.deepEqual(agentEnv(agent, { HOME: '/Users/p', USER: 'p' }), { HOME: '/Users/p', USER: 'p' });
  // Autonomous wants the repository where egon host install puts it.
  assert.throws(() => agentOf(ctx, r, AUTONOMOUS), (e: unknown) => e instanceof UsageError && /needs the repository at \/var\/egon\/<project>\/repo/.test(e.message));
});

test('autonomous: the agent user of the project, its home for HOME and TMPDIR; sudo sets USER', async (t) => {
  const repo = await makeRepo(t, { at: 'host/o-r/repo' });
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  Object.assign(ctx.config, { hostRoot: join(repo.root, 'host') });
  const agent = agentOf(ctx, await locateRepo(ctx), AUTONOMOUS);
  assert.equal(agent.user, '_egon_o-r_agent');
  assert.equal(agent.workDir, join(repo.root, 'host', 'o-r', 'work'));
  assert.equal(agent.claudeConfigDir, join(repo.root, 'host', 'o-r', 'home', 'agent', 'claude'));
  assert.deepEqual(agentEnv(agent, { PATH: '/usr/bin', HOME: '/var/egon/o-r/home/core', USER: '_egon_o-r', LOGNAME: '_egon_o-r', SHELL: '/bin/zsh', TMPDIR: '/tmp/x' }), {
    PATH: '/usr/bin',
    HOME: join(repo.root, 'host', 'o-r', 'home', 'agent'),
    TMPDIR: join(repo.root, 'host', 'o-r', 'home', 'agent', 'tmp'),
    // buildx's state: never the core's DOCKER_CONFIG, which the agent only reads (Mac mini, 2026-12-12).
    BUILDX_CONFIG: join(repo.root, 'host', 'o-r', 'home', 'agent', 'buildx'),
  });
});

// ADR-010 §2.13
test('autonomous: the agent\'s commands go through its wrapper where install made it, else through sudo -u as before', async (t) => {
  const repo = await makeRepo(t, { at: 'host/o-r/repo' });
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  Object.assign(ctx.config, { hostRoot: join(repo.root, 'host') });
  const before = agentOf(ctx, await locateRepo(ctx), AUTONOMOUS);
  assert.equal(before.exec, undefined, 'a Mac below level 8: the old way, no browser');
  assert.deepEqual(asAgent(before), { asUser: { user: '_egon_o-r_agent', sudo: ctx.config.bins.sudo } });
  const exec = join(repo.root, 'host', 'o-r', 'bin', 'agent-exec');
  mkdirSync(join(exec, '..'), { recursive: true });
  writeFileSync(exec, '#!/bin/bash -p\n');
  const agent = agentOf(ctx, await locateRepo(ctx), AUTONOMOUS);
  assert.equal(agent.exec, exec);
  assert.deepEqual(asAgent(agent), { asUser: { user: '_egon_o-r_agent', sudo: ctx.config.bins.sudo, exec } });
});

test('inside a session: the process is the agent already, in the clone EGON_WORK names', async (t) => {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, EGON_WORK: '/w/work/0001' } });
  const agent = agentOf(ctx, await locateRepo(ctx), AUTONOMOUS);
  assert.equal(agent.user, undefined);
  assert.equal(agent.workDir, '/w/work');
});

test('the sweep never runs without a user of its own; with one, kill -KILL -1 as the agent', async (t) => {
  const calls: RunOptions[] = [];
  const ctx = testCtx();
  Object.assign(ctx, { runShell: async (_script: string, options: RunOptions) => (calls.push(options), { code: 137, signal: null, timedOut: false, stdout: '', stderr: '', stdoutBytes: Buffer.alloc(0) }) });
  await sweep(ctx, { workDir: '/w', claudeConfigDir: '/c', sudo: '/usr/bin/sudo' });
  assert.equal(calls.length, 0, 'kill -1 as the core\'s own user would end the person\'s processes');
  // sudo may end by the signal that ended its command, instead of exit 137.
  Object.assign(ctx, { runShell: async () => ({ code: null, signal: 'SIGKILL', timedOut: false, stdout: '', stderr: '', stdoutBytes: Buffer.alloc(0) }) });
  await sweep(ctx, { user: 'a', workDir: '/w', claudeConfigDir: '/c', sudo: '/usr/bin/sudo' });
  Object.assign(ctx, { runShell: async () => ({ code: 1, signal: null, timedOut: false, stdout: '', stderr: 'sudo: a password is required', stdoutBytes: Buffer.alloc(0) }) });
  await assert.rejects(sweep(ctx, { user: 'a', workDir: '/w', claudeConfigDir: '/c', sudo: '/usr/bin/sudo' }), /a password is required/);

  const sudo = fakeSudo(t);
  const real = testCtx();
  await sweep(real, { user: '_egon_o-r_agent', workDir: '/w', claudeConfigDir: '/c', sudo: sudo.path });
  assert.deepEqual(sudo.sweeps().map((c) => c.user), ['_egon_o-r_agent']);
});

test('prepareAgent: the agent writes its work folder and makes its Claude configuration and TMPDIR; refused without them', async (t) => {
  const root = tempDir(t);
  const sudo = fakeSudo(t);
  const ctx = testCtx();
  const agent = { user: '_egon_o-r_agent', workDir: join(root, 'work'), home: join(root, 'home'), claudeConfigDir: join(root, 'home', 'claude'), sudo: sudo.path };
  await assert.rejects(prepareAgent(ctx, agent), /cannot write .*work/);
  mkdirSync(agent.workDir);
  await prepareAgent(ctx, agent);
  assert.equal(sudo.sweeps().length, 2, 'what an earlier run left ends first');
  assert.equal(statSync(agent.claudeConfigDir).mode & 0o777, 0o700);
  assert.equal(statSync(join(agent.home, 'tmp')).mode & 0o777, 0o700);
});

test('removeAgentFolder: only a folder right below the work folder', async (t) => {
  const root = tempDir(t);
  const ctx = testCtx();
  const agent = { workDir: join(root, 'work'), claudeConfigDir: '', sudo: '' };
  for (const path of [root, join(root, 'work'), join(root, 'work', 'a', 'b'), join(root, 'elsewhere')]) {
    await assert.rejects(removeAgentFolder(ctx, agent, path), /is not a folder of the agent's/, path);
  }
  mkdirSync(join(root, 'work', '0001'), { recursive: true });
  await removeAgentFolder(ctx, agent, join(root, 'work', '0001'));
});

// FR 0018 R3.2: EGON_SHOTS, made empty and listed as the agent, attended and through sudo
test('emptyAgentFolder and agentFileNames: below the work folder only, names of plain files, no link followed', async (t) => {
  const root = tempDir(t);
  const sudo = fakeSudo(t);
  const ctx = testCtx();
  const secret = join(root, 'secret');
  writeFileSync(secret, 's3cret');
  const workDir = join(root, 'work');
  for (const agent of [{ workDir, claudeConfigDir: '', sudo: '' }, { user: '_egon_o-r_agent', workDir, claudeConfigDir: '', sudo: sudo.path }]) {
    rmSync(workDir, { recursive: true, force: true });
    const folder = join(workDir, '0001', '.git', 'egon', 'shots', '0');
    for (const path of [workDir, root, join(root, 'elsewhere', 'x'), join(workDir, '..', 'secret')]) {
      await assert.rejects(emptyAgentFolder(ctx, agent, path), /is not a folder of the agent's below/, path);
      await assert.rejects(agentFileNames(ctx, agent, path), /is not a folder of the agent's below/, path);
    }
    // What a round before left goes; a folder that is not there yet is made.
    mkdirSync(join(folder, '0001'), { recursive: true });
    writeFileSync(join(folder, '0001', 'old.png'), 'old');
    await emptyAgentFolder(ctx, agent, folder);
    assert.deepEqual(readdirSync(folder), []);
    assert.deepEqual([...(await agentFileNames(ctx, agent, join(folder, '0001')))], [], 'no folder: no names');

    mkdirSync(join(folder, '0001'));
    writeFileSync(join(folder, '0001', 'a.png'), 'png');
    symlinkSync(secret, join(folder, '0001', 'b.png'));
    mkdirSync(join(folder, '0001', 'c.png'));
    assert.deepEqual([...(await agentFileNames(ctx, agent, join(folder, '0001')))], ['a.png'], 'a link or a folder is no image');
    symlinkSync(join(folder, '0001'), join(folder, 'link'));
    assert.deepEqual([...(await agentFileNames(ctx, agent, join(folder, 'link')))], [], 'the folder itself a link: nothing');

    // A link in place of the folder goes, and its target stays as it was.
    rmSync(folder, { recursive: true });
    symlinkSync(root, folder);
    await emptyAgentFolder(ctx, agent, folder);
    assert.ok(lstatSync(folder).isDirectory() && !lstatSync(folder).isSymbolicLink());
    assert.equal(readFileSync(secret, 'utf8'), 's3cret');
    assert.ok(existsSync(join(root, 'work')));
  }
  assert.ok(sudo.calls().some((c) => c.user === '_egon_o-r_agent' && /find/.test(c.args.join(' '))), 'listed as the agent');
});

// Code review, 2026-12-12: attended, the core is the person's user, and a session may lay a link
// in its clone above the folder; a file where a folder should be is no image either.
test('emptyAgentFolder and agentFileNames: a link above the folder is refused or lists nothing; a file on the way lists nothing', async (t) => {
  const root = tempDir(t);
  const ctx = testCtx();
  const sudo = fakeSudo(t);
  const outside = join(root, 'outside');
  mkdirSync(join(outside, '0', '0001'), { recursive: true });
  writeFileSync(join(outside, '0', '0001', 'a.png'), 'keep');
  const workDir = join(root, 'work');
  const shots = join(workDir, '0001', '.git', 'egon', 'shots');
  mkdirSync(join(workDir, '0001', '.git', 'egon'), { recursive: true });
  symlinkSync(outside, shots);
  const attended: Agent = { workDir, claudeConfigDir: '', sudo: '' };
  await assert.rejects(emptyAgentFolder(ctx, attended, join(shots, '0')), /shots is a link: .* is in the clone's own folders or nowhere/);
  assert.equal(readFileSync(join(outside, '0', '0001', 'a.png'), 'utf8'), 'keep', 'the target stays');
  assert.deepEqual([...(await agentFileNames(ctx, attended, join(shots, '0', '0001')))], []);

  rmSync(shots);
  writeFileSync(shots, 'a file');
  const agents: Agent[] = [attended, { user: '_egon_o-r_agent', workDir, claudeConfigDir: '', sudo: sudo.path }];
  for (const agent of agents) {
    assert.deepEqual([...(await agentFileNames(ctx, agent, join(shots, '0', '0001')))], [], agent.user ?? 'attended');
  }
});

// ADR-010 §2.13, review of the fixes
test('the wrapper\'s list keeps a name itself or by a wildcard before it, as its case does; a gap says whether install or the profile is the fix', (t) => {
  const keep = ['EGON_*', 'LC_*', 'PATH'];
  assert.ok(keptBy(keep, 'PATH') && keptBy(keep, 'LC_PAPER') && keptBy(keep, 'EGON_FR') && keptBy(keep, 'EGON_*'));
  assert.ok(!keptBy(keep, 'HOME') && !keptBy(['PATH'], 'EGON_*') && !keptBy(['LC_*'], 'LC'));
  const dir = tempDir(t);
  const exec = join(dir, 'agent-exec');
  writeFileSync(exec, "keep='EGON_* LC_* PATH'\n");
  const agent: Agent = { user: 'a', workDir: dir, claudeConfigDir: '', sudo: 's', exec };
  assert.equal(agentExecGap({ ...agent, exec: undefined }, ['TZ'], []), undefined, 'no wrapper, nothing to compare');
  assert.equal(agentExecGap(agent, ['TZ'], [])?.kind, 'name');
  const gap = agentExecGap(agent, [], []);
  assert.equal(gap?.kind, 'keep');
  assert.match(gap?.line ?? '', /keeps no .*HOME/);
  assert.doesNotMatch(gap?.line ?? '', /EGON_\*|LC_\*/, 'a wildcard the list has is no gap');
});
