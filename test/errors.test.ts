// An error's turn as one line, for where no block fits: a notice, a run's last failure (2026-12-06).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorText, Failure, runIt, step, stepsText } from '../core/errors.ts';

test('an error without a turn is its message', () => {
  assert.equal(errorText(new Failure('network gone')), 'network gone');
  assert.equal(errorText(new Error('plain')), 'plain');
  assert.equal(errorText('a string'), 'a string');
});

test('an error with a turn carries its steps and commands in the line', () => {
  assert.equal(errorText(new Failure('FR 0001 has no worktree', runIt('Recreate it:', 'egon doctor --fix'))), 'FR 0001 has no worktree; Recreate it: egon doctor --fix');
  const two = new Failure('locked', { steps: [step('Unlock it:', 'security unlock-keychain'), step('Then start Claude Code again.')] });
  assert.equal(errorText(two), 'locked; Unlock it: security unlock-keychain; Then start Claude Code again');
});

test("a turn's steps alone, for doctor's fix: no where, no again", () => {
  const turn = { where: 'In this terminal:', steps: [step('Close it to others:', 'chmod 600 /s/t')], again: true };
  assert.equal(stepsText(turn), 'Close it to others: chmod 600 /s/t');
  assert.equal(stepsText({ steps: [step('Make the token:', 'claude setup-token'), step('Store it.', 'egon secret claude-token')] }), 'Make the token: claude setup-token; Store it: egon secret claude-token');
});
