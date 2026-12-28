// The cycle of the test stage local (FR 0014 R2, R3.4): real processes, a small HTTP server of
// Node as `up`, and real HTTP on 127.0.0.1; no Docker.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { runCycle } from '../core/cycle.ts';
import { prepareShots } from '../core/shots.ts';
import { EXIT } from '../core/errors.ts';
import { readFrState } from '../core/state.ts';
import { killAll, Stopping, stopStarting } from '../core/wrap/proc.ts';
import type { FrContext } from '../core/frctx.ts';
import type { Fetch } from '../core/wrap/http.ts';
import { testCtx } from './helpers/ctx.ts';
import { DESIGN_BODY, designFiles } from './helpers/design.ts';
import { readEvents } from './helpers/events.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeFrWorktree } from './helpers/fr-worktree.ts';

const SERVER = `node -e 'const t=Date.now();require("http").createServer((q,s)=>{s.statusCode=Date.now()-t<Number(process.env.SLOW||0)?502:200;s.end("ok")}).listen(Number(process.env.EGON_PORT),"127.0.0.1")'`;
// Exits 0 only on a 200: a uat that started during a 502 fails.
const UAT = `echo "$EGON_ENV_URL" > .uat-url; node -e 'fetch(process.env.EGON_ENV_URL).then(r=>process.exit(r.status===200?0:7),()=>process.exit(8))'`;
const DOWN = 'echo "$EGON_INSTANCE" >> .down';

const yamlQuote = (s: string) => JSON.stringify(s);

/**
 * `probeAfter`: a file of the clone the probe waits for before it asks (60 s at most), for a test
 * whose `up` must have come to a point before the cycle gives up, however slow the machine is.
 */
async function world(t: TestContext, commands: { up: string; uat?: string; down?: string }, probeAfter?: string) {
  const profile = profileText(
    [
      'test_env: [local]',
      'commands:',
      '  verify: "true"',
      `  up: ${yamlQuote(commands.up)}`,
      `  uat: ${yamlQuote(commands.uat ?? UAT)}`,
      ...(commands.down === '' ? [] : [`  down: ${yamlQuote(commands.down ?? DOWN)}`]),
    ].join('\n'),
  );
  const w = await makeFrWorktree(t, { state: true, profile });
  const frc: FrContext = await w.open();
  // The instance's name comes from origin's owner/name (ADR-004 §2.2); a GitHub URL for it.
  await w.repo.git.out(['remote', 'set-url', 'origin', 'https://github.com/Acme/Shop.git'], { cwd: frc.repo.main });
  const file = (name: string) => join(frc.work, name);
  const http: Fetch = async (url, init) => {
    for (let waited = 0; probeAfter !== undefined && !existsSync(file(probeAfter)) && waited < 60_000; waited += 20) await sleep(20);
    return fetch(url, init);
  };
  const ctx = testCtx({ cwd: frc.worktree, env: w.repo.env, http });
  const read = (name: string) => (existsSync(file(name)) ? readFileSync(file(name), 'utf8').trim() : undefined);
  const alive = (name: string) => {
    const pid = Number(read(name));
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  return { w, frc, ctx, read, alive };
}

test('FR 0058 R3: what uat changes in the clone is recorded for uat, not for up beside it', async (t) => {
  const { w, frc, ctx } = await world(t, { up: `touch by-up.txt; exec ${SERVER}`, uat: 'rm README.md', down: '' });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.ok, true, r.summary);
  const changed = readEvents(w.r).filter((e) => e.event === 'clone-changed').map((e) => e.detail);
  assert.ok(changed.includes('up: ?? by-up.txt'), JSON.stringify(changed));
  assert.equal(changed.filter((d) => d?.includes(' D README.md')).length, 1);
  assert.ok(changed.some((d) => d?.startsWith('uat: ') && d.includes(' D README.md')));
});

