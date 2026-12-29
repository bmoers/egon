// FR 0056: egon ready takes a draft only this checkout has out of draft/ at once, keeps it whole in
// egon's state directory until its pull request is merged, and gives it back when that is closed or
// the person asks. The numbers are the FR's scenarios.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ready as readyCommand } from '../core/commands/ready.ts';
import { specs as specsCommand } from '../core/commands/specs.ts';
import { sync } from '../core/commands/sync.ts';
import { draftChecks, repairRunState } from '../core/doctor.ts';
import { EXIT, Refused, UsageError } from '../core/errors.ts';
import { withReadyBy } from '../core/fr.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { readAside, settleAside } from '../core/aside.ts';
import { readMovedDrafts, rememberProposedSpec } from '../core/drafts.ts';
import { loadBaseProfile, locateRepo } from '../core/repo.ts';
import { handOverText, startConversation } from '../core/steps/implement.ts';
import { nextId, ready } from '../core/steps/ready.ts';
import type { Runner } from '../core/wrap/proc.ts';
import { result, testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { frText, profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { makeWorld, VERIFY } from './helpers/run-world.ts';

const REVIEW = '\n## Review record\n\nDecided in the conversation: the short form, because it is read on a phone.\n';
const file = (id: string) => `${id}-a-small-feature.md`;
const draftPath = (id: string) => `docs/features/draft/${file(id)}`;
const readyPath = (id: string) => `docs/features/ready/${file(id)}`;
/** A draft with its review record, which no pull request carries, and an accent, for the bytes. */
const draftText = (id: string) => frText({ id, append: `${REVIEW}\nGeprüft.\n` });

/** A checkout with drafts 0004 and 0005 that only it has, and a GitHub that knows their pull requests. */
async function world(t: TestContext) {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText(''), 'docs/features/ready/.gitkeep': '', 'docs/features/draft/.gitkeep': '' });
  await repo.commit('docs: profile');
  await repo.push();
  const write = (path: string, text: string) => {
    mkdirSync(join(repo.work, path, '..'), { recursive: true });
    writeFileSync(join(repo.work, path), text);
  };
  for (const id of ['0004', '0005']) write(draftPath(id), draftText(id));
  const fake = new FakeGitHub(repo.origin, repo.env);
  /** A command's context: origin is a folder here, and a repository on GitHub for the client. */
  const command = (runner: Runner = fake.runner) => {
    const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: runner });
    const out = ctx.git.out.bind(ctx.git);
    ctx.git.out = async (args, options) => (args[0] === 'remote' ? 'https://github.com/o/r.git' : out(args, options));
    return ctx;
  };
  const ctx = command();
  const r = await locateRepo(ctx);
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const status = () => repo.git.out(['status', '--porcelain', '--untracked-files=all'], { cwd: repo.work });
  const read = (path: string) => (existsSync(join(repo.work, path)) ? readFileSync(join(repo.work, path), 'utf8') : undefined);
  return { repo, fake, ctx, command, r, gh, profile: parseProfile(profileText('')), write, read, status };
}
type World = Awaited<ReturnType<typeof world>>;

/** The files below egon's state directory that hold exactly `text`, relative to the checkout. */
function copies(w: World, text: string): string[] {
  if (!existsSync(w.r.stateDir)) return [];
  return (readdirSync(w.r.stateDir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name))
    .filter((path) => readFileSync(path).equals(Buffer.from(text)))
    .map((path) => relative(w.r.main, path));
}

const propose = async (w: World, ...ids: string[]) => (await ready(w.ctx, w.r, w.profile, w.gh, ...ids)).join('\n');

async function syncOut(w: World, runner?: Runner): Promise<string> {
  const ctx = w.command(runner);
  assert.equal(await sync.run(ctx, []), EXIT.ok);
  return ctx.captured.stdout.join('\n');
}

async function back(w: World, id: string, runner?: Runner): Promise<string> {
  const ctx = w.command(runner);
  assert.equal(await readyCommand.run(ctx, ['--back', id]), EXIT.ok);
  return ctx.captured.stdout.join('\n');
}

/** A person merges pull request `n` on GitHub: a squash on the base. */
async function merge(w: World, n = 1) {
  const pr = w.fake.prs[n - 1];
  assert.ok(pr);
  const git = (...args: string[]) => w.fake.git.out(args, { cwd: w.repo.origin });
  const sha = await git('-c', 'user.name=o', '-c', 'user.email=o@example.invalid', 'commit-tree', `refs/heads/${pr.head}^{tree}`, '-p', 'refs/heads/main', '-m', pr.title);
  await git('update-ref', 'refs/heads/main', sha);
  Object.assign(pr, { state: 'MERGED', mergeCommit: sha });
}

/** A person merges pull request `n` with a merge commit, or by a rebase: its commits are on the base one by one. */
async function mergeCommits(w: World, how: 'merge commit' | 'rebase', n = 1) {
  const pr = w.fake.prs[n - 1];
  assert.ok(pr);
  const git = (...args: string[]) => w.fake.git.out(['-c', 'user.name=o', '-c', 'user.email=o@example.invalid', ...args], { cwd: w.repo.origin });
  // The base went on meanwhile, so that nothing is a fast-forward.
  let sha = await git('commit-tree', 'refs/heads/main^{tree}', '-p', 'refs/heads/main', '-m', 'docs: meanwhile');
  if (how === 'merge commit') sha = await git('commit-tree', `refs/heads/${pr.head}^{tree}`, '-p', sha, '-p', `refs/heads/${pr.head}`, '-m', `Merge ${pr.title}`);
  else for (const c of (await git('rev-list', '--reverse', `refs/heads/main..refs/heads/${pr.head}`)).split('\n')) sha = await git('commit-tree', `${c}^{tree}`, '-p', sha, '-m', 'docs(fr): rebased');
  await git('update-ref', 'refs/heads/main', sha);
  Object.assign(pr, { state: 'MERGED', mergeCommit: sha });
}

