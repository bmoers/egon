// Blocking an FR (ADR-005 §2.2): a pull request of its own from origin/<base> that moves the FR
// from ready/ to blocked/ under the same name and appends `## Blocked` with the reason, the
// evidence and what it takes to continue; nothing else. In an order that can be cut off anywhere
// (FR 0043): the stop is recorded in the run state, then comes all that can fail for a reason
// outside egon (fetch, commit, push, the blocking PR), then the run state says `blocked`. Only
// from there on the FR's own is put away, as often as it takes: its open code PR is closed with
// the reason as a comment (its commits stay reachable), the worktree and the agent's clone go when
// clean, and the local branch stays as fr/<id>-blocked-<n> until a person deletes it. A later try
// takes up nothing an earlier one left under the name fr/<id>-block: a person removes it. The
// reservation fr/<id> stays on origin until the blocking PR is merged (finishBlock).
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { agentOf } from '../agent.ts';
import type { Ctx } from '../context.ts';
import { errorText, Failure, Refused, runIt } from '../errors.ts';
import { SECTION, type Fr } from '../fr.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, type Repo } from '../repo.ts';
import { dropOwnBranch } from '../reservation.ts';
import { appendEvent } from '../runstate.ts';
import { frStateDir, readFrState, stateDirOf, stateModes, updateFrState, writeAtomic } from '../state.ts';
import { blockingStop } from '../stops.ts';
import { removeWork, workPath } from '../work.ts';
import { removeWorktree } from '../worktree.ts';
import { Stopping, throwIfStopping } from '../wrap/proc.ts';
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
 * commits may exist nowhere else. Returns that name, when there was a branch. `planned` is the
 * name an earlier try noted, taken again while no branch has it; `note` hears the name before the
 * rename, so that a cut in between loses nothing.
 */
export async function keepWork(ctx: Ctx, repo: Repo, id: string, worktreePath?: string, planned?: string, note?: (kept: string) => void): Promise<string | undefined> {
  const worktree = worktreePath ?? join(repo.worktreesDir, id);
  // A folder that cannot go stays, like a worktree with changes, and what follows goes on.
  await removeOrKeep(ctx, repo, id, 'worktree-kept', worktree, () => removeWorktree(ctx, repo, worktree));
  // The agent's clone likewise; what the session left uncommitted stays there for a person.
  const work = workPath(agentOf(ctx, repo), id);
  await removeOrKeep(ctx, repo, id, 'clone-kept', work, () => removeWork(ctx, agentOf(ctx, repo), work));
  const exists = (branch: string) => ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repo.main });
  if (!(await exists(`fr/${id}`))) {
    // A git that a signal ended says nothing about the branch.
    throwIfStopping(`looking for fr/${id}`);
    return undefined;
  }
  const kept = planned && !(await exists(planned)) ? planned : `fr/${id}-blocked-${await nextBlockedNumber(ctx, repo, id)}`;
  note?.(kept);
  await ctx.git.out(['branch', '-m', `fr/${id}`, kept], { cwd: existsSync(worktree) ? worktree : repo.main });
  return kept;
}

/** Runs `remove`; what keeps the folder, changes or a failure, is an event. */
async function removeOrKeep(ctx: Ctx, repo: Repo, id: string, event: string, path: string, remove: () => Promise<string[]>): Promise<void> {
  try {
    const left = await remove();
    if (left.length > 0) appendEvent(repo, ctx.now(), { event, fr: id, detail: `${path}: ${left.slice(0, 10).join(', ')}` });
  } catch (error) {
    if (error instanceof Stopping) throw error;
    throwIfStopping(`removing ${path}`);
    if (!(error instanceof Failure)) throw error;
    appendEvent(repo, ctx.now(), { event, fr: id, detail: errorText(error) });
  }
}

/** The next free number n for fr/<id>-blocked-<n>. */
async function nextBlockedNumber(ctx: Ctx, repo: Repo, id: string): Promise<number> {
  const out = await ctx.git.out(['for-each-ref', '--format=%(refname:short)', `refs/heads/fr/${id}-blocked-*`], { cwd: repo.main });
  const used = out.split('\n').map((b) => Number(/-blocked-([0-9]+)$/.exec(b)?.[1] ?? 0));
  return Math.max(0, ...used) + 1;
}

