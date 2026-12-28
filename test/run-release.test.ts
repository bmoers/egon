// An FR egon did not end itself (Boris, 2026-12-14): done by hand, it is let go; with its PR
// closed and the FR still in ready/, the person decides with egon resume <id> --rebuild or --block.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideClosed } from '../core/commands/resume.ts';
import { Refused } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { MESSAGES } from '../core/i18n.ts';
import { openFr } from '../core/frctx.ts';
import { frStateDir, readFrState } from '../core/state.ts';
import { block, readBlockState } from '../core/steps/block.ts';
import { frText, profileText } from './helpers/fr.ts';
import { originAway } from './helpers/repo.ts';
import { makeWorld, VERIFY, type World } from './helpers/run-world.ts';

const TWO = { 'docs/features/ready/0001-a-small-feature.md': frText(), 'docs/features/ready/0002-another-one.md': frText({ id: '0002' }) };

/** FR 0001 built, reviewed, its PR open and waiting for a person (merge: manual), then closed by hand. */
async function closedWorld(t: Parameters<typeof makeWorld>[0]): Promise<World> {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`), frs: TWO });
  assert.equal((await w.run()).end, 'waiting_approval');
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.state = 'CLOSED';
  return w;
}

function gh(w: World): GitHub {
  return new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);
}

function events(w: World): string {
  return readFileSync(join(w.r.stateDir, 'events.jsonl'), 'utf8');
}

test('an FR a person merged by hand lies in done/: egon lets it go and takes the next one', async (t) => {
  const w = await closedWorld(t);
  // The person merged the work themselves; the FR is in done/ on main.
  await w.repo.git.out(['checkout', '--quiet', 'main'], { cwd: w.repo.work });
  await w.repo.git.out(['pull', '--quiet', '--ff-only', 'origin', 'main'], { cwd: w.repo.work });
  mkdirSync(join(w.repo.work, 'docs/features/done'), { recursive: true });
  await w.repo.git.out(['mv', 'docs/features/ready/0001-a-small-feature.md', 'docs/features/done/0001-a-small-feature.md'], { cwd: w.repo.work });
  await w.repo.commit('feat: a small feature, by hand');
  await w.repo.push();
  const worktree = readFrState(w.r, '0001')?.worktree ?? '';
  await w.run();
  assert.equal(readFrState(w.r, '0001'), undefined, 'the run state is archived');
  assert.ok(existsSync(`${frStateDir(w.r, '0001')}-blocked-1`));
  assert.equal(existsSync(worktree), false);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001'), undefined, 'fr/0001 gone on origin');
  assert.ok(await w.repo.git.ok(['rev-parse', '--verify', '--quiet', 'refs/heads/fr/0001-blocked-1'], { cwd: w.r.main }), 'the work stays on a local branch');
  const line = w.channel.notices.find((n) => n.fr === '0001' && n.event === 'info')?.line ?? '';
  assert.match(line, /^FR 0001 is in done\/ on main: egon releases it/);
  assert.match(events(w), /"event":"released","fr":"0001"/);
  assert.ok(w.sessions.filter((s) => s.kind === 'build').length >= 2, 'FR 0002 was built');
  assert.equal(readFrState(w.r, '0002')?.id, '0002');
});

test('a PR closed with the FR in ready/: the queue waits and the notice names both ways; --rebuild takes it anew', async (t) => {
  const w = await closedWorld(t);
  const r = await w.run();
  assert.equal(r.end, 'closed');
  const notice = w.channel.notices.find((n) => n.fr === '0001' && n.line === 'PR #1 was closed without a merge');
  assert.match(notice?.next ?? '', /egon resume 0001 --rebuild rebuilds it from the base; egon resume 0001 --block blocks it/);
  // Telegram says it too, with both ways: an info alone never left the machine.
  assert.equal(notice?.closedPr, 1);
  assert.equal(MESSAGES.en.tg.notice('info', '0001'), undefined);
  assert.equal(MESSAGES.en.tg.closedPr('0001', 1, 'Mac-mini', true), 'PR #1 of FR 0001 was closed without a merge; the queue on Mac-mini is waiting for you: egon host do resume 0001 --rebuild rebuilds it, egon host do resume 0001 --block blocks it.');
  // Plain resume says so too.
  await assert.rejects(
    import('../core/cli.ts').then(({ main }) => main(['resume', '0001'], w.ctx)).then((code) => {
      if (code !== 0) throw new Refused(w.ctx.captured.stderr.join('\n'));
    }),
    /egon resume 0001 --rebuild or --block/,
  );
  const said = await decideClosed(w.ctx, w.r, '0001', 'rebuild', gh(w));
  assert.match(said, /^FR 0001 released \(run state kept as .*0001-blocked-1, its work on fr\/0001-blocked-1\); the next egon run starts it again from main, with counters at zero$/);
  const builds = w.sessions.filter((s) => s.kind === 'build').length;
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.equal(w.sessions.filter((s) => s.kind === 'build').length, builds + 1, 'built anew');
  assert.equal(readFrState(w.r, '0001')?.fixRound, 0);
  assert.equal(w.fake.prs[1]?.head, 'fr/0001');
});

test('--block after a closed PR: a blocking PR with stop 12', async (t) => {
  const w = await closedWorld(t);
  const said = await decideClosed(w.ctx, w.r, '0001', 'block', gh(w));
  assert.match(said, /^FR 0001: blocking PR #2 opened/);
  const blocked = await w.fake.git.out(['show', 'fr/0001-block:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
  assert.match(blocked, /Stop condition 12: a person chose to block the FR: .*or its pull request was closed without a merge\./);
  assert.match(blocked, /> PR #1 was closed without a merge; a person chose to block FR 0001/);
});

test('--block after a closed blocking PR: a new blocking PR with the same stop and the kept work', async (t) => {
  const w = await closedWorld(t);
  await decideClosed(w.ctx, w.r, '0001', 'block', gh(w));
  const first = w.fake.prs[1];
  assert.ok(first);
  first.state = 'CLOSED';
  await w.fake.git.out(['branch', '-D', 'fr/0001-block'], { cwd: w.repo.origin });
  const said = await decideClosed(w.ctx, w.r, '0001', 'block', gh(w));
  assert.match(said, /^FR 0001: blocking PR #3 opened/);
  const blocked = await w.fake.git.out(['show', 'fr/0001-block:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
  assert.match(blocked, /> The blocking PR #2 was closed without a merge; a person blocked FR 0001 again/);
  const block = JSON.parse(readFileSync(join(frStateDir(w.r, '0001'), 'block.json'), 'utf8')) as { keptBranch?: string };
  assert.equal(block.keptBranch, 'fr/0001-blocked-1');
});

test('the decision is refused for an open PR and for an FR that is not in ready/', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`), frs: TWO });
  await w.run();
  await assert.rejects(decideClosed(w.ctx, w.r, '0001', 'rebuild', gh(w)), /PR #1 of FR 0001 is open, not closed without a merge; nothing to decide/);
  await assert.rejects(decideClosed(w.ctx, w.r, '0002', 'block', gh(w)), /FR 0002 has no run state; nothing to decide/);
  assert.equal(readFrState(w.r, '0001')?.status, 'waiting_approval', 'nothing changed');
});