/** A person closes pull request `n` without a merge. */
async function close(w: World, options: { branch?: 'deleted' } = {}, n = 1) {
  const pr = w.fake.prs[n - 1];
  assert.ok(pr);
  pr.state = 'CLOSED';
  if (options.branch === 'deleted') await w.fake.git.out(['update-ref', '-d', `refs/heads/${pr.head}`], { cwd: w.repo.origin });
}

/** A person changes FR `id` in the pull request on GitHub. */
async function changeOnGitHub(w: World, id: string) {
  const text = withReadyBy(frText({ id }), 'owner').replace('Do the thing.', 'Do the other thing.');
  const branch = `docs/fr-${id}-ready`;
  const git = (...args: string[]) => w.repo.git.out(args, { cwd: w.repo.work });
  await git('fetch', '--quiet', 'origin');
  const tree = join(w.repo.root, `github-${id}`);
  await git('worktree', 'add', '--quiet', '--detach', tree, `origin/${branch}`);
  writeFileSync(join(tree, readyPath(id)), text);
  await w.repo.git.out(['commit', '--quiet', '-am', 'docs(fr): another text'], { cwd: tree });
  await w.repo.git.out(['push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`], { cwd: tree });
  await git('worktree', 'remove', '--force', tree);
  await w.fake.keepHead(1);
}

/** The branch of pull request `n` is deleted on GitHub, as after a merge. */
async function deleteBranch(w: World, n = 1) {
  await w.fake.git.out(['update-ref', '-d', `refs/heads/${w.fake.prs[n - 1]?.head}`], { cwd: w.repo.origin });
}

/** A later commit on the base changes FR `id` in ready/. */
async function changeOnBase(w: World, id: string) {
  const git = (...args: string[]) => w.repo.git.out(args, { cwd: w.repo.root });
  const tree = join(w.repo.root, `later-${id}`);
  await git('clone', '--quiet', w.repo.origin, tree);
  const path = join(tree, readyPath(id));
  writeFileSync(path, readFileSync(path, 'utf8').replace('ready_by: owner', 'ready_by: mona'));
  await w.repo.git.out(['commit', '--quiet', '-am', `docs(fr): ${id} is mona's`], { cwd: tree });
  await w.repo.git.out(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], { cwd: tree });
}

const unreachable: Runner = async () => result('', 1, 'error connecting to api.github.com');

test('R1.1: two drafts leave draft/ once their pull request is open, and egon keeps both byte for byte', async (t) => {
  const w = await world(t);
  const out = await propose(w, '0004', '0005');
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
  assert.equal(w.read(draftPath('0004')), undefined);
  assert.equal(w.read(draftPath('0005')), undefined);
  assert.equal(await w.status(), '');
  assert.equal(copies(w, draftText('0004')).length, 1);
  assert.equal(copies(w, draftText('0005')).length, 1);
  assert.equal(out, 'opened https://github.test/o/r/pull/1: FRs 0004, 0005 to ready; a person merges it, and egon run takes them', 'nothing of drafts put aside');
});

test('R1: a draft the person staged leaves the index too', async (t) => {
  const w = await world(t);
  await w.repo.git.out(['add', '--', draftPath('0004')], { cwd: w.repo.work });
  rmSync(join(w.repo.work, draftPath('0005')));
  await propose(w, '0004');
  assert.equal(await w.status(), '');
  assert.equal(copies(w, draftText('0004')).length, 1);
});

test('R1.2: one of two drafts would not pass: both stay in draft/', async (t) => {
  const w = await world(t);
  const bad = draftText('0005').replace(/## Stop conditions[\s\S]*?## Owner checklist/, '## Owner checklist');
  w.write(draftPath('0005'), bad);
  await assert.rejects(propose(w, '0004', '0005'), Refused);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.equal(w.read(draftPath('0005')), bad);
  assert.deepEqual(copies(w, draftText('0004')), []);
});

test('R1: no pull request could be opened: nothing moves', async (t) => {
  const w = await world(t);
  w.fake.failOn = (args) => args[3] === 'POST' && String(args[4]).endsWith('/pulls');
  await assert.rejects(propose(w, '0004'));
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.deepEqual(copies(w, draftText('0004')), []);
});

test('R1.3: the copy cannot be written: the draft stays, egon says so, the pull request stays open', async (t) => {
  const w = await world(t);
  mkdirSync(w.r.stateDir, { recursive: true });
  // Where the folder of the copies would be, a file.
  writeFileSync(join(w.r.stateDir, 'drafts-aside'), '');
  const out = await propose(w, '0004');
  assert.match(out, /opened https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.match(out, /the draft of FR 0004 stays in this checkout \(docs\/features\/draft\/0004-a-small-feature\.md\): egon could not keep a copy of it/);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.equal(w.fake.prs[0]?.state, 'OPEN');
});

test('R1: a draft that changed since egon ready read it stays, and egon says so', async (t) => {
  const w = await world(t);
  const changed = `${draftText('0004')}\nA thought while GitHub answered.\n`;
  const ctx = w.command(async (command, args, options) => {
    if (args[3] === 'POST' && String(args[4]).endsWith('/pulls')) w.write(draftPath('0004'), changed);
    return w.fake.runner(command, args, options);
  });
  assert.equal(await readyCommand.run(ctx, ['0004']), EXIT.ok);
  assert.match(ctx.captured.stdout.join('\n'), /docs\/features\/draft\/0004-a-small-feature\.md changed since egon ready read it: it stays in this checkout/);
  assert.equal(w.read(draftPath('0004')), changed);
  assert.deepEqual(copies(w, draftText('0004')), []);
  await merge(w);
  assert.match(await syncOut(w), /1 file\(s\) changed here since egon proposed them/);
  assert.equal(w.read(draftPath('0004')), changed, 'the person\'s, also after the merge');
});

test('R1: a draft written while egon takes it out of git\'s index stays as it is now', async (t) => {
  const w = await world(t);
  const changed = `${draftText('0004')}\nSaved at the last moment.\n`;
  const ctx = w.command();
  const run = ctx.git.run.bind(ctx.git);
  ctx.git.run = async (args, options) => {
    const r = await run(args, options);
    if (args[0] === 'update-index' && args[1] === '--force-remove') w.write(draftPath('0004'), changed);
    return r;
  };
  assert.equal(await readyCommand.run(ctx, ['0004']), EXIT.ok);
  assert.equal(w.read(draftPath('0004')), changed);
  assert.match(ctx.captured.stdout.join('\n'), /changed since egon ready read it: it stays in this checkout/);
  assert.deepEqual(copies(w, draftText('0004')), []);
});

test('a draft built in conversation stays in draft/ when egon ready proposes it, so that the hand-over finds it', async (t) => {
  const w = await world(t);
  await startConversation(w.ctx, w.r, w.gh, w.profile, '0004');
  assert.match(await propose(w, '0004'), /the draft in this checkout stays until the pull request is merged/);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.deepEqual(copies(w, draftText('0004')), []);
  assert.equal((await handOverText(w.ctx, w.r, w.profile, '0004')).local, draftPath('0004'));
});

test('R1.4: a draft that depends on another of the same pull request: egon names that pull request, before any check', async (t) => {
  const w = await world(t);
  const dependent = frText({ id: '0004', dependsOn: '["0005"]', append: REVIEW });
  w.write(draftPath('0004'), dependent);
  await propose(w, '0004', '0005');
  await assert.rejects(propose(w, '0004'), (e: unknown) => {
    assert.ok(e instanceof Refused);
    assert.match(e.message, /^FR 0004 is in an open pull request already: https:\/\/github\.test\/o\/r\/pull\/1\nmerge or close it first/);
    return true;
  });
  assert.match(await propose(w, '0005', '0004'), /the PR for FRs 0004, 0005 is open: https:\/\/github\.test\/o\/r\/pull\/1; merge it/);
  assert.equal(w.fake.prs.length, 1);
  assert.equal(copies(w, dependent).length, 1);
});

test('R1.4: again while the pull request is open: egon names it and changes nothing', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  const head = await w.fake.refSha('refs/heads/docs/fr-0004-ready');
  assert.match(await propose(w, '0004'), /the PR for FR 0004 is open: https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.equal(w.fake.prs.length, 1);
  assert.equal(await w.fake.refSha('refs/heads/docs/fr-0004-ready'), head);
  assert.equal(w.read(draftPath('0004')), undefined);
  assert.equal(copies(w, draftText('0004')).length, 1);
});

test('R2.1: merged: egon sync forgets the copy without a word, and draft/ stays empty', async (t) => {
  const w = await world(t);
  rmSync(join(w.repo.work, draftPath('0005')));
  await propose(w, '0004');
  await merge(w);
  const calls = w.fake.calls.length;
  const out = await syncOut(w);
  assert.equal(out, 'this checkout is at origin/main now: 1 commit(s) brought in');
  assert.equal(w.fake.calls.length, calls, 'the base has its text: GitHub is not asked');
  assert.deepEqual(copies(w, draftText('0004')), []);
  assert.equal(w.read(draftPath('0004')), undefined);
  assert.equal(await w.status(), '');
});

test('R2.2: closed without a merge, its branch deleted or not: egon sync brings the draft back and says so', async (t) => {
  for (const options of [{}, { branch: 'deleted' as const }]) {
    const w = await world(t);
    await propose(w, '0004');
    await close(w, options);
    const lines = (await syncOut(w)).split('\n').filter((l) => /0004/.test(l));
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /pull request #1 of FR 0004 was closed without a merge: its draft is back in this checkout \(docs\/features\/draft\/0004-a-small-feature\.md\)/);
    assert.equal(w.read(draftPath('0004')), draftText('0004'));
    assert.deepEqual(copies(w, draftText('0004')), []);
    assert.doesNotMatch(await syncOut(w), /0004|wait in pull requests/, 'an ordinary file from then on');
  }
});

test('R2.2: egon ready and egon doctor --fix bring it back too; egon ready then proposes it anew', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w, { branch: 'deleted' });
  const out = await propose(w, '0004');
  assert.match(out, /pull request #1 of FR 0004 was closed without a merge[\s\S]*opened https:\/\/github\.test\/o\/r\/pull\/2/);
  assert.equal(w.read(draftPath('0004')), undefined, 'aside again');
  await close(w, {}, 2);
  assert.match((await draftChecks(w.command(), w.r, w.profile))[0]?.detail ?? '', /pull request #2 of FR 0004 was closed without a merge/);
  assert.match((await repairRunState(w.command(), w.r)).join('\n'), /^fixed: pull request #2 of FR 0004 was closed without a merge: its draft is back/m);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
});

test('R2.3: closed, and another file lies at the draft\'s path: both stay, and egon names both', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w);
  w.write(draftPath('0004'), 'another text\n');
  const [copy] = copies(w, draftText('0004'));
  assert.ok(copy);
  const out = await syncOut(w);
  assert.ok(out.includes(copy) && out.includes(draftPath('0004')), out);
  assert.equal(w.read(draftPath('0004')), 'another text\n');
  assert.deepEqual(copies(w, draftText('0004')), [copy]);
});

test('R2: egon ended before the copy went: the draft lies in draft/ already, and the copy goes', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w);
  w.write(draftPath('0004'), draftText('0004'));
  assert.match(await syncOut(w), /its draft is back in this checkout/);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.deepEqual(copies(w, draftText('0004')), []);
});

