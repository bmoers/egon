// The core's checks on real worktrees: verify, scope, agent configuration, exec, weakening.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentConfigBaseline } from '../core/checks/agent-config.ts';
import { verifyFr } from '../core/checks/verify.ts';
import { main } from '../core/cli.ts';
import { EXIT } from '../core/errors.ts';
import { execProfileCommand } from '../core/exec.ts';
import { readFrState } from '../core/state.ts';
import { testCtx } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { DONE_PATH, FR_PATH, makeFrWorktree } from './helpers/fr-worktree.ts';

test('verify: tests first, then code, in scope, verify green → verified and recorded', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  w.write({ 'src/a.test.ts': 'expect(a).toBe(1)\n' });
  const tests = await w.commit('test: add tests for a');
  w.write({ 'src/a.ts': 'export const a = 1;\n' });
  const code = await w.commit('feat: add a');

  const r = await verifyFr(w.ctx, await w.open());
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.agentConfig, []);
  assert.equal(r.sha, code);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.testsCommit, tests);
  assert.equal(state?.verified?.sha, code);
  assert.equal(state?.commands.at(-1)?.name, 'verify');
  assert.equal(state?.commands.at(-1)?.exitCode, 0);
  assert.ok(existsSync(state?.commands.at(-1)?.log ?? ''));
});

test('verify: every finding at once, for one fix round', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  w.write({ 'src/b.ts': 'x\n', 'lib/outside.ts': 'y\n' });
  await w.commit('feat: code before tests [skip ci]');
  const r = await verifyFr(w.ctx, await w.open());
  const text = r.findings.map((f) => `[${f.source}] ${f.message}`).join('\n');
  assert.match(text, /\[commits\] .*CI skip marker/);
  assert.match(text, /\[commits\] .*first commit must hold the tests/);
  assert.match(text, /\[scope\] lib\/outside\.ts: outside touches/);
  assert.match(text, /\[verify\] verify failed \(exit code 1\)/);
  assert.equal(readFrState(w.r, '0001')?.verified, undefined);
});

test('verify: an uncommitted change skips the verify command and is a finding', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  w.write({ 'src/a.test.ts': 'x\n' });
  await w.commit('test: add tests');
  w.write({ 'src/a.ts': 'not committed\n' });
  const r = await verifyFr(w.ctx, await w.open());
  assert.deepEqual(r.findings.map((f) => f.source), ['clean']);
  assert.equal(r.exec, undefined);
});

test('verify: an empty verify command is a finding, never a pass', async (t) => {
  const w = await makeFrWorktree(t, { state: true, profile: profileText('') });
  w.write({ 'src/a.test.ts': 'x\n' });
  await w.commit('test: add tests');
  const r = await verifyFr(w.ctx, await w.open());
  assert.match(r.findings[0]?.message ?? '', /commands\.verify is empty/);
});

