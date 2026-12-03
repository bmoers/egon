import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { EXIT, Failure, Refused } from '../core/errors.ts';
import { locateRepo } from '../core/repo.ts';
import { notifyAll } from '../core/channels.ts';
import { acquireLock, appendEvent, readHalt, readLock, readNoticeEvents, setHalt, withLock } from '../core/runstate.ts';
import { testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';

const now = new Date('2026-12-01T09:00:00Z');

test('the lock: one holder; a second process is refused; release frees it', async (t) => {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  const release = acquireLock(r, 'run', now);
  assert.equal(readLock(r)?.command, 'run');
  // Another live process holds it: pretend the lock is the parent's (alive, not us).
  writeFileSync(join(r.stateDir, 'lock'), JSON.stringify({ pid: process.ppid, host: hostname(), command: 'run', since: now.toISOString() }));
  assert.throws(() => acquireLock(r, 'verify', now), (e: unknown) => e instanceof Refused && /'run', pid/.test(e.message));
  // Its release must not remove a lock it does not own.
  release();
  assert.equal(readLock(r)?.pid, process.ppid);
});

test('a lock whose process is gone is taken over and logged', async (t) => {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  mkdirSync(r.stateDir, { recursive: true });
  writeFileSync(join(r.stateDir, 'lock'), JSON.stringify({ pid: 999_999_9, host: hostname(), command: 'run', since: 'x' }));
  await withLock(r, 'verify', now, async () => {
    assert.equal(readLock(r)?.pid, process.pid);
  });
  assert.equal(readLock(r), undefined);
  assert.match(readFileSync(join(r.stateDir, 'events.jsonl'), 'utf8'), /"event":"lock_taken_over"/);
});

test('halt: set, read, lifted only by resume, which a session may not run', async (t) => {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  setHalt(r, { fr: '0001', reason: 'post_merge failed', at: now.toISOString(), mergeSha: 'abc' });
  assert.equal(readHalt(r)?.reason, 'post_merge failed');

  const session = testCtx({ cwd: repo.work, env: { ...repo.env, EGON_SESSION: 'build' } });
  assert.equal(await main(['resume'], session), EXIT.refused);
  assert.ok(readHalt(r));

  const person = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await main(['resume'], person), EXIT.ok);
  assert.match(person.captured.stdout.join(''), /halt lifted \(FR 0001: post_merge failed/);
  assert.equal(readHalt(r), undefined);
  assert.match(readFileSync(join(r.stateDir, 'events.jsonl'), 'utf8'), /"event":"resumed","fr":"0001"/);

  const again = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await main(['resume'], again), EXIT.ok);
  assert.match(again.captured.stdout.join(''), /no halt/);
});

test('an unreadable halt file is a failure, never "no halt"', async (t) => {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  mkdirSync(r.stateDir, { recursive: true });
  writeFileSync(join(r.stateDir, 'halt.json'), '{ broken');
  assert.throws(() => readHalt(r), Failure);
});

test('notifyAll writes a notice with its next step and link; readNoticeEvents reads them back (FR 0003)', async (t) => {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: repo.env });
  const r = await locateRepo(ctx);
  await notifyAll(ctx, r, [], { event: 'merged', fr: '0001', line: 'x', next: 'y', link: 'https://github.com/o/r/pull/3' });
  const last = JSON.parse(readFileSync(join(r.stateDir, 'events.jsonl'), 'utf8').trim().split('\n').at(-1) ?? '{}') as Record<string, unknown>;
  assert.equal(last['event'], 'notice:merged');
  assert.equal(last['detail'], 'x');
  assert.equal(last['next'], 'y');
  assert.equal(last['link'], 'https://github.com/o/r/pull/3');
  appendEvent(r, new Date(), { event: 'blocked', fr: '0001' });
  assert.deepEqual(readNoticeEvents(r, 50).map((e) => e.event), ['notice:merged'], 'only notices');
});

test('readNoticeEvents reads only the end of a large events.jsonl and leaves out a line cut there (FR 0003)', async (t) => {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  const filler = JSON.stringify({ at: '2026-12-01T08:00:00.000Z', event: 'notice:info', detail: 'x'.repeat(2000) });
  const last = JSON.stringify({ at: '2026-12-02T08:00:00.000Z', event: 'notice:merged', fr: '0001', detail: 'the last' });
  mkdirSync(r.stateDir, { recursive: true });
  writeFileSync(join(r.stateDir, 'events.jsonl'), `${Array.from({ length: 600 }, () => filler).join('\n')}\n${last}\n`);
  const read = readNoticeEvents(r, 1000);
  assert.ok(read.length < 600, 'not the whole file');
  assert.equal(read.at(-1)?.detail, 'the last');
  assert.ok(read.every((e) => e.event.startsWith('notice:')), 'no cut line');
});