test('R2: egon ended in the middle of putting a draft back, and the person edited it since: the edit is never overwritten', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w);
  const [copy] = copies(w, draftText('0004'));
  assert.ok(copy);
  // As egon leaves it when it ends right after the draft is back: its own name for the same file is still there.
  const leftover = join(w.repo.work, `${copy}.back`);
  writeFileSync(leftover, draftText('0004'));
  linkSync(leftover, join(w.repo.work, draftPath('0004')));
  const edited = `${draftText('0004')}\nA thought after the interruption.\n`;
  w.write(draftPath('0004'), edited);
  const out = await syncOut(w);
  assert.equal(w.read(draftPath('0004')), edited);
  assert.deepEqual(copies(w, draftText('0004')), [copy], 'the copy stays, and nothing is left beside it');
  assert.ok(out.includes(copy) && out.includes(draftPath('0004')), out);
  assert.equal(existsSync(leftover), false);
});

test('R2: the same without an edit: the draft is back, and nothing is left behind', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w);
  const [copy] = copies(w, draftText('0004'));
  const leftover = join(w.repo.work, `${copy}.back`);
  writeFileSync(leftover, draftText('0004'));
  linkSync(leftover, join(w.repo.work, draftPath('0004')));
  assert.match(await syncOut(w), /its draft is back in this checkout/);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.deepEqual(copies(w, draftText('0004')), []);
});

