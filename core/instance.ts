// An instance of egon and its name (ADR-013 §2.1): one checkout with its run state, and whatever
// works on that run state. The name is for people: it says in a reservation, in notices and in
// `egon status` who holds an FR. No rule goes by it; "this reservation is mine" goes by the
// commit in the run state (reservation.ts).
import type { Ctx } from './context.ts';
import { EgonError, Refused, step } from './errors.ts';
import { GitHub } from './github/client.ts';
import { INSTANCE_NAME, LOCAL_PATH, loadLocal, type LocalSettings } from './local.ts';
import type { Repo } from './repo.ts';

/** The name of an autonomous Mac's instance, where `instance` names no other. */
export const AUTONOMOUS_INSTANCE = 'autonomous';

/**
 * The GitHub login of the person at this checkout, from their own `gh` login, also where the core
 * acts as the app: an installation token gets 403 from `GET user` (live, 2026-12-18), so this
 * never passes one. Undefined without a login, or with one that is no name.
 */
export async function personLogin(ctx: Ctx): Promise<string | undefined> {
  // `user` is no path of a repository: the client's repository does not matter here.
  const person = new GitHub(ctx, { owner: '', name: '' }, async () => undefined);
  try {
    const r = await person.request<{ login?: unknown }>('GET', 'user');
    const login = r.status === 200 && typeof r.data === 'object' && r.data !== null ? r.data.login : undefined;
    return typeof login === 'string' && INSTANCE_NAME.test(login) ? login : undefined;
  } catch (error) {
    // gh without a login ends without an HTTP answer: that is "no login", not a broken run.
    if (error instanceof EgonError) return undefined;
    throw error;
  }
}

/**
 * This instance's name: `instance` of the local settings, else `autonomous` in autonomous
 * operation, else the person's login. Attended without either nothing is reserved, and both ways
 * out are named.
 */
export async function instanceName(ctx: Ctx, repo: Pick<Repo, 'main'>, local: LocalSettings = loadLocal(repo).settings): Promise<string> {
  if (local.instance !== undefined) return local.instance;
  if (local.operation === 'autonomous') return AUTONOMOUS_INSTANCE;
  const login = await personLogin(ctx);
  if (login !== undefined) return login;
  throw new Refused('this checkout has no name among the instances of egon on the repository: gh has no login, and the local settings name no instance (ADR-013 §2.1)', {
    steps: [step('Log in to GitHub, so the name is your login:', 'gh auth login'), step(`Or name this checkout yourself, as a line \`instance: <name>\` in ${LOCAL_PATH}.`)],
  });
}
