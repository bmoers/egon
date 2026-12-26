// Blocking an FR (ADR-005 §2.2): a pull request of its own from origin/<base> that moves the FR
// from ready/ to blocked/ under the same name and appends `## Blocked` with the reason, the
// evidence and what it takes to continue; nothing else (ADR-005 §2.2). An open code PR is
// closed with the reason as a comment (its commits stay reachable); the reservation fr/<id>
// is deleted on origin; the local branch stays as fr/<id>-blocked-<n> until a person deletes it.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentOf } from '../agent.ts';
import type { Ctx } from '../context.ts';
import { errorText, Failure } from '../errors.ts';
import { SECTION, type Fr } from '../fr.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, type Repo } from '../repo.ts';
import { dropOwnBranch } from '../reservation.ts';
import { appendEvent } from '../runstate.ts';
import { frStateDir, readFrState, stateDirOf, stateModes, updateFrState } from '../state.ts';
import { blockingStop } from '../stops.ts';
import { removeWork, workPath } from '../work.ts';
import { removeWorktree } from '../worktree.ts';
import { appendSection, moveFile, quote, stageExact } from './files.ts';
import { blockedPath } from './gate.ts';
import type { PrRef } from './publish.ts';

export interface BlockReason {
  /** 1 to 12 (not 9), or fr-<n>. */
  readonly condition: string;
  /** What the session saw, in its words; quoted in the FR. */
  readonly evidence: string;
  /** What it takes to continue. */
  readonly needed: string;
}

export interface BlockResult {
  readonly pr: PrRef;
  /** Head of the blocking PR. */
  readonly sha: string;
  readonly branch: string;
  /** Local branch the FR's work stays on, if there was one. */
  readonly keptBranch?: string;
}

export function blockedSection(reason: BlockReason): string {
  return [
    `## ${SECTION.blocked}`,
    '',
    `Stop condition ${reason.condition}: ${blockingStop(reason.condition)}.`,
    '',
    'Evidence:',
    '',
    quote(reason.evidence),
    '',
    'To continue:',
    '',
    quote(reason.needed),
    '',
  ].join('\n');
}

/**
 * The FR's own work when egon lets it go: its worktree and the agent's clone go when clean (else
 * they stay, as an event), and the local branch fr/<id> stays as fr/<id>-blocked-<n>, whose
 * commits may exist nowhere else. Returns that name, when there was a branch.
 */