test('R2: a draft that came back is named also where egon ready then refuses', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w);
  const ctx = w.command();
  await assert.rejects(readyCommand.run(ctx, ['0042']), UsageError);
  assert.match(ctx.captured.stdout.join('\n'), /pull request #1 of FR 0004 was closed without a merge: its draft is back/);
});

test('R2: an older draft of a closed pull request does not take the place of a newer one', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w, { branch: 'deleted' });
  // Written anew before egon looked: egon ready proposes this one, and the first stays aside.
  const second = draftText('0004').replace('Do the thing.', 'Do the thing well.');
  w.write(draftPath('0004'), second);
  const later = Object.assign(w.command(), { now: () => new Date('2026-12-02T09:00:00Z') });
  await readyCommand.run(later, ['0004']);
  const [old] = copies(w, draftText('0004'));
  const [current] = copies(w, second);
  assert.ok(old && current);
  const out = await syncOut(w);
  assert.ok(out.includes(old) && out.includes(current), out);
  assert.equal(w.read(draftPath('0004')), undefined);
  await back(w, '0004');
  assert.equal(w.read(draftPath('0004')), second);
});

/** Draft 0004 proposed as pull request #1, closed, written anew and proposed as #2. */
async function proposedTwice(w: World) {
  await propose(w, '0004');
  await close(w, { branch: 'deleted' });
  const second = draftText('0004').replace('Do the thing.', 'Do the thing well.');
  w.write(draftPath('0004'), second);
  await readyCommand.run(Object.assign(w.command(), { now: () => new Date('2026-12-02T09:00:00Z') }), ['0004']);
  const [old] = copies(w, draftText('0004'));
  assert.ok(old);
  return { old, second };
}

test('R2: the newer draft of an FR was merged: the older one stays aside and is named, at every egon sync', async (t) => {
  const w = await world(t);
  const { old, second } = await proposedTwice(w);
  await merge(w, 2);
  // At the second look the newer copy is gone already.
  for (const look of [1, 2]) {
    const out = await syncOut(w);
    assert.ok(out.includes(old), `look ${look}: ${out}`);
    assert.match(out, /pull request #1 of FR 0004 was closed without a merge, and origin\/main has had FR 0004 from elsewhere since/);
    assert.equal(w.read(draftPath('0004')), undefined);
    assert.deepEqual(copies(w, draftText('0004')), [old]);
    assert.deepEqual(copies(w, second), []);
  }
  const [check] = await draftChecks(w.command(), w.r, w.profile);
  assert.ok(check?.detail.includes(old), 'doctor says the same');
  // It is the person's all the same.
  await back(w, '0004');
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
});

test('R2: the same where the newer draft lay in the checkout until its merge', async (t) => {
  const w = await world(t);
  const { old } = await proposedTwice(w);
  await back(w, '0004');
  await merge(w, 2);
  assert.ok((await syncOut(w)).includes(old));
  assert.equal(w.read(draftPath('0004')), undefined);
  assert.deepEqual(copies(w, draftText('0004')), [old]);
});

test('R2: the same after egon run forgot the newer copy, and took the FR out of ready/', async (t) => {
  const w = await makeWorld(t, { profile: profileText(VERIFY), frs: {} });
  const { profile } = await loadBaseProfile(w.ctx, w.r);
  const gh = new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined);
  w.repo.write({ [draftPath('0002')]: draftText('0002') });
  await ready(w.ctx, w.r, profile, gh, '0002');
  const [old] = readAside(w.r);
  Object.assign(w.fake.prs[0] ?? {}, { state: 'CLOSED' });
  w.clock.t += 60_000;
  w.repo.write({ [draftPath('0002')]: draftText('0002').replace('Do the thing.', 'Do the thing well.') });
  await ready(w.ctx, w.r, profile, gh, '0002');
  assert.equal(readAside(w.r).length, 2);
  await w.fake.git.out(['update-ref', 'refs/heads/main', `refs/heads/${w.fake.prs[1]?.head}`], { cwd: w.repo.origin });
  await w.run();
  assert.deepEqual(readAside(w.r), [old], 'the newer one is forgotten');
  const { lines } = await settleAside(w.ctx, w.r, profile, async () => gh);
  assert.deepEqual(lines.map((l) => l.back), [false]);
  assert.match(lines[0]?.line ?? '', /origin\/main has had FR 0002 from elsewhere since/);
  assert.equal(existsSync(join(w.repo.work, draftPath('0002'))), false);
  assert.deepEqual(readAside(w.r), [old]);
});

test('R2.3: closed, and the person wrote the FR anew under another title: the old draft stays aside, and egon ready proposes the new one', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w, { branch: 'deleted' });
  const renamed = 'docs/features/draft/0004-a-new-title.md';
  const text = draftText('0004').replace('Do the thing.', 'Do the new thing.');
  w.write(renamed, text);
  const [old] = copies(w, draftText('0004'));
  assert.ok(old);
  const later = Object.assign(w.command(), { now: () => new Date('2026-12-02T09:00:00Z') });
  await readyCommand.run(later, ['0004']);
  const out = later.captured.stdout.join('\n');
  assert.ok(out.includes(old) && out.includes(renamed), out);
  const carried = await w.fake.git.out(['show', `refs/heads/${w.fake.prs[1]?.head}:docs/features/ready/0004-a-new-title.md`], { cwd: w.repo.origin });
  assert.match(carried, /Do the new thing\./);
  assert.equal(w.read(renamed), undefined);
  // And with the new one aside, the old does not come into draft/ either.
  await syncOut(w);
  assert.equal(w.read(draftPath('0004')), undefined);
  assert.deepEqual(copies(w, draftText('0004')), [old]);
});

