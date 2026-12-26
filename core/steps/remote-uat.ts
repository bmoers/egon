// The test stage remote (ADR-004 §2.2): after the CI's checks of the PR's head are green, the
// core waits for the deployment of that commit in `deploy_environment`, checks its URL against
// `deploy_url`, waits until the test system answers, runs `uat` against it with the secrets of
// uat, checks that no other deployment took the instance meanwhile, and writes the result as a
// comment on the PR. egon never triggers a deployment. Below it, what the core says about a red
// `uat` it puts to a person (§2.7): the comment and a block's evidence; run.ts decides.
import { during } from '../activity.ts';
import type { QuotedText } from '../brief.ts';
import type { Ctx } from '../context.ts';
import { deployUrlAllowed } from '../deploy-url.ts';
import { EgonError, errorText } from '../errors.ts';
import { execProfileCommand, tail } from '../exec.ts';
import type { FrContext } from '../frctx.ts';
import type { GitHub } from '../github/client.ts';
import { cameBetween, lookAtDeployment, runOfLogUrl, type Deployment } from '../github/deployments.ts';
import { loadLocal } from '../local.ts';
import { redactor } from '../redact.ts';
import type { UatQuestion } from '../state.ts';
import { readUatSecrets, uatStoreOf } from '../uat-secrets.ts';
import { Keychain } from '../wrap/keychain.ts';
import { Stopping } from '../wrap/proc.ts';

export type RemoteUatOutcome =
  /** uat ran; green or red, with the comment posted. `ended`: how, for example `exit code 1`. */
  | { readonly kind: 'ran'; readonly ok: boolean; readonly ended: string; readonly url: string; readonly deployment: Deployment; readonly quoted?: QuotedText }
  /** A deployment outside Actions failed: a fix round with its status. */
  | { readonly kind: 'deploy-red'; readonly quoted: QuotedText }
  /** Nothing the FR can fix: no or an inactive deployment, a URL outside deploy_url, no answer, one between. */
  | { readonly kind: 'failed'; readonly message: string };

export interface RemoteUatOptions {
  readonly sha: string;
  readonly prNumber: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly pollSeconds: number;
  /** For tests: the Keychain of an attended project. */
  readonly keychain?: Keychain;
}

const LINES = 200;
/** GitHub refuses a comment over 65,536 characters; the rest of the output is in the log. */
const CHARS = 50_000;

