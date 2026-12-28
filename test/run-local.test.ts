// The stage local in a run (FR 0014 R3, R4): the cycle after verify, a red cycle as a fix
// round, and `down` wherever an instance may be left. Real processes and HTTP on 127.0.0.1.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { frStateDir, readFrState, updateFrState } from '../core/state.ts';
import { Http } from '../core/wrap/http.ts';
import { tempDir } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeWorld, REVIEW_CLEAN } from './helpers/run-world.ts';

const SERVER = `node -e 'require("http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.EGON_PORT),"127.0.0.1")'`;

/** A world with the stage local whose commands log what they do, in order, to one file. */
async function localWorld(t: TestContext, options: { uat?: string; merge?: string } = {}) {
  const log = join(tempDir(t), 'stage.log');
  writeFileSync(log, '');
  const q = JSON.stringify;
  const profile = profileText(
    [
      'test_env: [local]',
      'commands:',
      '  verify: "test ! -e src/a.test.ts || test -f src/a.ts"',
      `  up: ${q(`echo up >> ${log}; exec ${SERVER}`)}`,
      `  uat: ${q(`echo uat >> ${log}; ${options.uat ?? 'true'}`)}`,
      `  down: ${q(`echo "down $EGON_INSTANCE" >> ${log}`)}`,
      ...(options.merge ? [`merge: ${options.merge}`] : []),
    ].join('\n'),
  );
  const w = await makeWorld(t, { profile });
  // The probe needs real HTTP; the world's ctx refuses every call by default.
  Object.assign(w.ctx, { http: new Http((url, init) => fetch(url, init)) });
  const lines = () => readFileSync(log, 'utf8').trim().split('\n').filter((l) => l !== '');
  const clear = () => writeFileSync(log, '');
  return { w, lines, clear };
}

// FR 0014 R4.2, R3.2, and down before finish
test('run with the stage local: the cycle after verify, down after each session and before finish', async (t) => {
  const { w, lines } = await localWorld(t);
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'review']);
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  const instance = `down egon-work-0001`;
  assert.deepEqual(lines(), [
    instance, // the FR's first step in this run (R3.1)
    instance, // after the build session (R3.2)
    'up',
    'uat',
    instance, // the end of the cycle
    instance, // after the review session (R3.2)
    instance, // before finish removes the worktree
  ]);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.uatLocal?.sha, state?.finalized?.sha, 'finalize\'s own commit counts as tested');
  // The build brief names exec uat among the commands a session may run.
  const brief = readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'build-0.md'), 'utf8');
  assert.match(brief, /- Profile commands: verify, uat\n- Timeout for egon exec uat: 3900000 ms, the Bash tool's timeout for that call\n/);
});

// FR 0014 R4.1
test('run: a red cycle is a fix round with the end of uat in the brief', async (t) => {
  const { w } = await localWorld(t, { uat: 'grep -q 2 src/a.ts || { echo "expected a to be 2"; exit 5; }' });
  let builds = 0;
  w.script = async (s) => {
    if (s.kind === 'review') return REVIEW_CLEAN;
    builds += 1;
    await w.build(s.cwd, { 'src/a.ts': `export const a = ${builds};\n` });
    return { status: 'done', summary: 'built a' };
  };
  assert.equal((await w.run()).end, 'idle');
  assert.deepEqual(w.sessions.map((s) => s.kind), ['build', 'build', 'review']);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.fixRound, 1);
  const brief = readFileSync(join(frStateDir(w.r, '0001'), 'briefs', 'build-1.md'), 'utf8');
  assert.match(brief, /uat \(stage local\): uat failed \(exit code 5\) against http:\/\/127\.0\.0\.1:\d+/);
  assert.match(brief, /> expected a to be 2/);
  assert.equal(state?.status, 'complete');
});

