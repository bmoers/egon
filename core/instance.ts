// An instance of egon and its name (ADR-013 §2.1): one checkout with its run state, and whatever
// works on that run state. The name is for people: it says in a reservation, in notices and in
// `egon status` who holds an FR. No rule goes by it; "this reservation is mine" goes by the
// commit in the run state (reservation.ts).
import type { Ctx } from './context.ts';
import { Failure, Refused, step } from './errors.ts';
import { errorMessage, parseIncluded } from './github/client.ts';
import { GITHUB_LOGIN } from './fr.ts';
import { LOCAL_PATH, loadLocal, type LocalSettings } from './local.ts';
import type { Repo } from './repo.ts';
import { describeEnd } from './wrap/proc.ts';

/** The name of an autonomous Mac's instance, where `instance` names no other. */
export const AUTONOMOUS_INSTANCE = 'autonomous';

/** A start condition a person has not met: an ordinary refusal with its ways out, never an unexpected end of a run. */
export class StartRefused extends Refused {}

/** No name for this checkout. */
export class NoInstanceName extends StartRefused {}

/** `take: mine` without a person's login to compare (ADR-013 §2.1). */
export class NoPersonLogin extends StartRefused {}

/**
 * The GitHub login of the person at this checkout, from their own `gh` login, also where the core
 * acts as the app: an installation token gets 403 from `GET user` (live, 2026-12-18), so this
 * never passes one. Undefined only where gh says there is no login: it ends with 4 (`gh help
 * exit-codes`), or GitHub answers 401; and for a login that is no name. A time limit, another end
 * without an answer and any other status are a failure, with gh's or GitHub's words: GitHub out of
 * reach is not a person without a login.
 */
export async function personLogin(ctx: Ctx): Promise<string | undefined> {
  const result = await ctx.gh.run(['api', '-i', '--method', 'GET', 'user']);
  const asked = 'GitHub could not be asked who you are';
  // A name of the checkout's own needs nobody to be asked: the way on where GitHub stays out of reach.
  const named = { steps: [step(`If that lasts, name this checkout yourself, as a line \`instance: <name>\` in ${LOCAL_PATH}; then nobody is asked.`)] };
  if (result.timedOut) throw new Failure(`${asked}: gh api user reached its time limit`, named);
  if (!/^HTTP\/[0-9.]+ [0-9]{3}/.test(result.stdout)) {
    if (result.code === 4) return undefined;
    const said = result.stderr.trim().split('\n').slice(-3).join(' ') || '(gh said nothing)';
    throw new Failure(`${asked}: gh api user: ${describeEnd(result)}: ${said}`, named);
  }
  const { status, body } = parseIncluded(result.stdout);
  if (status === 401) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    data = undefined;
  }
  if (status !== 200) throw new Failure(`${asked}: HTTP ${status}${errorMessage(data)}`, named);
  const login = typeof data === 'object' && data !== null && 'login' in data ? (data as { login: unknown }).login : undefined;
  // By the login's own form (fr.ts), not the wider one of a name a person sets: it goes into
  // `ready_by`, which is checked by the same pattern.
  return typeof login === 'string' && GITHUB_LOGIN.test(login) ? login : undefined;
}

/**
 * This instance's name: `instance` of the local settings, else `autonomous` in autonomous
 * operation, else the person's login. Attended without either nothing is reserved, and both ways
 * out are named. `known`: the login, where the caller asked for it already.
 */
export async function instanceName(ctx: Ctx, repo: Pick<Repo, 'main'>, local: LocalSettings = loadLocal(repo).settings, known?: { readonly login: string | undefined }): Promise<string> {
  if (local.instance !== undefined) return local.instance;
  if (local.operation === 'autonomous') return AUTONOMOUS_INSTANCE;
  const login = known ? known.login : await personLogin(ctx);
  if (login !== undefined) return login;
  throw new NoInstanceName('this checkout has no name among the instances of egon on the repository: gh has no login, and the local settings name no instance (ADR-013 §2.1)', {
    steps: [step('Log in to GitHub, so the name is your login:', 'gh auth login'), step(`Or name this checkout yourself, as a line \`instance: <name>\` in ${LOCAL_PATH}.`)],
  });
}

/** Who works at this checkout: its name, and with `take: mine` the login whose FRs it takes. */
export interface Here {
  readonly instance: string;
  readonly take: LocalSettings['take'];
  /** The person's GitHub login, where it was asked for. */
  readonly login?: string;
}

/**
 * The instance's name and what it takes, with one question to gh at most: the login serves the
 * default name and `take: mine` alike. Autonomous, and with a name of its own and `take: all`,
 * nobody is asked. `take: mine` without a login refuses, with both ways out (ADR-013 §2.1, §2.3).
 */
export async function whoIsHere(ctx: Ctx, repo: Pick<Repo, 'main'>, local: LocalSettings = loadLocal(repo).settings): Promise<Here> {
  if (local.operation === 'autonomous') return { instance: local.instance ?? AUTONOMOUS_INSTANCE, take: local.take };
  if (local.take === 'all' && local.instance !== undefined) return { instance: local.instance, take: 'all' };
  const login = await personLogin(ctx);
  if (local.take === 'mine' && login === undefined) {
    throw new NoPersonLogin('this checkout takes the FRs its person moved to ready/ (take: mine), and gh has no login to tell whose they are (ADR-013 §2.3)', {
      steps: [step('Log in to GitHub:', 'gh auth login'), step(`Or let this checkout take every eligible FR, with a line \`take: all\` in ${LOCAL_PATH}.`)],
    });
  }
  const instance = await instanceName(ctx, repo, local, { login });
  return { instance, take: local.take, ...(login === undefined ? {} : { login }) };
}
