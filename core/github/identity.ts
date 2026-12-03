// Which GitHub identity the core acts as (ADR-006 §2.3). identity: user means no preference:
// attended the user's gh login, autonomous the app. identity: app means the app, always.
import type { Ctx } from '../context.ts';
import { UsageError } from '../errors.ts';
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

export function tokenSource(ctx: Ctx, profile: Profile, local: LocalSettings, repo: RepoName): TokenSource {
  if (local.operation === 'autonomous') {
    // Phase 3: sessions under a user of their own first, so they cannot read the app's key
    // or token (ADR-002 §2.5).
    throw new UsageError('autonomous operation comes with Phase 3; run attended');
  }
  if (!usesApp(profile, local.operation)) return async () => undefined;
  const app = local.app;
  if (!app) throw new UsageError(`identity: app needs app_id and app_key (${SECRET_FORMS}) in ${LOCAL_PATH}`);
  const github = new GitHubApp(ctx, app.id, () => readAppKey(new Keychain(ctx.config.env), app));
  return async () => (await github.token(repo)).token;
}

export async function connect(ctx: Ctx, repo: Repo, profile: Profile): Promise<GitHub> {
  const name = await originRepoName(ctx, repo);
  return new GitHub(ctx, name, tokenSource(ctx, profile, loadLocal(repo).settings, name));
}