test('FR 0058 R3: with nothing of its own, up is not the last command that changed the clone', async (t) => {
  const { w, frc, ctx } = await world(t, { up: `exec ${SERVER}`, uat: 'rm README.md', down: '' });
  assert.equal((await runCycle(ctx, frc, {}, { pollMs: 50 })).ok, true);
  assert.deepEqual(readEvents(w.r).filter((e) => e.event === 'clone-changed').map((e) => e.detail), ['uat:  D README.md']);
  assert.equal(readFrState(w.r, '0001')?.cloneChangedBy, 'uat');
});

// FR 0014 R2.1
test('cycle: up answers, uat green, down ran, nothing of up left', async (t) => {
  const { frc, ctx, read, alive } = await world(t, { up: `echo "$EGON_INSTANCE" > .up-instance; echo $$ > .up-pid; exec ${SERVER}` });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.ok, true, r.summary);
  assert.match(r.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(read('.uat-url'), r.url);
  assert.equal(r.instance, 'egon-acme-shop-0001');
  assert.equal(read('.up-instance'), 'egon-acme-shop-0001');
  assert.equal(read('.down'), 'egon-acme-shop-0001');
  assert.equal(alive('.up-pid'), false);
});

// FR 0014 R2.2
test('cycle: nothing answers in time: red with the end of up, no uat, down ran', async (t) => {
  // The cycle's first probe waits until `up` has printed its line: on a busy Mac the shell had
  // not come to its echo within the wait, with 800 ms and with 5 s alike, and the output was
  // empty (2026-12-19, load above 60). What the test is about is the end of the wait, not how
  // fast this machine starts a shell.
  const { frc, ctx, read } = await world(t, { up: 'echo starting slowly; touch .up-printed; exec sleep 30' }, '.up-printed');
  const r = await runCycle(ctx, frc, {}, { pollMs: 50, waitMs: 800 });
  assert.equal(r.ok, false);
  assert.equal(r.failed, 'wait');
  assert.match(r.summary, /nothing answered on http:\/\/127\.0\.0\.1:\d+ with a status below 500/);
  assert.match(r.output, /starting slowly/);
  assert.equal(read('.uat-url'), undefined);
  assert.equal(read('.down'), 'egon-acme-shop-0001');
});

// FR 0014 R2.3
test('cycle: a 502 is no answer; uat starts after the 200', async (t) => {
  const { frc, ctx } = await world(t, { up: `SLOW=700 exec ${SERVER}` });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.ok, true, `${r.summary}\n${r.output}`);
});

// FR 0014 R2.4
test('cycle: up ends with an error: red at once with its output, no uat, down ran', async (t) => {
  const { frc, ctx, read } = await world(t, { up: 'echo no compose file; exit 3' });
  const started = Date.now();
  const r = await runCycle(ctx, frc, {}, { pollMs: 50, waitMs: 20_000 });
  assert.equal(r.failed, 'up');
  assert.match(r.summary, /up ended \(exit code 3\)/);
  assert.match(r.output, /no compose file/);
  assert.ok(Date.now() - started < 10_000, 'red at once, not at the end of the wait');
  assert.equal(read('.uat-url'), undefined);
  assert.equal(read('.down'), 'egon-acme-shop-0001');
});

// FR 0014 R2.5
test('cycle: an up that detaches and exits 0 is waited for, and ended after', async (t) => {
  // The detached server holds no pipe of up's: up's leader closes at once, and the end must
  // still reach the group it left behind.
  const { frc, ctx, alive } = await world(t, { up: `(sleep 0.3; exec ${SERVER}) </dev/null >/dev/null 2>&1 & echo $! > .up-pid; exit 0` });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.ok, true, `${r.summary}\n${r.output}`);
  assert.equal(alive('.up-pid'), false, 'the detached server went with the group');
});

// FR 0014 R2.6
test('cycle: uat red: red with the end of uat, down ran', async (t) => {
  const { frc, ctx, read } = await world(t, { up: `exec ${SERVER}`, uat: 'echo expected 3 items, got 2; exit 5' });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.failed, 'uat');
  assert.match(r.summary, /uat failed \(exit code 5\)/);
  assert.match(r.output, /expected 3 items, got 2/);
  assert.equal(read('.down'), 'egon-acme-shop-0001');
});