/**
 * Writes the stop into the FR's run state before anything is carried out (FR 0043): the next look
 * of a run finds it there. The same stop again keeps its time, another one replaces it. An FR
 * without run state has nowhere to record, and one built in conversation is the person's (ADR-012
 * §2.6). Refuses a condition it does not know.
 */
export function recordStop(ctx: Ctx, repo: Repo, id: string, reason: BlockReason): void {
  blockedSection(reason);
  const state = readFrState(repo, id);
  if (!state || state.conversation) return;
  const { condition, evidence, needed } = reason;
  const known = state.stopping;
  if (known && known.condition === condition && known.evidence === evidence && known.needed === needed) return;
  updateFrState(repo, id, (s) => ({ ...s, stopping: { condition, evidence, needed, since: ctx.now().toISOString() } }));
}

/**
 * An FR that is blocked is not blocked again, and gets no record of it (FR 0043): a run would take
 * that for a person's decision once its blocking PR is closed. After that, `egon resume <id>
 * --block` is the way, which removes what the finished block left; a record that is there already
 * is that way, cut off, and goes on.
 */
async function refuseBlocked(repo: Repo, gh: GitHub, id: string): Promise<void> {
  const b = readBlockState(repo, id);
  if (!b) return;
  const { state } = await gh.pr(b.pr.number);
  if (state !== 'CLOSED') throw new Refused(`FR ${id} is blocked already: its blocking PR #${b.pr.number} is ${state.toLowerCase()} (${b.pr.url})`);
  if (!readFrState(repo, id)?.stopping && existsSync(b.worktree)) {
    throw new Refused(`the blocking PR #${b.pr.number} of FR ${id} was closed without a merge, and what it left is still there`, runIt('Block the FR again:', `egon resume ${id} --block`));
  }
}

/**
 * Blocks an FR in the order the head of this file gives. `blocked` runs once the run state says so
 * and before anything of the FR's own is put away: the run sends its notice there.
 */
export async function block(ctx: Ctx, repo: Repo, gh: GitHub, profile: Profile, fr: Fr, reason: BlockReason, blocked?: (result: BlockResult) => Promise<void> | void): Promise<BlockResult> {
  const id = fr.id;
  const section = blockedSection(reason); // refuses unknown conditions before anything changes
  await refuseBlocked(repo, gh, id);
  recordStop(ctx, repo, id, reason);
  const state = readFrState(repo, id);

  // fr/<id> stays on origin: until the blocking PR is merged the FR lies in ready/, and the
  // reservation is all that keeps another instance from taking it (ADR-013 §2.7). finishBlock
  // removes it.

  // The blocking PR, from the base.
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const branch = `fr/${id}-block`;
  const blockTree = join(repo.worktreesDir, `${id}-block`);
  if (existsSync(blockTree)) throw new Failure(`the worktree ${blockTree} already exists`);
  // A person may have deleted the folder of an earlier try: git would still hold the branch for it.
  await ctx.git.out(['worktree', 'prune'], { cwd: repo.main });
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

  // An FR blocked again keeps the work of its earlier block.
  const keptBefore = readBlockState(repo, id)?.keptBranch;
  const now = ctx.now();
  // block.json first: it is what tells a run that the FR is blocked, so none builds on an FR whose
  // record is gone.
  writeBlockState(repo, id, { pr, sha, branch, worktree: blockTree, condition: reason.condition, section, ...(keptBefore ? { keptBranch: keptBefore } : {}) });
  if (state) {
    updateFrState(
      repo,
      id,
      // What the FR's own PR needed goes with it; the blocking PR gets its own once a run has
      // looked at it (FR 0053). Dropped here, for an FR that is blocked again too. The record of
      // the stop goes: it is carried out.
      ({ needs: _before, stopping: _done, ...s }) => ({
        ...s,
        status: 'blocked',
        failure: { at: now.toISOString(), message: `stop condition ${reason.condition}` },
        stop: { condition: reason.condition, needed: reason.needed, pr },
      }),
      now,
    );
  }
  appendEvent(repo, now, { event: 'blocked', fr: id, detail: `stop condition ${reason.condition}; ${pr.url}` });

  await blocked?.({ pr, sha, branch });
  const { keptBranch } = await putAway(ctx, repo, gh, id);
  return { pr, sha, branch, ...(keptBranch ? { keptBranch } : {}) };
}