test('verify: the FR move with appended notes is in scope; a changed FR text is not', async (t) => {
  const w = await makeFrWorktree(t, { state: true, profile: profileText('commands:\n  verify: "true"') });
  w.write({ 'src/a.test.ts': 'x\n' });
  await w.commit('test: add tests');
  const original = readFileSync(join(w.worktree, FR_PATH));
  rmSync(join(w.worktree, FR_PATH));
  w.write({ [DONE_PATH]: `${original.toString()}\n## Implementation notes\n\nmetrics: {}\n` });
  await w.commit('docs: finalize FR 0001');
  assert.deepEqual((await verifyFr(w.ctx, await w.open())).findings, []);

  w.write({ [DONE_PATH]: original.toString().replace('Do the thing.', 'Do less.') });
  await w.commit('docs: weaken the FR');
  const r = await verifyFr(w.ctx, await w.open());
  assert.match(r.findings[0]?.message ?? '', /FR text differs from ready\//);
});

test('agent configuration: tracked changes always; untracked ones against the baseline after setup', async (t) => {
  const w = await makeFrWorktree(t, { profile: profileText('commands:\n  verify: "true"') });
  // What `setup` brought, e.g. a package that ships its own AGENTS.md.
  w.write({ 'node_modules/pkg/AGENTS.md': 'from the package\n' });
  writeFileSync(join(w.worktree, '.gitignore'), 'node_modules/\n');
  const baseline = await agentConfigBaseline(w.ctx, w.worktree);
  assert.deepEqual(Object.keys(baseline), ['node_modules/pkg/AGENTS.md']);
  const t2 = await makeFrWorktreeState(w, baseline);

  w.write({ 'src/a.test.ts': 'x\n' });
  await w.commit('test: add tests');
  assert.deepEqual((await verifyFr(w.ctx, await t2())).agentConfig, []);

  w.write({ 'packages/x/claude.md': 'untracked, new\n', 'node_modules/pkg/AGENTS.md': 'changed\n' });
  const untracked = (await verifyFr(w.ctx, await t2())).agentConfig;
  assert.deepEqual(untracked, [
    'node_modules/pkg/AGENTS.md (untracked, changed)',
    'packages/x/claude.md (untracked, added)',
  ]);

  rmSync(join(w.worktree, 'packages'), { recursive: true });
  w.write({ 'node_modules/pkg/AGENTS.md': 'from the package\n', '.claude/settings.json': '{}\n' });
  await w.commit('chore: sneak in settings');
  assert.deepEqual((await verifyFr(w.ctx, await t2())).agentConfig, ['.claude/settings.json (tracked, A)']);
});

/** Writes run state with a given baseline for an existing FR worktree. */
async function makeFrWorktreeState(
  w: Awaited<ReturnType<typeof makeFrWorktree>>,
  baseline: Record<string, string>,
): Promise<() => ReturnType<typeof w.open>> {
  const { initialFrState, saveProfileSnapshot, writeFrState } = await import('../core/state.ts');
  saveProfileSnapshot(w.r, '0001', Buffer.from(profileText('commands:\n  verify: "true"')));
  writeFrState(
    w.r,
    initialFrState({
      id: '0001',
      base: 'main',
      baseSha: await w.repo.git.out(['rev-parse', 'origin/main'], { cwd: w.repo.work }),
      worktree: w.worktree,
      startedAt: '2026-12-01T09:00:00.000Z',
      agentConfigBaseline: baseline,
    }),
  );
  return () => w.open();
}

test('exec from a session: profile command, FR environment, no way to GitHub or a cloud', async (t) => {
  const w = await makeFrWorktree(t, {
    state: true,
    profile: profileText(
      'env_pass: [NODE_OPTIONS]\ncommands:\n  verify: echo "fr=$EGON_FR wt=$EGON_WORKTREE token=${GH_TOKEN:-none} agent=${SSH_AUTH_SOCK:-none} kube=$KUBECONFIG gh=$GH_CONFIG_DIR node=$NODE_OPTIONS other=${FOO:-none} author=$GIT_AUTHOR_NAME"; echo err >&2',
    ),
  });
  const { ctx, work } = await w.session({ GH_TOKEN: 'secret', SSH_AUTH_SOCK: '/tmp/agent', KUBECONFIG: '/k', NODE_OPTIONS: '--x', FOO: 'bar' });
  assert.equal(await main(['exec', 'verify'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /fr=0001 wt=\S+\/\.egon\/work\/0001 token=none agent=none kube=\/dev\/null gh=\S+\/\.egon\/work\/0001\/\.git\/egon\/isolated\/gh node=--x other=none author=Test Owner/);
  assert.match(out, /^err$/m);
  assert.match(out, /verify: passed \(exit code 0\)/);
  // The session only reads the core's run state: its log lies in its clone, no record in the state.
  assert.match(out, new RegExp(`log: ${work.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.git/egon/logs/verify-`));
  assert.deepEqual(readFrState(w.r, '0001')?.commands, []);
});

test('exec refuses outside a session\'s clone and for commands the core runs itself', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const outside = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['exec', 'verify'], outside), EXIT.usage);
  assert.match(outside.captured.stderr.join(''), /not inside the clone of an FR/);
  // The core's own worktree is not where a session works.
  const core = testCtx({ cwd: w.worktree, env: w.repo.env });
  assert.equal(await main(['exec', 'verify'], core), EXIT.usage);
  const { ctx: inside } = await w.session();
  assert.equal(await main(['exec', 'post_merge'], inside), EXIT.usage);
  assert.equal(await main(['exec', 'rm -rf /'], inside), EXIT.usage);
});

