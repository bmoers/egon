// The reservation of an FR (ADR-013 §2.4): one commit, made through the API, at which fr/<id>
// is created. It changes no file, and its message names the instance that reserved. An instance
// knows its own reservation by the commit in its run state; what another instance wrote into a
// message is data, read by a fixed pattern, shown as one line and never acted on.
import { branchCommits, type Commit } from './checks/range.ts';
import type { Ctx } from './context.ts';
import { Failure } from './errors.ts';
import type { GitHub } from './github/client.ts';
import { INSTANCE_NAME } from './local.ts';
import type { Repo } from './repo.ts';
import type { FrState } from './state.ts';

export interface Reservation {
  /** The reservation commit. */
  readonly sha: string;
  /** The name of the instance that reserved. */
  readonly instance: string;
  /** The commit's date, as GitHub set it (ISO 8601). */
  readonly at: string;
}

const TRAILER = 'Egon-Instance';
/** A reservation's whole message is three short lines; a longer one is none. */
const MAX_MESSAGE = 200;

export function reservationHeader(id: string): string {
  return `chore(fr): reserve ${id}`;
}

export function reservationMessage(id: string, instance: string): string {
  return `${reservationHeader(id)}\n\n${TRAILER}: ${instance}\n`;
}

/** The instance a reservation's message names, or undefined when it is not such a message. */
export function instanceIn(id: string, message: string): string | undefined {
  const text = message.replace(/\n+$/, '');
  if (text.length > MAX_MESSAGE || /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) return undefined;
  const [header, blank, ...rest] = text.split('\n');
  if (header !== reservationHeader(id) || blank !== '' || rest.length !== 1) return undefined;
  const name = new RegExp(`^${TRAILER}: (.+)$`).exec(rest[0] ?? '')?.[1];
  return name !== undefined && INSTANCE_NAME.test(name) ? name : undefined;
}

/** Whether `commit` is a reservation of FR `id`: one parent, that parent's tree, a reservation's message. */
async function reserves(ctx: Ctx, cwd: string, commit: Commit, id: string): Promise<string | undefined> {
  // --verify takes one name only; without it a name git does not know still ends with an error.
  const instance = instanceIn(id, commit.message);
  const parent = commit.parents[0];
  if (instance === undefined || commit.parents.length !== 1 || parent === undefined) return undefined;
  const trees = await ctx.git.run(['rev-parse', '--quiet', `${commit.sha}^{tree}`, `${parent}^{tree}`], { cwd });
  const [own, parents] = trees.stdout.trim().split('\n');
  return trees.code === 0 && own !== undefined && own === parents ? instance : undefined;
}

/**
 * The branch's own commits, oldest first, without the reservation it starts at: the tests commit
 * is the first after it (ADR-004 §2.4 no. 3), and a branch with the reservation alone has no
 * commits. A commit of that form changes no file, so leaving it out hides nothing, whoever made
 * it. A branch from before ADR-013 has none, and all its commits are its work.
 */
export async function workCommits(ctx: Ctx, cwd: string, baseRef: string, id: string, headRef = 'HEAD'): Promise<{ readonly commits: Commit[]; readonly reservation?: string }> {
  const commits = await branchCommits(ctx, cwd, baseRef, headRef);
  const first = commits[0];
  if (first === undefined || (await reserves(ctx, cwd, first, id)) === undefined) return { commits };
  return { commits: commits.slice(1), reservation: first.sha };
}

/**
 * The reservation `ref` starts at: the oldest commit of the branch that is not on the base, if it
 * is a reservation of this FR. First parent only (branchCommits), so it is still found after the
 * base was merged into the branch. Undefined for a branch made by an earlier release or by hand,
 * and for one that cannot be read here.
 */
export async function reservationOf(ctx: Ctx, repo: Pick<Repo, 'main'>, baseRef: string, ref: string, id: string): Promise<Reservation | undefined> {
  try {
    const first = (await branchCommits(ctx, repo.main, baseRef, ref))[0];
    const instance = first === undefined ? undefined : await reserves(ctx, repo.main, first, id);
    if (first === undefined || instance === undefined) return undefined;
    const at = Date.parse(await ctx.git.out(['show', '-s', '--format=%cI', first.sha], { cwd: repo.main }));
    return Number.isNaN(at) ? undefined : { sha: first.sha, instance, at: new Date(at).toISOString() };
  } catch (error) {
    // A ref that is not here (yet), or a base this repository does not have: nothing to read.
    if (error instanceof Failure) return undefined;
    throw error;
  }
}

/**
 * The first reservation of FR `id` on the first-parent chain from `from` (not included) to `to`,
 * wherever it lies: for a branch whose start is not known to be the base as fetched here.
 */
async function reservationBetween(ctx: Ctx, repo: Pick<Repo, 'main'>, from: string, to: string, id: string): Promise<Reservation | undefined> {
  try {
    for (const commit of await branchCommits(ctx, repo.main, from, to)) {
      const instance = await reserves(ctx, repo.main, commit, id);
      if (instance === undefined) continue;
      const at = Date.parse(await ctx.git.out(['show', '-s', '--format=%cI', commit.sha], { cwd: repo.main }));
      // A date git cannot give is no reason to call the branch this instance's own.
      return { sha: commit.sha, instance, at: new Date(Number.isNaN(at) ? 0 : at).toISOString() };
    }
    return undefined;
  } catch (error) {
    if (error instanceof Failure) return undefined;
    throw error;
  }
}

