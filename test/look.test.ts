import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LookAgain } from '../core/look.ts';

/** A sleep that only ends when the pause is ended, as the two minutes would be too long. */
const untilAborted = (_ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true }));

test('LookAgain ends a pause at once; without a pause a request does nothing', async () => {
  const look = new LookAgain();
  assert.equal(look.pausing, false);
  assert.equal(look.request(0), false, 'no pause: nothing to end');
  const paused = look.pause(120_000, untilAborted);
  assert.equal(look.pausing, true);
  assert.equal(look.request(1_000), true);
  await paused;
  assert.equal(look.pausing, false);
});

test('LookAgain: two requests within 10 seconds make one look (FR 0007)', async () => {
  const look = new LookAgain();
  const first = look.pause(120_000, untilAborted);
  assert.equal(look.request(1_000), true);
  await first;
  const second = look.pause(120_000, untilAborted);
  assert.equal(look.request(9_000), false, 'within 10 s of the last: the same request');
  assert.equal(look.pausing, true, 'the pause goes on');
  assert.equal(look.request(11_000), true);
  await second;
});

test('LookAgain: a sleep that rejects when aborted is no unhandled rejection', async () => {
  const look = new LookAgain();
  const rejecting = (_ms: number, signal?: AbortSignal) =>
    new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  const paused = look.pause(120_000, rejecting);
  look.request(0);
  await paused;
  await new Promise((resolve) => setImmediate(resolve));
});