test('FR 0043 R2.4: a PR closed while a stop is recorded: the person decides, and nothing is blocked', async (t) => {
  const w = await makeWorld(t, { profile: profileText(`${VERIFY}\nmerge: manual`) });
  assert.equal((await w.run()).end, 'waiting_approval');
  const frc = await openFr(w.ctx, '0001', w.r);
  const back = originAway(w.repo);
  await assert.rejects(block(w.ctx, w.r, gh(w), frc.profile, frc.fr, { condition: '4', evidence: 'needs left-pad', needed: 'Name it.' }), /git fetch origin failed/);
  assert.equal(readFrState(w.r, '0001')?.stopping?.condition, '4');
  back();
  const pr = w.fake.prs[0];
  assert.ok(pr);
  pr.state = 'CLOSED';
  const r = await w.run();
  assert.equal(r.end, 'closed');
  assert.equal(r.message, 'PR #1 was closed without a merge');
  assert.match(w.channel.notices.at(-1)?.next ?? '', /--rebuild .*--block/);
  assert.equal(w.fake.prs.length, 1);
});

test('FR 0043 R2: --block after a closed blocking PR, cut off: the next run carries it out and asks nobody again', async (t) => {
  const w = await closedWorld(t);
  await decideClosed(w.ctx, w.r, '0001', 'block', gh(w));
  const first = w.fake.prs[1];
  assert.ok(first);
  first.state = 'CLOSED';
  w.fake.failOn = (args) => args[3] === 'POST' && /\/pulls$/.test(args[4] ?? '');
  await assert.rejects(decideClosed(w.ctx, w.r, '0001', 'block', gh(w)), /injected failure/);
  w.fake.failOn = undefined;
  assert.equal(readFrState(w.r, '0001')?.stopping?.condition, '12');
  const sessions = w.sessions.length;
  // The stop is carried out, not asked about, with what the try left (FR 0050).
  const pushed = await w.fake.refSha('refs/heads/fr/0001-block');
  assert.equal((await w.run()).end, 'waiting_approval');
  assert.equal(await w.fake.refSha('refs/heads/fr/0001-block'), pushed);
  assert.equal(w.sessions.length, sessions);
  assert.equal(w.channel.notices.filter((n) => n.closedPr !== undefined).length, 0, 'nobody is asked to decide again');
  assert.equal(w.channel.events().filter((e) => e === 'stopped').length, 1);
  const state = readFrState(w.r, '0001');
  assert.equal(state?.status, 'blocked');
  assert.equal(state?.stop?.pr.number, 3);
  assert.equal(state?.stopping, undefined);
  assert.equal(readBlockState(w.r, '0001')?.keptBranch, 'fr/0001-blocked-1');
  const blocked = await w.fake.git.out(['show', 'fr/0001-block:docs/features/blocked/0001-a-small-feature.md'], { cwd: w.repo.origin });
  assert.match(blocked, /> The blocking PR #2 was closed without a merge; a person blocked FR 0001 again/);
  // That stop is carried out: a person who closes this one too is asked.
  const second = w.fake.prs[2];
  assert.ok(second);
  second.state = 'CLOSED';
  assert.equal((await w.run()).end, 'closed');
});

test('FR 0043: egon block on an FR that is blocked already is refused and records nothing; its closed blocking PR waits for the person', async (t) => {
  const w = await closedWorld(t);
  const frc = await openFr(w.ctx, '0001', w.r);
  await decideClosed(w.ctx, w.r, '0001', 'block', gh(w));
  const again = () => block(w.ctx, w.r, gh(w), frc.profile, frc.fr, { condition: '4', evidence: 'needs left-pad', needed: 'Name it.' });
  const before = readFrState(w.r, '0001');
  await assert.rejects(again(), (error) => error instanceof Refused && /FR 0001 is blocked already: its blocking PR #2 is open/.test(error.message));
  assert.deepEqual(readFrState(w.r, '0001'), before);
  const pr = w.fake.prs[1];
  assert.ok(pr);
  pr.state = 'CLOSED';
  // Closed, with the worktree of that block still there: egon resume --block is the way.
  await assert.rejects(again(), (error) => error instanceof Refused && /blocking PR #2 of FR 0001 was closed without a merge/.test(error.message) && JSON.stringify(error.turn).includes('egon resume 0001 --block'));
  assert.deepEqual(readFrState(w.r, '0001'), before);
  assert.equal((await w.run()).end, 'closed');
  assert.match(w.channel.notices.at(-1)?.next ?? '', /--rebuild .*--block/);
});

test('FR 0050: --block after a closed blocking PR, cut off and run again by the person: the pushed branch and its open PR are taken up', async (t) => {
  const w = await closedWorld(t);
  await decideClosed(w.ctx, w.r, '0001', 'block', gh(w));
  const first = w.fake.prs[1];
  assert.ok(first);
  first.state = 'CLOSED';
  w.fake.failOn = (args) => args[3] === 'POST' && /\/pulls$/.test(args[4] ?? '');
  await assert.rejects(decideClosed(w.ctx, w.r, '0001', 'block', gh(w)), /injected failure/);
  w.fake.failOn = undefined;
  const pushed = await w.fake.refSha('refs/heads/fr/0001-block');
  assert.ok(pushed);
  // GitHub opened it, and its answer never came.
  w.fake.prs.push({ ...first, number: 3, state: 'OPEN' });
  const said = await decideClosed(w.ctx, w.r, '0001', 'block', gh(w));
  assert.match(said, /^FR 0001: blocking PR #3 /);
  assert.equal(w.fake.prs.length, 3);
  assert.equal(await w.fake.refSha('refs/heads/fr/0001-block'), pushed);
  assert.equal(readBlockState(w.r, '0001')?.sha, pushed);
  assert.equal(readFrState(w.r, '0001')?.stop?.pr.number, 3);
});
