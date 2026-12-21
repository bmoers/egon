// GitHub's deployments for the test stage remote (ADR-004 §2.2): the CI/CD deploys, egon only
// reads. A job that references an environment records a deployment of the PR's head commit
// (live, 2026-12-11), and its statuses carry the state and `environment_url`; a deploy outside
// Actions records the same through the REST API. The app reads them with Deployments: read.
import type { GitHub } from './client.ts';

export type DeploymentState = 'error' | 'failure' | 'inactive' | 'in_progress' | 'queued' | 'pending' | 'success';

export interface Deployment {
  readonly id: number;
  readonly sha: string;
  readonly ref: string;
  readonly createdAt: string;
  /** The newest status; undefined before the first. */
  readonly status?: {
    readonly state: DeploymentState;
    readonly environmentUrl: string;
    readonly logUrl: string;
    readonly description: string;
  };
}

interface RawDeployment {
  readonly id: number;
  readonly sha: string;
  readonly ref: string;
  readonly created_at: string;
}

interface RawStatus {
  readonly state: DeploymentState;
  readonly environment_url?: string;
  readonly log_url?: string;
  readonly target_url?: string;
  readonly description?: string;
}

const logUrlOf = (s: RawStatus): string => s.log_url || s.target_url || '';

/** The log URL of the newest status that has one: an `inactive` status may have none. */
async function newestLogUrl(gh: GitHub, id: number): Promise<string> {
  const statuses = await gh.call<RawStatus[]>('GET', gh.path(`deployments/${id}/statuses?per_page=100`));
  return statuses.map(logUrlOf).find((url) => url !== '') ?? '';
}

async function withStatus(gh: GitHub, d: RawDeployment): Promise<Deployment> {
  // Newest first, as GitHub lists them.
  const statuses = await gh.call<RawStatus[]>('GET', gh.path(`deployments/${d.id}/statuses?per_page=1`));
  const s = statuses[0];
  return {
    id: d.id,
    sha: d.sha,
    ref: d.ref,
    createdAt: d.created_at,
    ...(s ? { status: { state: s.state, environmentUrl: s.environment_url ?? '', logUrl: logUrlOf(s), description: s.description ?? '' } } : {}),
  };
}

/**
 * The deployments of `environment`, newest first; with `sha`, only that commit's. One page of
 * 100; the newest status only of those `wanted` keeps, one call each.
 */
export async function deploymentsOf(gh: GitHub, environment: string, sha?: string, wanted: (d: { readonly id: number }, index: number) => boolean = () => true): Promise<Deployment[]> {
  const query = new URLSearchParams({ environment, per_page: '100', ...(sha ? { sha } : {}) });
  const raw = await gh.call<RawDeployment[]>('GET', gh.path(`deployments?${query.toString()}`));
  return Promise.all(raw.filter(wanted).map((d) => withStatus(gh, d)));
}

/** What the newest deployment of a commit says now. */
export type DeploymentLook =
  | { readonly kind: 'ready'; readonly deployment: Deployment; readonly url: string }
  | { readonly kind: 'failed'; readonly deployment: Deployment }
  /** The instance is not this commit's any more; `logUrl` is empty where no status has one. */
  | { readonly kind: 'inactive'; readonly deployment: Deployment; readonly logUrl: string }
  | { readonly kind: 'waiting'; readonly why: string };

export async function lookAtDeployment(gh: GitHub, environment: string, sha: string): Promise<DeploymentLook> {
  // The newest only: its status is all that counts.
  const newest = (await deploymentsOf(gh, environment, sha, (_, index) => index === 0))[0];
  if (!newest) return { kind: 'waiting', why: `no deployment of ${sha.slice(0, 7)} in ${environment} yet` };
  const state = newest.status?.state;
  if (state === 'success') {
    return newest.status?.environmentUrl ? { kind: 'ready', deployment: newest, url: newest.status.environmentUrl } : { kind: 'waiting', why: `the deployment ${newest.id} of ${sha.slice(0, 7)} succeeded without a URL` };
  }
  if (state === 'failure' || state === 'error') return { kind: 'failed', deployment: newest };
  // It does not come back by itself: a deploy job run again records a newer deployment.
  if (state === 'inactive') return { kind: 'inactive', deployment: newest, logUrl: await newestLogUrl(gh, newest.id) };
  return { kind: 'waiting', why: `the deployment ${newest.id} of ${sha.slice(0, 7)} is ${state ?? 'without a status'}` };
}

/**
 * After `uat` (ADR-004 §2.2): another deployment took the instance, or ours went `inactive`. A
 * newer deployment of another commit with the same URL took it; one with another URL is another
 * instance and changes nothing.
 */
export async function cameBetween(gh: GitHub, environment: string, ours: Deployment, url: string): Promise<{ readonly deployment: Deployment; readonly inactive: boolean } | undefined> {
  // Ours and the newer ones only: their statuses are what counts, one call each.
  const all = await deploymentsOf(gh, environment, undefined, (d) => d.id >= ours.id);
  // Another commit at our URL took the instance. The deploy job of our own commit run again
  // deploys the same code: it takes nothing.
  const taken = all.find((d) => d.id > ours.id && d.sha !== ours.sha && d.status?.state === 'success' && d.status.environmentUrl === url);
  if (taken) return { deployment: taken, inactive: false };
  const own = all.find((d) => d.id === ours.id);
  const again = all.some((d) => d.id > ours.id && d.sha === ours.sha && d.status?.state === 'success' && d.status.environmentUrl === url);
  if (own?.status?.state === 'inactive' && !again) return { deployment: own, inactive: true };
  return undefined;
}

/** `<run>` of a log URL `…/actions/runs/<run>/job/<job>`, for `gh run rerun`; undefined otherwise. */
export function runOfLogUrl(logUrl: string): string | undefined {
  return /\/actions\/runs\/([0-9]+)(?:\/|$)/.exec(logUrl)?.[1];
}