// FR 0014 R3.1
test('run: an open FR gets down before anything else when a run starts', async (t) => {
  const { w, lines, clear } = await localWorld(t, { merge: 'manual' });
  assert.equal((await w.run()).end, 'waiting_approval');
  const sessions = w.sessions.length;
  clear();
  // A new run, as after a crash: down first, nothing else ran before it.
  await w.run();
  assert.equal(lines()[0], 'down egon-work-0001');
  assert.equal(w.sessions.length, sessions, 'no session ran');
  assert.ok(!lines().includes('up'), 'the commit was tested');
});

// Review: a down that cannot run must not keep the step after it from running.
test('run: a down that cannot run is a notice, and the run goes on', async (t) => {
  const { w } = await localWorld(t, { merge: 'manual' });
  assert.equal((await w.run()).end, 'waiting_approval');
  // The clone on another branch: preparing it for down fails.
  await w.repo.git.out(['checkout', '--quiet', '-b', 'elsewhere'], { cwd: join(w.r.main, '.egon', 'work', '0001') });
  assert.equal((await w.run()).end, 'waiting_approval');
  const notice = w.channel.notices.find((n) => /down failed for the local instance/.test(n.line));
  assert.match(notice?.line ?? '', /is on refs\/heads\/elsewhere, not on fr\/0001/);
});

// FR 0014 R3.4, in a run
test('run: a red down is a notice, and the FR goes on', async (t) => {
  const { w } = await localWorld(t);
  const profile = readFileSync(join(w.repo.work, '.claude', 'egon.md'), 'utf8');
  await w.pushToBase({ '.claude/egon.md': profile.replace(/ {2}down: .*/, '  down: "echo network in use; exit 9"') }, 'chore: a down that fails');
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  const notice = w.channel.notices.find((n) => /down failed for the local instance/.test(n.line));
  assert.ok(notice, 'a notice for the red down');
  assert.match(notice?.line ?? '', /\(exit code 9\); the uat result stands/);
  assert.match(notice?.detail ?? '', /network in use/);
});

test('FR 0058 R1: a finish cut off after the clone and the branch went: no down makes a new clone, and only the worktree is named', async (t) => {
  const { w, lines, clear } = await localWorld(t, { merge: 'manual' });
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.mergeByHand(1);
  const clone = join(w.r.main, '.egon', 'work', '0001');
  const worktree = readFrState(w.r, '0001')?.worktree ?? '';
  await w.repo.git.out(['checkout', '--quiet', '--detach'], { cwd: worktree });
  writeFileSync(join(worktree, 'scratch.txt'), 'mine\n');
  updateFrState(w.r, '0001', (s) => ({ ...s, postMerged: { sha: w.fake.prs[0]?.mergeCommit ?? '', ok: true } }));
  rmSync(clone, { recursive: true });
  await w.repo.git.out(['branch', '--quiet', '-D', 'fr/0001'], { cwd: w.repo.work });
  clear();
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.equal(existsSync(clone), false);
  assert.deepEqual(lines(), []);
  const infos = w.channel.notices.filter((n) => n.event === 'info' && n.fr === '0001');
  assert.deepEqual(infos.map((n) => n.stayed), [{ worktree: true, clone: false }]);
});

test('FR 0058 R1: a finish cut off after the clone went, the worktree still on fr/<id>: no down makes a new clone either', async (t) => {
  const { w, lines, clear } = await localWorld(t, { merge: 'manual' });
  assert.equal((await w.run()).end, 'waiting_approval');
  await w.mergeByHand(1);
  const clone = join(w.r.main, '.egon', 'work', '0001');
  const worktree = readFrState(w.r, '0001')?.worktree ?? '';
  writeFileSync(join(worktree, 'scratch.txt'), 'mine\n');
  updateFrState(w.r, '0001', (s) => ({ ...s, postMerged: { sha: w.fake.prs[0]?.mergeCommit ?? '', ok: true } }));
  rmSync(clone, { recursive: true });
  clear();
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.status, 'complete');
  assert.deepEqual(lines(), []);
  assert.equal(existsSync(clone), false);
});
