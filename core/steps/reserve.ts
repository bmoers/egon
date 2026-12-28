// Starting an FR (ADR-002 §2.3, ADR-004 §2.4 no. 1): reserve fr/<id> on origin through the API
// (only HTTP 201 is a reservation), at a commit that names this instance (ADR-013 §2.4), lay out
// the worktree on it and the agent's clone (ADR-010 §2.4),
// freeze the profile in the run state, run `setup`, and take the baseline of the agent
// configuration (ADR-004 §2.3).
import { existsSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { agentOf } from '../agent.ts';
import { agentConfigBaseline } from '../checks/agent-config.ts';
import type { Ctx } from '../context.ts';
import { Failure, runIt } from '../errors.ts';
import { execProfileCommand, tail } from '../exec.ts';
import { openFr, type FrContext } from '../frctx.ts';
import { errorMessage, type GitHub } from '../github/client.ts';
import { instanceName } from '../instance.ts';
import { PROFILE_PATH, type Profile } from '../profile.ts';
import { fetchOrigin, readAtRef, type Repo } from '../repo.ts';
import { reservationMessage } from '../reservation.ts';
import { appendEvent } from '../runstate.ts';
import { frStateDir, initialFrState, readFrState, saveFrSnapshot, saveProfileSnapshot, updateFrState, writeFrState, type Conversation } from '../state.ts';
import { prepareWork, workPath } from '../work.ts';

/** Pauses before each try to fetch the reservation commit: at once, then twice more. */
const FETCH_PAUSES_MS = [0, 500, 1500] as const;

/** Moves the run state of an FR that was finished once aside as <id>-done-<n>. */
export function archiveDone(ctx: Ctx, repo: Repo, id: string): void {
  const dir = frStateDir(repo, id);
  const n = readdirSync(join(dir, '..')).filter((name) => name.startsWith(`${id}-done-`)).length + 1;
  renameSync(dir, `${dir}-done-${n}`);
  appendEvent(repo, ctx.now(), { event: 'state-archived', fr: id, detail: `${dir}-done-${n}` });
}

export type ReserveResult = { readonly reserved: true; readonly frc: FrContext } | { readonly reserved: false; readonly reason: string };

/** An FR built in a person's conversation (ADR-012 §2.2): its record and the text they handed over. */
export interface ConversationStart {
  readonly conversation: Conversation;
  readonly text: Buffer;
}

/** `named`: this instance's name, where the caller resolved it already (a run does, once at its start). */
export async function reserve(ctx: Ctx, repo: Repo, gh: GitHub, profile: Profile, id: string, conversation?: ConversationStart, named?: string): Promise<ReserveResult> {
  // Who reserves, before anything reaches GitHub: without a name nothing is reserved (ADR-013 §2.1).
  const instance = named ?? (await instanceName(ctx, repo));
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const baseRef = `origin/${profile.base}`;
  const baseSha = await ctx.git.out(['rev-parse', '--verify', `${baseRef}^{commit}`], { cwd: repo.main });
  const profileBytes = await readAtRef(ctx, repo, baseRef, PROFILE_PATH);
  if (!profileBytes) throw new Failure(`no ${PROFILE_PATH} on ${baseRef}`);

  // Leftovers of an earlier attempt are a person's to clear; nothing is reset (ADR-001 §2).
  if (await ctx.git.ok(['rev-parse', '--verify', '--quiet', `refs/heads/fr/${id}`], { cwd: repo.main })) {
    throw new Failure(`a local branch fr/${id} already exists; FR ${id} can start again only once it is removed`, runIt('Rename it; its commits stay on the new name:', `git branch -m fr/${id} fr/${id}-old`));
  }
  if (existsSync(join(frStateDir(repo, id), 'state.json'))) {
    // An FR that was merged and came back to ready/ (by a person) starts afresh, like one back
    // from blocked/ (ADR-005 §2.2): its old run state is moved aside, nothing is deleted.
    if (readFrState(repo, id)?.status !== 'complete') {
      throw new Failure(`run state for FR ${id} already exists (${frStateDir(repo, id)}); nothing is reset`);
    }
    archiveDone(ctx, repo, id);
  }
  const worktree = join(repo.worktreesDir, id);
  if (existsSync(worktree)) throw new Failure(`the worktree ${worktree} already exists`);
  // The agent's clone is made by setup below (exec.ts); one left from before is a person's.
  const work = workPath(agentOf(ctx, repo), id);
  if (existsSync(work)) throw new Failure(`the clone ${work} already exists`, runIt('See what it holds and whether it can go:', 'egon cleanup'));

  // The reservation is a commit of its own on the base commit, with the base's tree: it says who
  // reserved and when, and work begun on one reservation cannot be pushed onto another (live,
  // 2026-12-18). GitHub makes it, so its ID is GitHub's to say. A commit whose ref is refused
  // below is an object nobody refers to.
  const tree = await ctx.git.out(['rev-parse', '--verify', `${baseSha}^{tree}`], { cwd: repo.main });
  const made = await gh.request<{ sha?: unknown }>('POST', gh.path('git/commits'), { message: reservationMessage(id, instance), tree, parents: [baseSha] });
  const commit = made.status === 201 && typeof made.data === 'object' && made.data !== null ? made.data.sha : undefined;
  if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit)) {
    throw new Failure(`reserving fr/${id}: the reservation commit: HTTP ${made.status}${errorMessage(made.data)}; not reserved`);
  }
  const r = await gh.request('POST', gh.path('git/refs'), { ref: `refs/heads/fr/${id}`, sha: commit });
  if (r.status === 422 || r.status === 409) {
    return { reserved: false, reason: `fr/${id} already exists on origin (HTTP ${r.status})` };
  }
  if (r.status !== 201) throw new Failure(`reserving fr/${id}: HTTP ${r.status}; not reserved`);

  const now = ctx.now();
  appendEvent(repo, now, { event: 'reserved', fr: id, detail: `${commit} on ${baseSha} by ${instance}` });
  // The commit exists on GitHub alone until this fetch of the one branch. GitHub's git side may
  // show a ref a moment after its API made it, so the fetch is tried again before it counts as
  // failed; a reservation nobody can build on is taken back, so the FR is free for the next look.
  let fetchError = '';
  let fetchedCommit = false;
  for (const pause of FETCH_PAUSES_MS) {
    if (pause > 0) await sleep(pause);
    const fetched = await ctx.git.run(['fetch', '--quiet', '--no-tags', 'origin', `+refs/heads/fr/${id}:refs/remotes/origin/fr/${id}`], { cwd: repo.main, env: await gh.gitEnv(), timeoutMs: 120_000 });
    const have = fetched.code === 0 ? await ctx.git.run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/fr/${id}^{commit}`], { cwd: repo.main }) : undefined;
    fetchedCommit = have?.code === 0 && have.stdout.trim() === commit;
    if (fetchedCommit) break;
    fetchError = fetched.code === 0 ? 'origin shows another commit there' : fetched.stderr.trim();
  }
  if (!fetchedCommit) {
    // The ref is this instance's, made a moment ago, and holds no work: deleting it undoes nothing
    // of anyone's. Where even that fails, the reservation stays and a person removes it.
    const undone = await gh.request('DELETE', gh.path(`git/refs/heads/fr/${id}`)).then((d) => [204, 404, 422].includes(d.status), () => false);
    appendEvent(repo, ctx.now(), { event: undone ? 'reservation-undone' : 'reservation-left', fr: id, detail: `${commit}: ${fetchError}` });
    if (undone) throw new Failure(`fr/${id} was reserved at ${commit.slice(0, 7)}, but that commit could not be fetched (${fetchError}); the reservation was taken back, and nothing was started here`);
    throw new Failure(
      `fr/${id} is reserved on origin at ${commit.slice(0, 7)}, but that commit could not be fetched (${fetchError}), and the reservation could not be taken back; nothing was started here`,
      runIt('Once origin can be reached, delete the reservation; the next run reserves anew:', `git push origin --delete fr/${id}`),
    );
  }
  const at = new Date(await ctx.git.out(['show', '-s', '--format=%cI', commit], { cwd: repo.main })).toISOString();
  await ctx.git.out(['worktree', 'add', '--quiet', '-b', `fr/${id}`, worktree, commit], { cwd: repo.main });
  saveProfileSnapshot(repo, id, profileBytes);
  if (conversation) saveFrSnapshot(repo, id, conversation.text);
  writeFrState(repo, initialFrState({ id, base: profile.base, baseSha, reservation: { sha: commit, instance, at }, worktree, startedAt: now.toISOString(), ...(conversation ? { conversation: conversation.conversation } : {}) }));

  const frc = await openFr(ctx, id, repo);
  updateFrState(repo, id, (s) => ({ ...s, title: frc.fr.meta.title, path: frc.fr.path, ...(frc.fr.area === undefined ? {} : { area: frc.fr.area }) }));
  // The agent's clone, also without a setup command: the sessions work there.
  await prepareWork(ctx, frc);
  const setup = await execProfileCommand(ctx, frc, 'setup');
  if (!setup.ok) {
    const message = `setup failed (${setup.ended}); log: ${setup.log}\n${tail(setup.output, 50)}`;
    const now = ctx.now();
    updateFrState(repo, id, (s) => ({ ...s, status: 'failed', failure: { at: now.toISOString(), message } }), now);
    throw new Failure(message);
  }
  const baseline = await agentConfigBaseline(ctx, worktree);
  updateFrState(repo, id, (s) => ({ ...s, agentConfigBaseline: baseline }));
  return { reserved: true, frc: await openFr(ctx, id, repo) };
}