test('exec: a failing command exits 1; a time limit ends it and exits 3', async (t) => {
  const w = await makeFrWorktree(t, { state: true, profile: profileText('commands:\n  verify: exit 4\n  setup: sleep 30') });
  const { ctx } = await w.session();
  assert.equal(await main(['exec', 'verify'], ctx), EXIT.refused);
  assert.match(ctx.captured.stdout.join('\n'), /verify: FAILED \(exit code 4\)/);

  const frc = await w.open();
  const quick = { ...frc, profile: { ...frc.profile, limits: { ...frc.profile.limits, commandMinutes: 0.005 } } };
  const r = await execProfileCommand(w.ctx, quick, 'setup');
  assert.equal(r.timedOut, true);
  assert.equal(r.ok, false);
});

test('weakening: what changed in the tests commit, and pattern hits', async (t) => {
  const w = await makeFrWorktree(t, {
    state: true,
    profile: profileText('weakening_patterns: [biome-ignore, "@ts-expect-error"]'),
  });
  w.write({ 'src/a.test.ts': 'test(a)\nexpect(a).toBe(1)\n' });
  await w.commit('test: add tests');
  w.write({ 'src/a.test.ts': 'test(a)\nexpect(a).toBeTruthy()\n', 'src/a.ts': '// @ts-expect-error\nexport const a = 1;\n' });
  await w.commit('feat: add a');
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['weakening', '0001'], ctx), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /-expect\(a\)\.toBe\(1\)/);
  assert.match(out, /src\/a\.ts:1: \[@ts-expect-error\] \/\/ @ts-expect-error/);
});

test('scope and verify from the command line; verify refuses inside a session', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  w.write({ 'src/a.test.ts': 'x\n', 'other/x.ts': 'y\n' });
  await w.commit('test: add tests');
  const ctx = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['scope', '0001'], ctx), EXIT.refused);
  assert.match(ctx.captured.stdout.join('\n'), /other\/x\.ts: outside touches/);
  const session = testCtx({ cwd: w.worktree, env: { ...w.repo.env, EGON_SESSION: 'build' } });
  assert.equal(await main(['verify', '0001'], session), EXIT.refused);
  assert.match(session.captured.stderr.join(''), /refused inside a session/);
});

test('scope inside a session looks at its clone, commits the core has not taken yet included', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const { ctx, work } = await w.session();
  writeFileSync(join(work, 'elsewhere.ts'), 'y\n');
  await w.repo.git.out(['add', '-A'], { cwd: work });
  await w.repo.git.out(['commit', '--quiet', '-m', 'feat: elsewhere'], { cwd: work });
  assert.equal(await main(['scope', '0001'], ctx), EXIT.refused);
  assert.match(ctx.captured.stdout.join('\n'), /^elsewhere\.ts: outside touches/m);
  // The core's own worktree does not have it yet.
  const core = testCtx({ cwd: w.repo.work, env: w.repo.env });
  assert.equal(await main(['scope', '0001'], core), EXIT.ok);
});

test('validate inside a session leaves origin/<base> of the clone as the core has it, whatever the core checked out', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const { ctx, work } = await w.session();
  const before = await w.repo.git.out(['rev-parse', 'origin/main'], { cwd: work });
  // The person's checkout on a branch of its own, ahead of origin/main.
  await w.repo.git.out(['checkout', '--quiet', '-b', 'mine'], { cwd: w.repo.work });
  w.repo.write({ 'mine.txt': 'x\n' });
  await w.repo.commit('docs: mine');
  assert.equal(await main(['validate'], ctx), EXIT.ok, ctx.captured.stderr.join('\n'));
  assert.equal(await w.repo.git.out(['rev-parse', 'origin/main'], { cwd: work }), before);
  assert.equal((await w.repo.git.run(['rev-parse', '--verify', '--quiet', 'origin/mine'], { cwd: work })).code, 1, 'nothing fetched from the core');
});