// FR 0014 R3.4
test('cycle: a red down leaves a green uat green, and says so', async (t) => {
  const { frc, ctx } = await world(t, { up: `exec ${SERVER}`, down: 'echo network in use; exit 9' });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.ok, true);
  assert.equal(r.down?.ok, false);
  assert.match(r.down?.output ?? '', /network in use/);
});

test('cycle: without down in the profile, the cycle still ends the group', async (t) => {
  const { frc, ctx, alive } = await world(t, { up: `echo $$ > .up-pid; exec ${SERVER}`, down: '' });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.ok, true);
  assert.equal(r.down, undefined);
  assert.equal(alive('.up-pid'), false);
});

/** A `docker` that answers `context inspect` with an endpoint, as the person's would. */
function fakeDocker(t: TestContext, endpoint: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'egon-docker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'docker');
  writeFileSync(path, `#!/bin/sh\n[ "$1 $2" = "context inspect" ] && echo '${endpoint}' && exit 0\nexit 1\n`);
  chmodSync(path, 0o755);
  return path;
}

// FR 0014 R6.1
test('cycle: up gets the endpoint of the person\'s Docker context, and egon\'s own DOCKER_CONFIG', async (t) => {
  const { frc, ctx, read } = await world(t, { up: `echo "$DOCKER_HOST|$DOCKER_CONFIG" > .up-docker; exec ${SERVER}` });
  Object.assign(ctx.config, { bins: { ...ctx.config.bins, docker: fakeDocker(t, 'unix:///tmp/d/docker.sock') } });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.ok, true, r.summary);
  const [host, config] = (read('.up-docker') ?? '').split('|');
  assert.equal(host, 'unix:///tmp/d/docker.sock');
  assert.match(config ?? '', /\/isolated\/docker$/);
  assert.match(readFileSync(join(config ?? '', 'config.json'), 'utf8'), /cliPluginsExtraDirs/);
});

// FR 0014 R6.2
test('cycle: without docker there is no DOCKER_HOST, and the cycle runs', async (t) => {
  const { frc, ctx, read } = await world(t, { up: `echo "\${DOCKER_HOST-unset}" > .up-docker; exec ${SERVER}` });
  Object.assign(ctx.config, { bins: { ...ctx.config.bins, docker: join(tmpdir(), 'no-such-dir', 'docker') } });
  const r = await runCycle(ctx, frc, {}, { pollMs: 50 });
  assert.equal(r.ok, true, r.summary);
  assert.equal(read('.up-docker'), 'unset');
});

// FR 0014 R5.1
test('exec uat in a session runs the whole cycle against its clone', async (t) => {
  const { w } = await world(t, { up: `exec ${SERVER}` });
  const { ctx, work } = await w.session({ EGON_INSTANCE: 'egon-acme-shop-0001' }, (url, init) => fetch(url, init));
  assert.equal(await main(['exec', 'uat'], ctx), EXIT.ok);
  assert.match(ctx.captured.stdout.join('\n'), /uat: passed: uat passed against http:\/\/127\.0\.0\.1:\d+/);
  assert.equal(readFileSync(join(work, '.down'), 'utf8').trim(), 'egon-acme-shop-0001');

  const red = await world(t, { up: `exec ${SERVER}`, uat: 'echo two items missing; exit 5' });
  const { ctx: inside } = await red.w.session({ EGON_INSTANCE: 'egon-acme-shop-0001' }, (url, init) => fetch(url, init));
  assert.equal(await main(['exec', 'uat'], inside), EXIT.refused);
  assert.match(inside.captured.stdout.join('\n'), /two items missing/);
  assert.match(inside.captured.stdout.join('\n'), /uat: FAILED: uat failed \(exit code 5\)/);
});