test('egon ready refuses two drafts with one ID and names both, never choosing one', async (t) => {
  const w = await world(t);
  const other = 'docs/features/draft/0004-a-new-title.md';
  w.write(other, draftText('0004'));
  await assert.rejects(propose(w, '0004'), (e: unknown) => e instanceof Refused && e.message.includes(other) && e.message.includes(draftPath('0004')));
  assert.equal(w.fake.prs.length, 0);
});

test('R2: egon run forgets the copy of a merged draft too', async (t) => {
  const w = await makeWorld(t, { profile: profileText(VERIFY), frs: {} });
  w.repo.write({ [draftPath('0002')]: draftText('0002') });
  const { profile } = await loadBaseProfile(w.ctx, w.r);
  await ready(w.ctx, w.r, profile, new GitHub(w.ctx, { owner: 'o', name: 'r' }, async () => undefined), '0002');
  assert.equal(readAside(w.r).length, 1);
  await w.fake.git.out(['update-ref', 'refs/heads/main', 'refs/heads/docs/fr-0002-ready'], { cwd: w.repo.origin });
  await w.run();
  assert.deepEqual(readAside(w.r), []);
  assert.equal(existsSync(join(w.repo.work, draftPath('0002'))), false);
});

test('R2.4: merged with another text: nothing comes into draft/, the copy stays, egon sync and doctor name it', async (t) => {
  const w = await world(t);
  rmSync(join(w.repo.work, draftPath('0005')));
  await propose(w, '0004');
  await changeOnGitHub(w, '0004');
  await merge(w);
  const [copy] = copies(w, draftText('0004'));
  assert.ok(copy);
  const out = await syncOut(w);
  assert.match(out, /pull request #1 of FR 0004 was merged with another text/);
  assert.ok(out.includes(copy), out);
  assert.match(out, /1 commit\(s\) brought in/);
  assert.equal(w.read(draftPath('0004')), undefined);
  assert.deepEqual(copies(w, draftText('0004')), [copy]);
  assert.equal(await w.status(), '');
  // R7: doctor names it as well, and --fix does not call it fixed.
  const checks = await draftChecks(w.command(), w.r, w.profile);
  assert.deepEqual(checks.map((c) => c.level), ['warn']);
  assert.ok(checks[0]?.detail.includes(copy));
  assert.match((await repairRunState(w.command(), w.r)).join('\n'), /^not fixed: pull request #1 of FR 0004 was merged with another text/m);
});

for (const how of ['merge commit', 'rebase'] as const) {
  test(`R2.4: merged with another text by a ${how}, whose commits had egon's text in between: the copy stays and is named`, async (t) => {
    const w = await world(t);
    await propose(w, '0004');
    await changeOnGitHub(w, '0004');
    await mergeCommits(w, how);
    const [copy] = copies(w, draftText('0004'));
    assert.ok(copy);
    const out = await syncOut(w);
    assert.match(out, /pull request #1 of FR 0004 was merged with another text/);
    assert.ok(out.includes(copy), out);
    assert.deepEqual(copies(w, draftText('0004')), [copy]);
    assert.equal(w.read(draftPath('0004')), undefined);
  });

  test(`R3: a draft back in the checkout stays when a ${how} brought another text`, async (t) => {
    const w = await world(t);
    await propose(w, '0004');
    await back(w, '0004');
    await changeOnGitHub(w, '0004');
    await mergeCommits(w, how);
    await syncOut(w);
    assert.equal(w.read(draftPath('0004')), draftText('0004'));
  });

  test(`R2.1: merged as proposed by a ${how}: forgotten without a word, GitHub not asked`, async (t) => {
    const w = await world(t);
    await propose(w, '0004');
    await mergeCommits(w, how);
    const calls = w.fake.calls.length;
    assert.doesNotMatch(await syncOut(w), /0004/);
    assert.equal(w.fake.calls.length, calls);
    assert.deepEqual(copies(w, draftText('0004')), []);
  });
}

test('R2.1: merged as proposed, and changed in ready/ by a later commit: GitHub says what the merge brought, and the copy goes', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await merge(w);
  const git = (...args: string[]) => w.repo.git.out(args, { cwd: w.repo.work });
  await git('pull', '--quiet', 'origin', 'main');
  w.write(readyPath('0004'), (w.read(readyPath('0004')) ?? '').replace('Do the thing.', 'Do the thing, later.'));
  await git('commit', '--quiet', '-am', 'docs(fr): 0004 clearer');
  await w.repo.push();
  assert.doesNotMatch(await syncOut(w), /FR 0004/);
  assert.deepEqual(copies(w, draftText('0004')), []);
});

test('R2: merged after this checkout last fetched is no merge with another text', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await merge(w);
  // doctor --fix does not fetch by itself: origin/main here is the one before the merge.
  assert.doesNotMatch((await repairRunState(w.command(), w.r)).join('\n'), /0004/);
  assert.deepEqual(copies(w, draftText('0004')), []);
});

test('R2.5: GitHub cannot be asked: egon sync follows the base, ends with 0, and says that the draft stays aside', async (t) => {
  const w = await world(t);
  await propose(w, '0004', '0005');
  await w.fake.git.out(['update-ref', 'refs/heads/main', await w.fake.git.out(['-c', 'user.name=o', '-c', 'user.email=o@example.invalid', 'commit-tree', 'refs/heads/main^{tree}', '-p', 'refs/heads/main', '-m', 'docs: x'], { cwd: w.repo.origin })], { cwd: w.repo.origin });
  let asked = 0;
  const out = await syncOut(w, async (...call) => {
    asked += 1;
    return unreachable(...call);
  });
  assert.match(out, /this checkout is at origin\/main now: 1 commit\(s\) brought in/);
  for (const id of ['0004', '0005']) {
    const [copy] = copies(w, draftText(id));
    assert.ok(copy);
    assert.ok(out.split('\n').some((l) => l.includes(`the draft of FR ${id} stays aside`) && l.includes(copy)), out);
  }
  assert.equal(asked, 1, 'a GitHub out of reach is not asked once per draft');
});

test('R2: the text the base had before the pull request is no merge of it', async (t) => {
  const w = await world(t);
  // The FR was in ready/ with exactly this text once, was blocked, and left the base.
  w.write(readyPath('0004'), withReadyBy(frText({ id: '0004' }).trimEnd() + '\n', 'owner'));
  const git = (...args: string[]) => w.repo.git.out(args, { cwd: w.repo.work });
  await git('add', '--', readyPath('0004'));
  await git('commit', '--quiet', '-m', 'docs(fr): 0004 to ready');
  await git('rm', '--quiet', '--', readyPath('0004'));
  await git('commit', '--quiet', '-m', 'docs(fr): 0004 gone');
  await w.repo.push();
  w.write(draftPath('0004'), frText({ id: '0004', append: REVIEW }));
  await propose(w, '0004');
  await syncOut(w);
  assert.equal(copies(w, frText({ id: '0004', append: REVIEW })).length, 1, 'its pull request is open');
  await back(w, '0004');
  await propose(w, '0004');
  await syncOut(w);
  assert.equal(w.read(draftPath('0004')), frText({ id: '0004', append: REVIEW }), 'and once back, it stays');
});

test('R3.1: egon ready --back with an open pull request: the draft is back, and egon says to close it first', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  const before = JSON.stringify(w.fake.prs);
  const head = await w.fake.refSha('refs/heads/docs/fr-0004-ready');
  const out = await back(w, '0004');
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.match(out, /the draft of FR 0004 is back in this checkout \(docs\/features\/draft\/0004-a-small-feature\.md\)/);
  assert.match(out, /https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.match(out, /a change to the draft is not in it[\s\S]*close it[\s\S]*egon ready 0004/);
  assert.equal(JSON.stringify(w.fake.prs), before);
  assert.equal(await w.fake.refSha('refs/heads/docs/fr-0004-ready'), head);
  assert.deepEqual(copies(w, draftText('0004')), []);
  // An ordinary file: not put aside again, and gone once the base has its text.
  await propose(w, '0004');
  assert.match(await syncOut(w), /1 file\(s\) of this checkout wait in pull requests egon opened/);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  await merge(w);
  await syncOut(w);
  assert.equal(w.read(draftPath('0004')), undefined);
});

test('R3: --back after a close, and with GitHub out of reach', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await close(w);
  assert.doesNotMatch(await back(w, '0004'), /close it/);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.doesNotMatch(await syncOut(w), /wait in pull requests/);

  await propose(w, '0005');
  const out = await back(w, '0005', unreachable);
  assert.equal(w.read(draftPath('0005')), draftText('0005'));
  assert.match(out, /https:\/\/github\.test\/o\/r\/pull\/2/);
});