/** The commit this instance's work on an FR must rest on: its reservation, or the base commit of an FR reserved by an earlier release. */
export function ownStart(state: Pick<FrState, 'reservation' | 'baseSha'>): string {
  return state.reservation?.sha ?? state.baseSha;
}

/** Whose fr/<id> on origin is for the instance that has run state for it. */
export type Held = { readonly kind: 'own' } | { readonly kind: 'gone' } | { readonly kind: 'foreign'; readonly own: string; readonly by?: Reservation };

/**
 * Whether fr/<id> on origin is still this instance's own (ADR-013 §2.4): its own start, or a
 * descendant of it. A branch that is gone, or one that starts at another reservation, is a state
 * the core did not make; git alone would create a branch that is gone anew, and would push onto
 * one made again at the base commit itself (live, 2026-12-18). An FR reserved by an earlier
 * release goes by its base commit, and a reservation commit on its branch is then someone
 * else's. Asked of origin each time, never of what an earlier fetch left here; the base as the
 * last fetch left it.
 */
export async function heldBranch(ctx: Ctx, repo: Pick<Repo, 'main'>, gh: GitHub, state: Pick<FrState, 'id' | 'base' | 'baseSha' | 'reservation'>): Promise<Held> {
  const env = await gh.gitEnv();
  const branch = `refs/heads/fr/${state.id}`;
  const listed = await ctx.git.run(['ls-remote', '--heads', 'origin', branch], { cwd: repo.main, env, timeoutMs: 60_000 });
  if (listed.code !== 0) throw new Failure(`git ls-remote origin failed: ${listed.stderr.trim()}`);
  const remote = listed.stdout.split('\n').map((line) => /^([0-9a-f]{40,64})\t(.+)$/.exec(line)).find((m) => m?.[2] === branch)?.[1];
  if (remote === undefined) return { kind: 'gone' };
  const own = ownStart(state);
  if (!(await ctx.git.ok(['cat-file', '-e', `${remote}^{commit}`], { cwd: repo.main }))) {
    const fetched = await ctx.git.run(['fetch', '--quiet', '--no-tags', 'origin', `+${branch}:refs/remotes/origin/fr/${state.id}`], { cwd: repo.main, env, timeoutMs: 120_000 });
    if (fetched.code !== 0) throw new Failure(`git fetch of fr/${state.id} failed: ${fetched.stderr.trim()}`);
  }
  const contains = await ctx.git.ok(['merge-base', '--is-ancestor', own, remote], { cwd: repo.main });
  if (contains && state.reservation !== undefined) return { kind: 'own' };
  // An FR reserved by an earlier release has only its base commit to go by, and every later
  // reservation descends from that: a reservation of this FR anywhere between the two is someone
  // else's. Read from the commits themselves, never relative to origin/<base>, which may be
  // behind the commit the other instance reserved on.
  const by = (contains ? await reservationBetween(ctx, repo, own, remote, state.id) : undefined) ?? (await reservationOf(ctx, repo, `origin/${state.base}`, remote, state.id));
  if (contains && by === undefined) return { kind: 'own' };
  return { kind: 'foreign', own, ...(by ? { by } : {}) };
}

/** Why this instance may not push fr/<id> or go on with the FR (ADR-013 §2.4), or undefined when the branch is its own. */
export async function reservationProblem(ctx: Ctx, repo: Pick<Repo, 'main'>, gh: GitHub, state: Pick<FrState, 'id' | 'base' | 'baseSha' | 'reservation'>): Promise<string | undefined> {
  const held = await heldBranch(ctx, repo, gh, state);
  if (held.kind === 'own') return undefined;
  const kept = `nothing is pushed, and the FR's commits stay on the local branch fr/${state.id}; a person decides`;
  if (held.kind === 'gone') return `fr/${state.id} is gone on origin while FR ${state.id} is in work here: ${kept}`;
  const whose = held.by ? `it was reserved again by ${held.by.instance} on ${held.by.at}` : 'it was made again by someone else';
  return `fr/${state.id} on origin does not contain this instance's reservation ${held.own.slice(0, 7)}: ${whose}; ${kept}`;
}

/**
 * Deletes fr/<id> on origin where egon lets an FR go (a block, a release, finish), but only this
 * instance's own (ADR-013 §2.7): a branch that starts at another reservation is someone else's
 * and stays. Without run state there is nothing to tell by, and the branch goes as before.
 * Returns false when the branch was left.
 */
export async function dropOwnBranch(ctx: Ctx, repo: Pick<Repo, 'main'>, gh: GitHub, id: string, state: Pick<FrState, 'id' | 'base' | 'baseSha' | 'reservation'> | undefined): Promise<boolean> {
  const held = state ? await heldBranch(ctx, repo, gh, state) : undefined;
  if (held?.kind === 'gone') return true;
  if (held?.kind === 'foreign') return false;
  const deleted = await gh.request('DELETE', gh.path(`git/refs/heads/fr/${id}`));
  if (![204, 404, 422].includes(deleted.status)) throw new Failure(`deleting fr/${id} on origin: HTTP ${deleted.status}`);
  return true;
}
