// Starting an FR (ADR-002 §2.3, ADR-004 §2.4 no. 1): reserve fr/<id> on origin through the API
// (only HTTP 201 is a reservation), lay out the worktree and the agent's clone (ADR-010 §2.4),
// freeze the profile in the run state, run `setup`, and take the baseline of the agent
// configuration (ADR-004 §2.3).
import { existsSync, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { agentOf } from '../agent.ts';
import { agentConfigBaseline } from '../checks/agent-config.ts';
import type { Ctx } from '../context.ts';
import { Failure, runIt } from '../errors.ts';
import { execProfileCommand, tail } from '../exec.ts';
import { openFr, type FrContext } from '../frctx.ts';
import type { GitHub } from '../github/client.ts';
import { PROFILE_PATH, type Profile } from '../profile.ts';
import { fetchOrigin, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { frStateDir, initialFrState, readFrState, saveFrSnapshot, saveProfileSnapshot, updateFrState, writeFrState, type Conversation } from '../state.ts';
import { prepareWork, workPath } from '../work.ts';

export type ReserveResult = { readonly reserved: true; readonly frc: FrContext } | { readonly reserved: false; readonly reason: string };

/** An FR built in a person's conversation (ADR-012 §2.2): its record and the text they handed over. */
export interface ConversationStart {
  readonly conversation: Conversation;
  readonly text: Buffer;
}

export async function reserve(ctx: Ctx, repo: Repo, gh: GitHub, profile: Profile, id: string, conversation?: ConversationStart): Promise<ReserveResult> {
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
    const dir = frStateDir(repo, id);
    const n = readdirSync(join(dir, '..')).filter((name) => name.startsWith(`${id}-done-`)).length + 1;
    renameSync(dir, `${dir}-done-${n}`);
    appendEvent(repo, ctx.now(), { event: 'state-archived', fr: id, detail: `${dir}-done-${n}` });
  }
  const worktree = join(repo.worktreesDir, id);
  if (existsSync(worktree)) throw new Failure(`the worktree ${worktree} already exists`);
  // The agent's clone is made by setup below (exec.ts); one left from before is a person's.
  const work = workPath(agentOf(ctx, repo), id);
  if (existsSync(work)) throw new Failure(`the clone ${work} already exists`, runIt('See what it holds and whether it can go:', 'egon cleanup'));

  const r = await gh.request('POST', gh.path('git/refs'), { ref: `refs/heads/fr/${id}`, sha: baseSha });
  if (r.status === 422 || r.status === 409) {
    return { reserved: false, reason: `fr/${id} already exists on origin (HTTP ${r.status})` };
  }
  if (r.status !== 201) throw new Failure(`reserving fr/${id}: HTTP ${r.status}; not reserved`);

  const now = ctx.now();
  appendEvent(repo, now, { event: 'reserved', fr: id, detail: baseSha });
  await ctx.git.out(['worktree', 'add', '--quiet', '-b', `fr/${id}`, worktree, baseSha], { cwd: repo.main });
  saveProfileSnapshot(repo, id, profileBytes);
  if (conversation) saveFrSnapshot(repo, id, conversation.text);
  writeFrState(repo, initialFrState({ id, base: profile.base, baseSha, worktree, startedAt: now.toISOString(), ...(conversation ? { conversation: conversation.conversation } : {}) }));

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