test('R3: --back brings the draft back also when git cannot reach origin', async (t) => {
  const w = await world(t);
  await propose(w, '0004', '0005');
  await w.repo.git.out(['remote', 'set-url', 'origin', join(w.repo.root, 'gone.git')], { cwd: w.repo.work });
  const out = await back(w, '0004', unreachable);
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
  assert.match(out, /GitHub does not say whether its pull request https:\/\/github\.test\/o\/r\/pull\/1 is still open/);
  assert.deepEqual(copies(w, draftText('0004')), []);
  // GitHub's API may answer all the same.
  assert.match(await back(w, '0005'), /its pull request is open: https:\/\/github\.test\/o\/r\/pull\/1/);
  assert.equal(w.read(draftPath('0005')), draftText('0005'));
  await assert.rejects(back(w, '0009', unreachable), /no draft of FR 0009 is aside/);
});

test('R3: --back brings the draft back also when this release cannot read the profile on the base', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  w.repo.write({ '.claude/egon.md': profileText('something_newer: true') });
  await w.repo.git.out(['commit', '--quiet', '-am', 'docs: a newer profile'], { cwd: w.repo.work });
  await w.repo.push();
  await back(w, '0004');
  assert.equal(w.read(draftPath('0004')), draftText('0004'));
});

test('R3.2: nothing aside for that ID, or a file at its path: refused, and says why', async (t) => {
  const w = await world(t);
  await assert.rejects(back(w, '0009'), (e: unknown) => e instanceof Refused && /no draft of FR 0009 is aside/.test(e.message));
  await propose(w, '0004');
  w.write(draftPath('0004'), 'another text\n');
  const [copy] = copies(w, draftText('0004'));
  await assert.rejects(back(w, '0004'), (e: unknown) => e instanceof Refused && e.message.includes(draftPath('0004')) && e.message.includes(copy ?? '?'));
  assert.equal(w.read(draftPath('0004')), 'another text\n');
  assert.equal(copies(w, draftText('0004')).length, 1);
  await assert.rejects(readyCommand.run(w.command(), ['--back', '0004', '0005']), UsageError);
});

for (const branch of ['kept', 'deleted'] as const) {
  test(`R3.3: brought back unchanged, merged as proposed, then changed in ready/ on the base, the branch ${branch}: egon sync removes the draft`, async (t) => {
    const w = await world(t);
    rmSync(join(w.repo.work, draftPath('0005')));
    await propose(w, '0004');
    await back(w, '0004');
    await merge(w);
    await changeOnBase(w, '0004');
    if (branch === 'deleted') await deleteBranch(w);
    const out = await syncOut(w);
    assert.match(out, /removed the draft of FR 0004 from this checkout/);
    assert.doesNotMatch(out, /wait in pull requests|whose branch is gone|changed here since/);
    assert.equal(w.read(draftPath('0004')), undefined);
    assert.match(w.read(readyPath('0004')) ?? '', /ready_by: mona/);
    assert.deepEqual(await draftChecks(w.command(), w.r, w.profile), []);
    assert.equal(await w.status(), '');
    assert.equal(await w.repo.git.out(['for-each-ref', 'refs/egon/'], { cwd: w.repo.work }), '', 'no ref left behind');
  });

  test(`R3: brought back, then merged with another text by a rebase, the branch ${branch}: the draft stays`, async (t) => {
    const w = await world(t);
    await propose(w, '0004');
    await back(w, '0004');
    await changeOnGitHub(w, '0004');
    await mergeCommits(w, 'rebase');
    if (branch === 'deleted') await deleteBranch(w);
    assert.doesNotMatch(await syncOut(w), /removed the draft/);
    assert.equal(w.read(draftPath('0004')), draftText('0004'));
  });
}