export async function keepWork(ctx: Ctx, repo: Repo, id: string, worktreePath?: string): Promise<string | undefined> {
  const worktree = worktreePath ?? join(repo.worktreesDir, id);
  // The PR is closed by now: a folder that cannot go stays, like a worktree with changes, and
  // the move to blocked/ goes on.
  try {
    const left = await removeWorktree(ctx, repo, worktree);
    if (left.length > 0) appendEvent(repo, ctx.now(), { event: 'worktree-kept', fr: id, detail: `${worktree}: ${left.slice(0, 10).join(', ')}` });
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    appendEvent(repo, ctx.now(), { event: 'worktree-kept', fr: id, detail: errorText(error) });
  }
  // The agent's clone likewise; what the session left uncommitted stays there for a person.
  const work = workPath(agentOf(ctx, repo), id);
  try {
    const left = await removeWork(ctx, agentOf(ctx, repo), work);
    if (left.length > 0) appendEvent(repo, ctx.now(), { event: 'clone-kept', fr: id, detail: `${work}: ${left.slice(0, 10).join(', ')}` });
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    appendEvent(repo, ctx.now(), { event: 'clone-kept', fr: id, detail: errorText(error) });
  }
  if (!(await ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/fr/${id}`], { cwd: repo.main }))) return undefined;
  const kept = `fr/${id}-blocked-${await nextBlockedNumber(ctx, repo, id)}`;
  await ctx.git.out(['branch', '-m', `fr/${id}`, kept], { cwd: existsSync(worktree) ? worktree : repo.main });
  return kept;
}

/** The next free number n for fr/<id>-blocked-<n>. */
async function nextBlockedNumber(ctx: Ctx, repo: Repo, id: string): Promise<number> {
  const out = await ctx.git.out(['for-each-ref', '--format=%(refname:short)', `refs/heads/fr/${id}-blocked-*`], { cwd: repo.main });
  const used = out.split('\n').map((b) => Number(/-blocked-([0-9]+)$/.exec(b)?.[1] ?? 0));
  return Math.max(0, ...used) + 1;
}

export async function block(ctx: Ctx, repo: Repo, gh: GitHub, profile: Profile, fr: Fr, reason: BlockReason): Promise<BlockResult> {
  const id = fr.id;
  const section = blockedSection(reason); // refuses unknown conditions before anything changes
  const state = readFrState(repo, id);
  const now = ctx.now();

  if (state?.pr) {
    await gh.call('POST', gh.path(`issues/${state.pr.number}/comments`), { body: `Blocked.\n\n${section}` }, [201]);
    await gh.call('PATCH', gh.path(`pulls/${state.pr.number}`), { state: 'closed' });
  }
  // fr/<id> stays on origin: until the blocking PR is merged the FR lies in ready/, and the
  // reservation is all that keeps another instance from taking it (ADR-013 §2.7). finishBlock
  // removes it.

  // The FR's own work: the worktree goes when clean, the branch stays under another name.
  const keptBranch = await keepWork(ctx, repo, id, state?.worktree);

  // The blocking PR, from the base.
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const branch = `fr/${id}-block`;
  const blockTree = join(repo.worktreesDir, `${id}-block`);
  if (existsSync(blockTree)) throw new Failure(`the worktree ${blockTree} already exists`);
  await ctx.git.out(['worktree', 'add', '--quiet', '-B', branch, blockTree, `origin/${profile.base}`], { cwd: repo.main });
  const target = blockedPath(fr, profile);
  await moveFile(ctx, blockTree, fr.path, target);
  await stageExact(ctx, blockTree, target, appendSection(fr.bytes, section));
  await ctx.git.out(['commit', '--quiet', '--no-verify', '-m', `chore(fr): block ${id}`], { cwd: blockTree });
  const sha = await ctx.git.out(['rev-parse', 'HEAD'], { cwd: blockTree });
  // Never a force push: a leftover branch of that name on origin is for a person to look at.
  const pushed = await ctx.git.run(['push', '--quiet', '--no-follow-tags', 'origin', `HEAD:refs/heads/${branch}`], {
    cwd: blockTree,
    env: await gh.gitEnv(),
    timeoutMs: 300_000,
  });
  if (pushed.code !== 0) throw new Failure(`push of ${branch} failed: ${pushed.stderr.trim()}`);
  const created = await gh.call<{ number: number; html_url: string }>(
    'POST',
    gh.path('pulls'),
    { title: `chore(fr): block ${id}`, head: branch, base: profile.base, body: section },
    [201],
  );
  const pr = { number: created.number, url: created.html_url };

  if (state) {
    updateFrState(
      repo,
      id,
      // What the FR's own PR needed goes with it; the blocking PR gets its own once a run has
      // looked at it (FR 0053). Dropped here, for an FR that is blocked again too.
      ({ needs: _before, ...s }) => ({
        ...s,
        status: 'blocked',
        failure: { at: now.toISOString(), message: `stop condition ${reason.condition}` },
        stop: { condition: reason.condition, needed: reason.needed, pr },
      }),
      now,
    );
  }
  writeBlockState(repo, id, { pr, sha, branch, worktree: blockTree, condition: reason.condition, ...(keptBranch ? { keptBranch } : {}) });
  appendEvent(repo, now, { event: 'blocked', fr: id, detail: `stop condition ${reason.condition}; ${pr.url}` });
  return { pr, sha, branch, ...(keptBranch ? { keptBranch } : {}) };
}

/** What the core needs to merge and clean up the blocking PR; next to the FR's state. */
export interface BlockState {
  readonly pr: PrRef;
  readonly sha: string;
  readonly branch: string;
  readonly worktree: string;
  readonly condition: string;
  readonly keptBranch?: string;
}


export function writeBlockState(repo: Repo, id: string, block: BlockState): void {
  const dir = frStateDir(repo, id);
  stateDirOf(repo, dir);
  writeFileSync(join(dir, 'block.json'), `${JSON.stringify(block, null, 2)}\n`, { mode: stateModes(repo).file });
}

export function readBlockState(repo: Repo, id: string): BlockState | undefined {
  try {
    return JSON.parse(readFileSync(join(frStateDir(repo, id), 'block.json'), 'utf8')) as BlockState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Failure(`block state of FR ${id} cannot be read: ${(error as Error).message}`);
  }
}

/**
 * After the blocking PR is merged: remove its worktree and branches and the FR's reservation
 * on origin, and move the FR's run state aside, so that the FR starts afresh when a person moves it back to ready/ (ADR-005 §2.2).
 */
export async function finishBlock(ctx: Ctx, repo: Repo, gh: GitHub, id: string): Promise<void> {
  const b = readBlockState(repo, id);
  if (!b) throw new Failure(`FR ${id} has no blocking PR in the run state`);
  await dropBlockBranch(ctx, repo, gh, b);
  // The FR is in blocked/ now: its reservation goes, while it is this instance's own; one
  // someone else made since stays (ADR-013 §2.7). A block of an earlier release deleted the
  // branch at once, and there is nothing left to remove.
  if (!(await dropOwnBranch(ctx, repo, gh, id, readFrState(repo, id)))) appendEvent(repo, ctx.now(), { event: 'branch-left', fr: id, detail: `fr/${id} on origin is not this instance's reservation` });
  const archive = archiveRunState(repo, id, b.keptBranch);
  appendEvent(repo, ctx.now(), { event: 'block_finished', fr: id, detail: archive });
}

/** The blocking PR's worktree and its branch, here and on origin; a worktree with changes stays. */
export async function dropBlockBranch(ctx: Ctx, repo: Repo, gh: GitHub, b: BlockState): Promise<void> {
  if ((await removeWorktree(ctx, repo, b.worktree)).length > 0) throw new Failure(`worktree ${b.worktree} has uncommitted changes; not removed`);
  if (await ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/${b.branch}`], { cwd: repo.main })) {
    await ctx.git.out(['branch', '-D', b.branch], { cwd: repo.main });
  }
  const deleted = await gh.request('DELETE', gh.path(`git/refs/heads/${b.branch}`));
  if (![204, 404, 422].includes(deleted.status)) throw new Failure(`deleting ${b.branch} on origin: HTTP ${deleted.status}`);
}

/**
 * Moves the FR's run state aside as <id>-blocked-<n>, so that the FR starts afresh from the base
 * when it is taken again (ADR-005 §2.2). The same number as the kept branch, so state and work
 * belong together; else the next free one. Returns the archive's path.
 */
export function archiveRunState(repo: Repo, id: string, keptBranch: string | undefined): string {
  const dir = frStateDir(repo, id);
  const taken = readdirSync(join(dir, '..')).filter((name) => name.startsWith(`${id}-blocked-`));
  const n = keptBranch ? (/-blocked-([0-9]+)$/.exec(keptBranch)?.[1] ?? '') : String(taken.length + 1);
  const archive = `${dir}-blocked-${n}`;
  if (existsSync(archive)) throw new Failure(`cannot archive the run state of FR ${id}: ${archive} exists`);
  renameSync(dir, archive);
  return archive;
}
