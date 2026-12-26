// publish (ADR-004 §2.4 no. 6): push fr/<id>, open or update the pull request with the title
// from the review and a body the core composed, and post the review result as a comment. Only
// on the reviewed commit: with a clean result, or with open findings once no fix round is left,
// for the core's question about them (§2.7). The core pushes; a session never does.
import { isConventionalHeader, hasSkipMarker } from '../checks/commits.ts';
import { head, uncommitted } from '../checks/range.ts';
import type { Ctx } from '../context.ts';
import { Failure, Refused } from '../errors.ts';
import type { FrContext } from '../frctx.ts';
import type { GitHub } from '../github/client.ts';
import { reservationProblem } from '../reservation.ts';
import { appendEvent } from '../runstate.ts';
import { readFrState, roundsAllowed, updateFrState } from '../state.ts';

export interface PublishInput {
  readonly title: string;
  readonly body: string;
  /** The review result, as the core rendered it from its own file (ADR-004 §2.7). */
  readonly comment: string;
}

export interface PrRef {
  readonly number: number;
  readonly url: string;
}

/** A PR title the core accepts: a Conventional Commit header without skip marker, one line. */
export function titleProblem(title: string): string | undefined {
  if (title.includes('\n') || title.length > 200) return 'the PR title must be one line of at most 200 characters';
  // Before the message that quotes the title: it goes into a block's evidence and its PR.
  if (hasSkipMarker(title)) return 'the PR title contains a CI skip marker';
  if (!isConventionalHeader(title)) return `the PR title '${title}' is not a Conventional Commit header`;
  return undefined;
}

export async function pushBranch(ctx: Ctx, frc: FrContext, gh: GitHub): Promise<void> {
  // Only onto this instance's own reservation (ADR-013 §2.4): git would create a branch that is
  // gone anew, and push onto one someone made again at the base commit.
  const state = readFrState(frc.repo, frc.id);
  const problem = state ? await reservationProblem(ctx, frc.repo, gh, state) : undefined;
  if (problem) throw new Failure(problem);
  // The one branch, by explicit refspec; never a tag along with it (push.followTags).
  const result = await ctx.git.run(['push', '--quiet', '--no-follow-tags', 'origin', `HEAD:refs/heads/fr/${frc.id}`], {
    cwd: frc.worktree,
    env: await gh.gitEnv(),
    timeoutMs: 300_000,
  });
  if (result.code !== 0) throw new Failure(`push of fr/${frc.id} failed: ${result.stderr.trim()}`);
}

export async function publish(ctx: Ctx, frc: FrContext, gh: GitHub, input: PublishInput): Promise<PrRef> {
  const state = readFrState(frc.repo, frc.id);
  if (!state) throw new Refused(`FR ${frc.id} has no run state`);
  const sha = await head(ctx, frc.worktree);
  const asks = state.fixRound >= roundsAllowed(state, frc.profile.limits.fixRounds);
  if (state.reviewed?.sha !== sha || !(state.reviewed.clean || asks)) {
    throw new Refused(`HEAD ${sha.slice(0, 7)} has no clean review result; publish only the reviewed commit`);
  }
  if ((await uncommitted(ctx, frc.worktree)).length > 0) throw new Refused('the worktree has uncommitted changes');
  const problem = titleProblem(input.title);
  if (problem) throw new Refused(problem);
  if (hasSkipMarker(input.body)) throw new Refused('the PR body contains a CI skip marker');

  await pushBranch(ctx, frc, gh);

  let pr: PrRef;
  if (state.pr) {
    await gh.call('PATCH', gh.path(`pulls/${state.pr.number}`), { title: input.title, body: input.body });
    pr = state.pr;
  } else {
    const created = await gh.request<{ number: number; html_url: string }>('POST', gh.path('pulls'), {
      title: input.title,
      head: `fr/${frc.id}`,
      base: frc.profile.base,
      body: input.body,
    });
    if (created.status === 201) {
      pr = { number: created.data.number, url: created.data.html_url };
    } else if (created.status === 422) {
      // A PR for this branch exists (an earlier run died after creating it): take it over.
      const open = await gh.call<{ number: number; html_url: string }[]>(
        'GET',
        gh.path(`pulls?state=open&head=${encodeURIComponent(`${gh.repo.owner}:fr/${frc.id}`)}`),
      );
      const found = open[0];
      if (!found) throw new Failure(`creating the PR for fr/${frc.id}: HTTP 422 and no open PR found`);
      pr = { number: found.number, url: found.html_url };
      await gh.call('PATCH', gh.path(`pulls/${pr.number}`), { title: input.title, body: input.body });
    } else {
      throw new Failure(`creating the PR for fr/${frc.id}: HTTP ${created.status}`);
    }
  }
  await gh.call('POST', gh.path(`issues/${pr.number}/comments`), { body: input.comment }, [201]);

  const now = ctx.now();
  updateFrState(frc.repo, frc.id, (s) => ({ ...s, pr, stage: 'review', status: 'running' }), now);
  appendEvent(frc.repo, now, { event: 'published', fr: frc.id, detail: `${pr.url} at ${sha}` });
  return pr;
}