test('R3.3: egon doctor alone says that the base has the draft, never that it does not', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await back(w, '0004');
  await merge(w);
  await changeOnBase(w, '0004');
  await deleteBranch(w);
  await w.repo.git.out(['fetch', '--quiet', '--prune', 'origin'], { cwd: w.repo.work });
  const details = (await draftChecks(w.command(), w.r, w.profile)).map((c) => c.detail);
  assert.equal(details.length, 1);
  assert.match(details[0] ?? '', /the draft of FR 0004 is still in this checkout .* its pull request put it on main/);
});

const NOT_CARRIED_0005 = /docs\/features\/draft\/0005-a-small-feature\.md in this checkout is not what the open pull request carries: the change is not in it/;

test('R3.4: one aside, the other brought back and changed: egon ready names the pull request and the file that is not in it', async (t) => {
  // A changed text that would pass in ready/, and one that would not even be read.
  for (const changed of [draftText('0005').replace('Do the thing.', 'Do the thing well.'), 'half a thought\n']) {
    const w = await world(t);
    await propose(w, '0004', '0005');
    await back(w, '0005');
    assert.doesNotMatch(await propose(w, '0004', '0005'), /is not what/, 'unchanged, it is what the pull request carries');
    w.write(draftPath('0005'), changed);
    const head = await w.fake.refSha('refs/heads/docs/frs-0004-0005-ready');
    const out = await propose(w, '0004', '0005');
    assert.match(out, /the PR for FRs 0004, 0005 is open: https:\/\/github\.test\/o\/r\/pull\/1/);
    assert.match(out, NOT_CARRIED_0005);
    assert.doesNotMatch(out, /0004-a-small-feature\.md in this checkout/);
    assert.equal(w.fake.prs.length, 1);
    assert.equal(await w.fake.refSha('refs/heads/docs/frs-0004-0005-ready'), head);
    assert.equal(w.read(draftPath('0005')), changed);
    assert.equal(w.read(draftPath('0004')), undefined);
    assert.equal(copies(w, draftText('0004')).length, 1);
  }
});

test('R3: where egon ready refuses because of an open pull request, it says too which file is not in it', async (t) => {
  const w = await world(t);
  w.write(draftPath('0006'), draftText('0006'));
  await propose(w, '0004', '0005');
  await back(w, '0005');
  w.write(draftPath('0005'), draftText('0005').replace('Do the thing.', 'Do the thing well.'));
  // By itself, with the one aside and one more, and with one that is in no pull request.
  for (const ids of [['0005'], ['0004', '0005', '0006'], ['0005', '0006']]) {
    await assert.rejects(propose(w, ...ids), (e: unknown) => e instanceof Refused && /pull\/1/.test(e.message) && NOT_CARRIED_0005.test(e.message), ids.join());
  }
  assert.equal(w.fake.prs.length, 1);
});

/** The base has FR 0004 in blocked/; the person moved it to draft/ in the checkout and corrected it there. */
async function correctedBlocked(w: World): Promise<string> {
  const blocked = 'docs/features/blocked/0004-a-small-feature.md';
  w.write(blocked, frText({ id: '0004', append: '\n## Blocked\n\nStop condition 7.\n' }));
  await w.repo.git.out(['add', '--', blocked], { cwd: w.repo.work });
  await w.repo.git.out(['commit', '--quiet', '-m', 'chore(fr): block 0004'], { cwd: w.repo.work });
  await w.repo.push();
  rmSync(join(w.repo.work, blocked));
  const corrected = draftText('0004').replace('Do the thing.', 'Do the thing well.');
  w.write(draftPath('0004'), corrected);
  return corrected;
}

test('R2: GitHub does not say what became of the pull request: egon ready never proposes the text the draft put aside corrects', async (t) => {
  const w = await world(t);
  const corrected = await correctedBlocked(w);
  await propose(w, '0004');
  await propose(w, '0005');
  await close(w, { branch: 'deleted' });
  await close(w, { branch: 'deleted' }, 2);
  // Only the question what became of them fails; everything else of GitHub answers.
  const silent: Runner = async (command, args, options) => (/\/pulls\/[0-9]+$/.test(String(args[4])) ? unreachable(command, args, options) : w.fake.runner(command, args, options));
  // 0004 is in blocked/ on the base, 0005 nowhere but aside; alone, and together with another.
  w.write(draftPath('0006'), draftText('0006'));
  for (const [ids, named] of [[['0004'], '0004'], [['0005'], '0005'], [['0004', '0006'], '0004']] as const) {
    await assert.rejects(readyCommand.run(w.command(silent), [...ids]), (e: unknown) => e instanceof Refused && e.message.includes(`egon ready --back ${named}`), ids.join());
  }
  assert.equal(w.fake.prs.length, 2);
  assert.equal(copies(w, corrected).length, 1);
  assert.equal(w.read(draftPath('0006')), draftText('0006'));
  // Once GitHub answers, the corrected text is what is proposed.
  await propose(w, '0004');
  assert.match(await w.fake.git.out(['show', `refs/heads/${w.fake.prs[2]?.head}:${readyPath('0004')}`], { cwd: w.repo.origin }), /Do the thing well\./);
});

/** Drafts 0004 and 0005 brought back and merged as proposed, 0005 changed on the base since: git asks origin how its pull request ended. */
async function bothBackAndMerged(t: TestContext, meanwhile: (w: World) => void) {
  const w = await world(t);
  await propose(w, '0004', '0005');
  await back(w, '0004');
  await back(w, '0005');
  await merge(w);
  await changeOnBase(w, '0005');
  const ctx = w.command();
  const run = ctx.git.run.bind(ctx.git);
  let asked = 0;
  ctx.git.run = async (args, options) => {
    if (args[0] === 'fetch' && args.some((a) => a.includes('refs/pull/'))) {
      asked += 1;
      if (asked === 1) meanwhile(w);
    }
    return run(args, options);
  };
  assert.equal(await sync.run(ctx, []), EXIT.ok);
  assert.ok(asked > 0, 'git asked origin');
  return { w, out: ctx.captured.stdout.join('\n') };
}