/** What the core needs to merge and clean up the blocking PR, and to put the FR's own away; next to the FR's state. */
export interface BlockState {
  readonly pr: PrRef;
  readonly sha: string;
  readonly branch: string;
  readonly worktree: string;
  readonly condition: string;
  /** The FR's local branch under its new name, noted before the rename. */
  readonly keptBranch?: string;
  /** `## Blocked`, for the comment on the FR's PR. Absent from releases before FR 0043, which closed that PR first. */
  readonly section?: string;
  /** The comment is on the FR's PR. */
  readonly commented?: true;
  /** The FR's own is put away; until then each look at the blocked FR does what is left. */
  readonly putAway?: true;
}

export function writeBlockState(repo: Repo, id: string, block: BlockState): void {
  const dir = frStateDir(repo, id);
  stateDirOf(repo, dir);
  writeAtomic(join(dir, 'block.json'), `${JSON.stringify(block, null, 2)}\n`, stateModes(repo).file);
}

/** The FR is not blocked any more (release.ts). */
export function clearBlockState(repo: Repo, id: string): void {
  rmSync(join(frStateDir(repo, id), 'block.json'), { force: true });
}

export function readBlockState(repo: Repo, id: string): BlockState | undefined {
  try {
    return JSON.parse(readFileSync(join(frStateDir(repo, id), 'block.json'), 'utf8')) as BlockState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Failure(`block state of FR ${id} cannot be read: ${(error as Error).message}`);
  }
}

/** Whether the FR's own PR may still be open, or merged by a person: egon has not put it away yet. */
export function prLeft(b: BlockState): boolean {
  return b.section !== undefined && !b.putAway;
}

/**
 * Puts the own of a blocked FR away (FR 0043): its PR gets the reason as a comment and is closed
 * where it is open, the worktree and the clone go when clean, the local branch gets its new name.
 * Does only what is left, and notes each step that must not happen twice; once all of it is done,
 * nothing. Returns the blocking state as it is then: without `putAway` only where a person merged
 * the FR's PR before it was closed. That FR is finished, not blocked, and all of its own stays.
 */
export async function putAway(ctx: Ctx, repo: Repo, gh: GitHub, id: string): Promise<BlockState> {
  let b = readBlockState(repo, id);
  if (!b) throw new Failure(`FR ${id} has no blocking PR in the run state`);
  if (b.putAway) return b;
  const note = (more: Partial<BlockState>): void => {
    b = { ...(b as BlockState), ...more };
    writeBlockState(repo, id, b);
  };
  const state = readFrState(repo, id);
  if (state?.pr && prLeft(b)) {
    const pr = await gh.pr(state.pr.number);
    if (pr.state === 'MERGED') return b;
    if (!b.commented) {
      await gh.call('POST', gh.path(`issues/${state.pr.number}/comments`), { body: `Blocked.\n\n${b.section}` }, [201]);
      note({ commented: true });
    }
    if (pr.state === 'OPEN') await gh.call('PATCH', gh.path(`pulls/${state.pr.number}`), { state: 'closed' });
  }
  await keepWork(ctx, repo, id, state?.worktree, b.keptBranch, (keptBranch) => note({ keptBranch }));
  note({ putAway: true });
  return b;
}

/**
 * After the blocking PR is merged: put away what is left of the FR's own, remove the PR's worktree
 * and branches and the FR's reservation on origin, and move the FR's run state aside, so that the
 * FR starts afresh when a person moves it back to ready/ (ADR-005 §2.2).
 */
export async function finishBlock(ctx: Ctx, repo: Repo, gh: GitHub, id: string): Promise<void> {
  // What a cut left of the FR's own, before its reservation and its run state go.
  const b = await putAway(ctx, repo, gh, id);
  if (!b.putAway) throw new Failure(`PR #${readFrState(repo, id)?.pr?.number ?? '?'} of FR ${id} is merged; egon run finishes the FR instead of its block`);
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
