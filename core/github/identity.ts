// Which GitHub identity the core acts as (ADR-006 §2.3). identity: user means no preference:
// attended the user's gh login, autonomous the app. identity: app means the app, always.
import { dirname } from 'node:path';
import type { Ctx } from '../context.ts';
import { step, UsageError } from '../errors.ts';
import { loadLocal, LOCAL_PATH, type LocalSettings } from '../local.ts';
import type { Profile } from '../profile.ts';
import type { Repo } from '../repo.ts';
import { SECRET_FORMS } from '../secret.ts';
import { Keychain } from '../wrap/keychain.ts';
import { GitHubApp, readAppKey } from './app.ts';
import { GitHub, originRepoName, type RepoName, type TokenSource } from './client.ts';

export type Operation = 'attended' | 'autonomous';

/** Whether this run acts as the GitHub App. */
export function usesApp(profile: Profile, operation: Operation): boolean {
  return profile.identity === 'app' || operation === 'autonomous';
}

/** The app of the local settings; its key is read at the first call that needs it. */
function appOf(ctx: Ctx, local: LocalSettings): GitHubApp {
  const app = local.app;
  if (!app) {
    throw new UsageError(`identity: app needs app_id and app_key in ${LOCAL_PATH}`, {
      where: `In ${LOCAL_PATH}:`,
      steps: [step(`Name the app's ID and where its key is (${SECRET_FORMS}); /egon:setup guides you through it:`, 'app_id: "<ID>"', 'app_key: keychain')],
    });
  }
  return new GitHubApp(ctx, app.id, () => readAppKey(new Keychain(ctx.config.env), app));
}

/** The app's installation token; the key is read at the first call, the token reused for its hour. */
function appToken(ctx: Ctx, local: LocalSettings, repo: RepoName): TokenSource {
  const github = appOf(ctx, local);
  return async () => (await github.token(repo)).token;
}

/**
 * The login GitHub shows for what an app does: `<slug>[bot]`, the `user.login` of a pull request
 * it opens and the author of the commits it makes (live, 2026-12-18). One per app, not per
 * machine: two Macs with keys of the same app are the same bot.
 */
export function botLogin(slug: string): string {
  return `${slug}[bot]`;
}

/**
 * The GitHub client of a repository as the core acts there: the person's gh login, or the app
 * with its bot's login. Autonomous, the sessions run as the agent user and cannot read the app's
 * key or token (ADR-002 §2.5, ADR-010 §2.5); the app is then the only identity.
 */
export function clientFor(ctx: Ctx, profile: Profile, local: LocalSettings, repo: RepoName): GitHub {
  if (!usesApp(profile, local.operation)) return new GitHub(ctx, repo, async () => undefined);
  const app = appOf(ctx, local);
  return new GitHub(ctx, repo, async () => (await app.token(repo)).token, async () => botLogin((await app.info()).slug));
}

/**
 * The local settings of the repository a command runs in, or undefined outside one. Unlike
 * locateRepo it sets nothing on the git wrapper.
 */
export async function localHere(ctx: Ctx): Promise<{ main: string; local: LocalSettings } | undefined> {
  const r = await ctx.git.run(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: ctx.config.cwd });
  if (r.code !== 0) return undefined;
  const main = dirname(r.stdout.trim());
  return { main, local: loadLocal({ main }).settings };
}

/**
 * Autonomous, the core user has no gh login of its own (ADR-010 §2.2): git reaches origin with
 * the app's token, from the first fetch on, before the profile is read; usesApp needs no profile
 * there. Attended, outside a repository or in one without app settings, gh's own login. Nothing
 * is read before git first reaches a remote. Settings that do not parse give no token: the
 * command reports them itself, not every git call it makes.
 */
export function originToken(ctx: Ctx): TokenSource {
  let source: Promise<TokenSource> | undefined;
  const none: TokenSource = async () => undefined;
  return async () => {
    source ??= (async () => {
      const here = await localHere(ctx).catch(() => undefined);
      if (here?.local.operation !== 'autonomous') return none;
      return appToken(ctx, here.local, await originRepoName(ctx, here));
    })();
    return (await source)();
  };
}

export async function connect(ctx: Ctx, repo: Repo, profile: Profile): Promise<GitHub> {
  const name = await originRepoName(ctx, repo);
  return clientFor(ctx, profile, loadLocal(repo).settings, name);
}
