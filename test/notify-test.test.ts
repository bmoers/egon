import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FOCUS_HINT, notifyTest, TERMINAL_NOTIFIER_HELP } from '../core/commands/notify-test.ts';
import { LSREGISTER } from '../core/local-channel.ts';
import { EXIT } from '../core/errors.ts';
import { tempDir, testCtx } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';

test('notify-test fails when macOS refuses terminal-notifier, and says how to get its permission', async (t) => {
  const repo = await makeRepo(t);
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\nlanguage: en\nchannels:\n  local:\n    notify: terminal-notifier\n---\n');
  // A terminal-notifier as macOS 15.7 left it (live, 2026-12-02): exit 3, nothing shown.
  const bin = tempDir(t);
  writeFileSync(join(bin, 'terminal-notifier'), '#!/bin/sh\necho "Could not request notification permission: Notifications are not allowed for this application" >&2\nexit 3\n');
  chmodSync(join(bin, 'terminal-notifier'), 0o755);
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris', PATH: `${bin}:${process.env['PATH'] ?? ''}` } });
  const code = await notifyTest.run(ctx, []);
  assert.equal(code, EXIT.failed);
  const out = ctx.captured.stdout.join('\n');
  assert.match(out, /notifications: terminal-notifier failed: Could not request notification permission/);
  assert.ok(out.includes(TERMINAL_NOTIFIER_HELP), 'the way to its permission');
  assert.match(TERMINAL_NOTIFIER_HELP, /terminal-notifier -diagnose/);
  assert.ok(TERMINAL_NOTIFIER_HELP.includes(`${LSREGISTER} -f "$(realpath "$(brew --prefix terminal-notifier)")/terminal-notifier.app"`), 'register the app with LaunchServices');
  assert.match(TERMINAL_NOTIFIER_HELP, /terminal-notifier -title egon -message "Permission test"/);
  assert.ok(!out.includes(FOCUS_HINT), 'no Focus hint when nothing was sent');
});

test('notify-test that went out names the Focus, which delivers silently', async (t) => {
  const repo = await makeRepo(t);
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\nlanguage: en\nchannels:\n  local:\n    notify: terminal-notifier\n---\n');
  const bin = tempDir(t);
  writeFileSync(join(bin, 'terminal-notifier'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'terminal-notifier'), 0o755);
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris', PATH: `${bin}:${process.env['PATH'] ?? ''}` } });
  assert.equal(await notifyTest.run(ctx, []), EXIT.ok);
  const out = ctx.captured.stdout.join('\n');
  assert.ok(out.includes(`notifications: terminal-notifier (${join(bin, 'terminal-notifier')})`));
  assert.ok(out.includes(FOCUS_HINT));
  assert.ok(!out.includes(TERMINAL_NOTIFIER_HELP));
});
