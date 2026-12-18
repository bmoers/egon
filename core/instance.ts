// An instance of egon and its name (ADR-013 §2.1): one checkout with its run state, and whatever
// works on that run state. The name is for people: it says in a reservation, in notices and in
// `egon status` who holds an FR. No rule goes by it; "this reservation is mine" goes by the
// commit in the run state (reservation.ts).
import type { Ctx } from './context.ts';
import { Failure, Refused, step } from './errors.ts';
import { errorMessage, parseIncluded } from './github/client.ts';
import { INSTANCE_NAME, LOCAL_PATH, loadLocal, type LocalSettings } from './local.ts';
import type { Repo } from './repo.ts';
import { describeEnd } from './wrap/proc.ts';

/** The name of an autonomous Mac's instance, where `instance` names no other. */
export const AUTONOMOUS_INSTANCE = 'autonomous';

/** No name for this checkout: an ordinary refusal with its ways out, never an unexpected end of a run. */
export class NoInstanceName extends Refused {}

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
  return typeof login === 'string' && INSTANCE_NAME.test(login) ? login : undefined;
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
