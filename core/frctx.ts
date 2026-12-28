// Everything a check needs about one FR in progress: its worktree, the profile that holds for
// it, and the FR file as it lies in ready/ on the base.
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { agentOf, type Agent } from './agent.ts';
import type { Ctx } from './context.ts';
import { Failure, runIt, UsageError, type ErrorTurn } from './errors.ts';
import { readFr, type Fr } from './fr.ts';
import { parseProfile, PROFILE_PATH, type Profile } from './profile.ts';
import { loadBaseProfile, locateRepo, readAtRef, type Repo } from './repo.ts';
import { readFrSnapshot, readFrState, readProfileSnapshot, type Conversation, type FrState } from './state.ts';
import { listFrPaths } from './store.ts';
import { workPath } from './work.ts';
import { IN_PROGRESS, isWorktree, worktreeSource } from './worktree.ts';

export interface FrContext {
  readonly repo: Repo;
  readonly id: string;
  /**
   * The core's worktree on fr/<id>: what it checks, finalizes and pushes. Inside a session, the
   * session's clone: its own commands look at what it is working on.
   */
  readonly worktree: string;
  /** Who runs sessions and profile commands, and the FR's clone they run in (ADR-010 §2.4). */
  readonly agent: Agent;
  readonly work: string;
  readonly profile: Profile;
  /** `origin/<base>`. */
  readonly baseRef: string;
  /** The FR as it lies in ready/ on the base: the measure (ADR-004 §2.6). */
  readonly fr: Fr;
  readonly state?: FrState;
}

/** The FR file in ready/ on `ref`; a Failure when it is not there (anymore). */
export async function readyFrAt(ctx: Ctx, repo: Repo, ref: string, profile: Profile, id: string): Promise<Fr> {
  // By the file name: in a monorepo it lies one level deeper, in its area (ADR-003 §2.3).
  const ready = `${profile.paths.features}/ready/`;
  const path = (await listFrPaths(ctx, repo, ref, profile.paths.features)).find(
    (p) => p.startsWith(ready) && (p.split('/').pop() ?? '').startsWith(`${id}-`),
  );
  const bytes = path ? await readAtRef(ctx, repo, ref, path) : undefined;
  if (!path || !bytes) throw new Failure(`FR ${id} is not in ready/ on ${ref}`);
  const read = readFr(path, bytes, profile.paths.features);
  if (!read.fr) throw new Failure(read.problems.join('\n'));
  return read.fr;
}

/**
 * An FR built in conversation, from the text the person handed over (ADR-012 §2.2): it need not be
 * in ready/ on the base, and it stays the measure after the merge, when it lies in done/.
 */
export function conversationFr(repo: Repo, id: string, conversation: Conversation, profile: Profile): Fr {
  const bytes = readFrSnapshot(repo, id);
  if (!bytes) throw new Failure(`run state of FR ${id} has no FR text (fr.md), which an FR built in conversation is read from`);
  const read = readFr(conversation.path, bytes, profile.paths.features);
  if (!read.fr) throw new Failure(read.problems.join('\n'));
  return read.fr;
}

/**
 * `frAt` reads the FR from another commit than the base: `run` uses the commit the FR started
 * from once the PR is merged and the FR lies in done/ on the base. `worktree: 'optional'` is for
 * a merged FR whose post_merge is done: finish needs no worktree, and one that is gone (a
 * person deleted it, or an earlier finish removed it) does not stop it. `anyBranch` is for a merged
 * FR as well: nothing is taken from the worktree any more, so what a person checked out there does
 * not stop it either (FR 0058).
 */
export async function openFr(
  ctx: Ctx,
  id: string,
  known?: Repo,
  frAt?: string,
  options: { readonly worktree?: 'required' | 'optional'; readonly anyBranch?: boolean } = {},
): Promise<FrContext> {
  const repo = known ?? (await locateRepo(ctx));
  const state = readFrState(repo, id);
  let profile: Profile;
  let baseRef: string;
  if (state) {
    const snapshot = readProfileSnapshot(repo, id);
    if (!snapshot) throw new Failure(`run state of FR ${id} has no profile snapshot`);
    profile = parseProfile(snapshot.toString('utf8'), `run state of ${id}: ${PROFILE_PATH}`);
    baseRef = `origin/${state.base}`;
  } else {
    // Called by hand without a run: the profile as it is on the base now.
    ({ profile, ref: baseRef } = await loadBaseProfile(ctx, repo));
  }
  const agent = agentOf(ctx, repo);
  const frOf = (): Promise<Fr> => (state?.conversation ? Promise.resolve(conversationFr(repo, id, state.conversation, profile)) : readyFrAt(ctx, repo, frAt ?? baseRef, profile, id));
  // Inside a session: the clone is all it has; the core's worktree is not the agent's to read.
  if (ctx.config.work !== '') {
    const fr = await frOf();
    return { repo, id, worktree: ctx.config.work, agent, work: ctx.config.work, profile, baseRef, fr, ...(state ? { state } : {}) };
  }
  const worktree = state?.worktree ?? join(repo.worktreesDir, id);
  // A folder git no longer lists (what a failed remove left) is no worktree: git would answer
  // for the main checkout in it.
  const asksGit = options.worktree === 'optional' || options.anyBranch === true;
  const present = existsSync(worktree) && (!asksGit || (await isWorktree(ctx, repo, worktree)));
  if (present && options.anyBranch !== true) {
    const branch = await ctx.git.out(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: worktree });
    if (branch !== `fr/${id}`) {
      throw new Failure(`worktree ${worktree} is on '${branch}', not on fr/${id}`);
    }
  } else if (!present && options.worktree !== 'optional') {
    throw new UsageError(`FR ${id} has no worktree at ${worktree}`, state && IN_PROGRESS.includes(state.status) ? await repairStep(ctx, repo, state) : undefined);
  }
  const fr = await frOf();
  return { repo, id, worktree, agent, work: workPath(agent, id), profile, baseRef, fr, ...(state ? { state } : {}) };
}

/**
 * The step for a missing worktree of an FR in progress: `egon doctor --fix` only where it would
 * recreate it (FR 0051), else `egon doctor`, which says why and how to go on.
 */
async function repairStep(ctx: Ctx, repo: Repo, state: FrState): Promise<ErrorTurn> {
  const source = await worktreeSource(ctx, repo, state);
  if (source.from === 'local' || source.from === 'origin') return runIt(`Recreate it from fr/${state.id}:`, 'egon doctor --fix');
  return runIt('See why, and how to go on:', 'egon doctor');
}

/** The FR whose clone the session works in, the current directory; for commands sessions call. */
export async function openFrFromCwd(ctx: Ctx): Promise<FrContext> {
  const repo = await locateRepo(ctx);
  const branch = await ctx.git.out(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: ctx.config.cwd });
  const id = /^fr\/([0-9]{4})$/.exec(branch)?.[1];
  // The core names the session's clone in EGON_WORK; outside a session there is none.
  const expected = ctx.config.work;
  if (!id || expected === '' || !existsSync(expected) || realpathSync(repo.top) !== realpathSync(expected)) {
    throw new UsageError(`not inside the clone of an FR that egon works on (fr/<id>, the folder the session was started in)`);
  }
  return openFr(ctx, id, repo);
}