export async function remoteUat(ctx: Ctx, frc: FrContext, gh: GitHub, o: RemoteUatOptions): Promise<RemoteUatOutcome> {
  const p = frc.profile;
  const env = p.deployEnvironment;
  const short = o.sha.slice(0, 7);
  const minutes = (n: number) => `${n} min`;
  // How a person gets the commit onto the test system again; egon never re-runs a job.
  const wayOn = (logUrl: string) => {
    const run = runOfLogUrl(logUrl);
    return `Deploy ${short} again${run ? ` (gh run rerun ${run} --failed -R ${gh.repo.owner}/${gh.repo.name}, or its deploy job from the run's page)` : ''}, then egon resume ${frc.id}`;
  };

  // 1. The deployment of the head commit (live, 2026-12-11: a job on pull_request records the head).
  const deployBy = ctx.now().getTime() + p.limits.deployMinutes * 60_000;
  const look = await during(
    ctx,
    { fr: frc.id, what: `wait for the deployment to ${env} at ${short}`, limitSeconds: p.limits.deployMinutes * 60 },
    async () => {
      let l = await lookAtDeployment(gh, env, o.sha);
      while (l.kind === 'waiting' && ctx.now().getTime() < deployBy) {
        await o.sleep(o.pollSeconds * 1000);
        l = await lookAtDeployment(gh, env, o.sha);
      }
      return l;
    },
    (l) => l.kind === 'ready',
  );
  if (look.kind === 'waiting') {
    return { kind: 'failed', message: `no deployment of ${short} with a URL in the environment ${env} within limits.deploy_minutes (${minutes(p.limits.deployMinutes)}): ${look.why}; that is a matter for the CI/CD, not for the FR` };
  }
  if (look.kind === 'failed') {
    const s = look.deployment.status;
    return {
      kind: 'deploy-red',
      quoted: { title: `the deployment ${look.deployment.id} of ${short} to ${env}: ${s?.state ?? 'failed'}`, ...(s?.logUrl ? { link: s.logUrl } : {}), text: s?.description || '(no description)' },
    };
  }
  if (look.kind === 'inactive') {
    return { kind: 'failed', message: `the deployment ${look.deployment.id} of ${short} in ${env} is inactive: the instance is not this FR's any more, and uat did not run. ${wayOn(look.logUrl)}` };
  }
  const { deployment, url } = look;

  // 2. Never anywhere but a test system: the URL comes out of a step the branch can steer.
  if (!deployUrlAllowed(url, p.deployUrl)) {
    return { kind: 'failed', message: `the deployment ${deployment.id} of ${short} names ${url}, which deploy_url does not allow (${p.deployUrl.join(', ')}); uat did not run` };
  }

  // 3. The test system answers below 500; one that does not is no fix round.
  const answerBy = ctx.now().getTime() + p.limits.commandMinutes * 60_000;
  const answers = (s: number | undefined): s is number => s !== undefined && s < 500;
  const status = await during(
    ctx,
    { fr: frc.id, what: 'wait for the test system, which does not answer yet', limitSeconds: p.limits.commandMinutes * 60 },
    async () => {
      let s = await ctx.http.probe(url);
      while (!answers(s) && ctx.now().getTime() < answerBy) {
        await o.sleep(Math.min(o.pollSeconds, 10) * 1000);
        s = await ctx.http.probe(url);
      }
      return s;
    },
    answers,
  );
  if (!answers(status)) {
    return { kind: 'failed', message: `the test system at ${url} did not answer with a status below 500 within limits.command_minutes (${minutes(p.limits.commandMinutes)}${status ? `, last ${status}` : ''}); the FR cannot fix that` };
  }

  // 4. uat, with the secrets of uat: only here, and replaced by their names in everything kept.
  let secrets: Record<string, string>;
  try {
    const local = loadLocal(frc.repo).settings;
    secrets = await readUatSecrets(uatStoreOf(ctx, frc.repo, local, gh.repo, o.keychain ?? new Keychain(ctx.config.env)), p.uatSecrets);
  } catch (error) {
    // A secret not stored, a Keychain locked over SSH: no uat, and a person's turn.
    if (!(error instanceof EgonError) || error instanceof Stopping) throw error;
    return { kind: 'failed', message: `${errorText(error)}; uat did not run` };
  }
  const uat = await execProfileCommand(ctx, frc, 'uat', { ...secrets, EGON_ENV_URL: url }, { redact: redactor(secrets) });

  // 5. Another deployment took the instance meanwhile: the result does not count.
  const between = await cameBetween(gh, env, deployment, url);
  if (between) {
    const how = between.inactive ? `the deployment ${deployment.id} of ${short} went inactive` : `the deployment ${between.deployment.id} of ${between.deployment.sha.slice(0, 7)} took ${url}`;
    return {
      kind: 'failed',
      message: `${how} while uat ran; its result does not count. ${wayOn(deployment.status?.logUrl ?? '')}`,
    };
  }

  // 6. The result as a comment on the PR, as the review's.
  const lines = tail(uat.output, LINES);
  const end = lines.length <= CHARS ? lines : `[… the output goes on in the log; its last ${CHARS} characters:]\n${lines.slice(-CHARS)}`;
  const body = [
    `## uat on the test system: ${uat.ok ? 'passed' : 'failed'}`,
    '',
    `- URL: ${url}`,
    `- Commit: ${o.sha}`,
    `- Deployment: ${deployment.id} in ${env}`,
    `- uat: ${uat.ended}`,
    '',
    `The last ${LINES} lines of its output at most, quoted; the secrets of uat are replaced by their names:`,
    '',
    ...(end === '' ? ['> (no output)'] : end.split('\n').map((l) => `> ${l}`)),
  ].join('\n');
  await gh.call('POST', gh.path(`issues/${o.prNumber}/comments`), { body }, [201]);
  return {
    kind: 'ran',
    ok: uat.ok,
    ended: uat.ended,
    url,
    deployment,
    ...(uat.ok ? {} : { quoted: { title: `uat (stage remote): ${uat.ended} against ${url}`, text: end } }),
  };
}

/**
 * The comment on the PR when the core asks about a red `uat`. The output's lines are in the
 * comment with the result, written before this one.
 */
export function uatComment(q: UatQuestion): string {
  return [
    `## Red uat on ${q.sha}: egon asks`,
    '',
    `The fix rounds are used up (${q.round}), and \`uat\` on the test system is still red against ${q.url} (${q.ended}). The lines of its output are in the comment with the result above.`,
    'The question went to the channels; this PR stays open until a person answers it.',
  ].join('\n');
}

/** What a block after that question names: where `uat` was red, and where its output is, never a line of it. */
export function uatEvidence(q: UatQuestion): string {
  return [
    `uat on the test system is red after ${q.round} fix round(s):`,
    `- URL: ${q.url}`,
    `- Commit: ${q.sha}`,
    `- Deployment: ${q.deployment} in ${q.environment}`,
    `- uat: ${q.ended}`,
    `- Its output: in the comments of ${q.pr}`,
  ].join('\n');
}