// FR 0018 R3: a session's own exec uat saves the screens' images into a folder of its own
test('exec uat in a session of an FR with design: EGON_SHOTS is its own folder, emptied first, and named', async (t) => {
  const profile = profileText(['test_env: [local]', 'commands:', '  verify: "true"', `  up: ${yamlQuote(`exec ${SERVER}`)}`, `  uat: ${yamlQuote('echo "$EGON_SHOTS" > .shots; ls "$EGON_SHOTS" > .seen; mkdir -p "$EGON_SHOTS/0001" && printf png > "$EGON_SHOTS/0001/empty.390x844.light.png"')}`].join('\n'));
  const w = await makeFrWorktree(t, { state: true, profile, fr: frText({ frontmatter: 'design: true', body: DESIGN_BODY }), files: designFiles('0001') });
  const { ctx, work } = await w.session({ EGON_INSTANCE: 'egon-acme-shop-0001' }, (url, init) => fetch(url, init));
  const folder = join(work, '.git', 'egon', 'shots', 'exec');
  mkdirSync(join(folder, 'stale'), { recursive: true });
  assert.equal(await main(['exec', 'uat'], ctx), EXIT.ok);
  assert.equal(readFileSync(join(work, '.shots'), 'utf8').trim(), folder);
  assert.equal(readFileSync(join(work, '.seen'), 'utf8').trim(), '', 'an empty folder');
  assert.ok(existsSync(join(folder, '0001', 'empty.390x844.light.png')));
  assert.match(ctx.captured.stdout.join('\n'), new RegExp(`images of the screens: ${join(folder, '0001').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`));
});

// Code review, 2026-12-12: never a `.git` where no clone is, which work.ts would take for one
test('prepareShots without the FR\'s clone is refused and makes nothing', async (t) => {
  const w = await makeFrWorktree(t, { state: true, fr: frText({ frontmatter: 'design: true', body: DESIGN_BODY }), files: designFiles('0001') });
  const frc = await w.open();
  await assert.rejects(prepareShots(testCtx(), frc, 0), /the clone .* is missing: EGON_SHOTS is in its git directory/);
  assert.ok(!existsSync(join(frc.work, '.git')));
});

// FR 0014 R5.2
test('exec up and exec down are refused and name exec uat', async (t) => {
  const { w } = await world(t, { up: `exec ${SERVER}` });
  const { ctx } = await w.session({ EGON_INSTANCE: 'egon-acme-shop-0001' });
  assert.equal(await main(['exec', 'up'], ctx), EXIT.usage);
  assert.equal(await main(['exec', 'down'], ctx), EXIT.usage);
  assert.match(ctx.captured.stderr.join('\n'), /exec does not run up: egon exec uat runs the whole cycle/);
  assert.match(ctx.captured.stderr.join('\n'), /exec does not run down/);
});

// FR 0014 R5.3 (with test_env none; the stage remote comes with FR 0015)
test('exec uat without the stage local is refused: no instance before the push', async (t) => {
  const w = await makeFrWorktree(t, { state: true });
  const { ctx } = await w.session();
  assert.equal(await main(['exec', 'uat'], ctx), EXIT.usage);
  assert.match(ctx.captured.stderr.join('\n'), /exec uat needs the stage local in test_env: without it there is no instance before the push/);
});

// Review: up's promise was awaited only at the end; a signal during the wait left its rejection
// unhandled, which ends Node before any down.
test('cycle: egon stops while it waits: up\'s end is handled, and the cycle ends with Stopping', async (t) => {
  const { frc, ctx, read } = await world(t, { up: 'echo $$ > .up-pid; exec sleep 30' });
  t.after(() => stopStarting(undefined));
  const cycle = runCycle(ctx, frc, {}, { pollMs: 50, waitMs: 20_000 });
  for (let i = 0; i < 100 && read('.up-pid') === undefined; i += 1) await new Promise((r) => setTimeout(r, 50));
  stopStarting('SIGTERM');
  killAll('SIGTERM');
  await assert.rejects(cycle, (error: unknown) => error instanceof Stopping);
});