test('R5: a draft saved while egon sync settles another stays as it is now', async (t) => {
  const changed = `${draftText('0004')}\nSaved while git fetched.\n`;
  const { w, out } = await bothBackAndMerged(t, (x) => x.write(draftPath('0004'), changed));
  assert.equal(w.read(draftPath('0004')), changed);
  assert.equal(w.read(draftPath('0005')), undefined);
  assert.doesNotMatch(out, /removed the draft of FR 0004/);
  assert.match(out, /1 file\(s\) changed here since egon proposed them/);
});

test('R5: what another command remembers while egon sync settles is not forgotten', async (t) => {
  const { w } = await bothBackAndMerged(t, (x) => {
    x.write(SPEC, spec('Titles become slugs in links.'));
    rememberProposedSpec(x.r, new Date(), { capability: 'slugs', path: SPEC, bytes: readFileSync(join(x.repo.work, SPEC)), branch: 'docs/specs-slugs' });
  });
  assert.deepEqual(readMovedDrafts(w.r).map((d) => d.path), [SPEC]);
});

test('R4.1: egon id counts a draft put aside whose branch is gone', async (t) => {
  const w = await world(t);
  w.write(draftPath('0055'), draftText('0055'));
  w.write(draftPath('0056'), draftText('0056'));
  await propose(w, '0056');
  await close(w, { branch: 'deleted' });
  assert.equal(w.read(draftPath('0056')), undefined, 'aside: no file of the checkout has the ID');
  assert.equal(await nextId(w.ctx, w.r, w.profile), '0057');
});

test('R4.2: egon implement start of a draft put aside is refused, reserves nothing, and names the way on', async (t) => {
  const w = await world(t);
  w.write(draftPath('0056'), draftText('0056'));
  await propose(w, '0056');
  await assert.rejects(startConversation(w.ctx, w.r, w.gh, w.profile, '0056'), (e: unknown) => {
    assert.ok(e instanceof Refused);
    assert.match(e.message, /https:\/\/github\.test\/o\/r\/pull\/1/);
    assert.ok(e.turn?.steps.some((s) => s.copy?.includes('egon ready --back 0056')));
    return true;
  });
  assert.equal(await w.fake.refSha('refs/heads/fr/0056'), undefined);
});

test('R4.3: egon implement start of a blocked FR whose corrected draft is aside is refused, never built from the old text', async (t) => {
  const w = await world(t);
  const blocked = 'docs/features/blocked/0004-a-small-feature.md';
  w.write(blocked, frText({ id: '0004', append: '\n## Blocked\n\nStop condition 7.\n' }));
  const git = (...args: string[]) => w.repo.git.out(args, { cwd: w.repo.work });
  await git('add', '--', blocked);
  await git('commit', '--quiet', '-m', 'chore(fr): block 0004');
  await w.repo.push();
  // Moved to draft/ in the checkout, and corrected there.
  rmSync(join(w.repo.work, blocked));
  const corrected = draftText('0004').replace('Do the thing.', 'Do the thing well.');
  w.write(draftPath('0004'), corrected);
  await propose(w, '0004');
  assert.equal(copies(w, corrected).length, 1);
  const refused = (e: unknown) => {
    assert.ok(e instanceof Refused);
    assert.match(e.message, /https:\/\/github\.test\/o\/r\/pull\/1/);
    assert.ok(e.turn?.steps.some((s) => s.copy?.includes('egon ready --back 0004')));
    return true;
  };
  await assert.rejects(startConversation(w.ctx, w.r, w.gh, w.profile, '0004'), refused);
  // Also with the committed file in blocked/ again: it is not a changed text.
  await git('checkout', '--', blocked);
  await assert.rejects(startConversation(w.ctx, w.r, w.gh, w.profile, '0004'), refused);
  assert.equal(await w.fake.refSha('refs/heads/fr/0004'), undefined);
  // Back in the checkout, the corrected text is what is built, also beside the committed file in blocked/.
  await back(w, '0004');
  assert.match((await handOverText(w.ctx, w.r, w.profile, '0004')).text.toString(), /Do the thing well\./);
});

test('R4: once the FR reached ready/, a copy that is still aside does not keep it from being built', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  await merge(w);
  await w.repo.git.out(['fetch', '--quiet', 'origin'], { cwd: w.repo.work });
  assert.equal((await handOverText(w.ctx, w.r, w.profile, '0004')).path, readyPath('0004'));
});

test('R6.2: the only pull request that waits is that of a draft put aside: egon sync says nothing of it', async (t) => {
  const w = await world(t);
  await propose(w, '0004');
  assert.equal(await syncOut(w), 'this checkout is at origin/main');
});

// R5.1 is the first test of sync.test.ts.

const SPEC = 'docs/specs/slugs/spec.md';
const spec = (purpose: string) => `# Slugs\n\n## Purpose\n\n${purpose}\n\n## Requirements\n\n### Requirement: A slug\n\nThe slug is lower case.\n\n#### Scenario: Upper case\n\n- **WHEN** the title is \`A\`\n- **THEN** the slug is \`a\`\n`;

test('R6.1: a spec whose pull request is open waits; R5.2: changed since and merged, it stays the person\'s', async (t) => {
  const w = await world(t);
  w.write(SPEC, spec('Titles become slugs in links.'));
  assert.equal(await specsCommand.run(w.command(), ['slugs']), EXIT.ok);
  assert.match(await syncOut(w), /1 file\(s\) of this checkout wait in pull requests egon opened; they stay until those are merged/);
  assert.equal(w.read(SPEC), spec('Titles become slugs in links.'));
  w.write(SPEC, spec('Titles become slugs in links and in file names.'));
  await merge(w);
  assert.match(await syncOut(w), /1 file\(s\) changed here since egon proposed them; they are yours, and egon doctor names them/);
  assert.equal(w.read(SPEC), spec('Titles become slugs in links and in file names.'));
});
