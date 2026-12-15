// The GitHub App (ADR-006 §2.3, §2.4): a JWT signed with the app's private key (RS256,
// node:crypto), the installation on the repository, and installation tokens of one hour.
// The key comes from the Keychain (app_key: keychain) or from a file only the core's user can
// read (app_key: file:<path>, ADR-010 §2.3); the JWT and the tokens live in memory only. The
// Keychain protects the key against backups and slips, not against processes of the same user:
// that separation is the agent user of operation: autonomous (ADR-010 §2.5).
import { createHash, createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';
import type { Ctx } from '../context.ts';
import { Failure, runIt, step, UsageError } from '../errors.ts';
import { APP_KEY_SERVICE, LOCAL_PATH } from '../local.ts';
import { readSecretFile, type SecretSource } from '../secret.ts';
import type { Keychain } from '../wrap/keychain.ts';
import type { RepoName } from './client.ts';

/** What the core needs of the app; ADR-006 §2.3. Actions: read for CI logs, checked by doctor. */
export const APP_PERMISSIONS: Readonly<Record<string, 'read' | 'write'>> = {
  contents: 'write',
  pull_requests: 'write',
  workflows: 'write',
  checks: 'read',
  statuses: 'read',
  // The state and URL of the test system the CI/CD deployed a commit to (ADR-004 §2.2, ADR-006
  // §2.3). Asked of the installation only in a project with the stage remote (missingPermissions).
  deployments: 'read',
  metadata: 'read',
};

/** What only a project with the stage remote needs; a project without it must not fail on it. */
const REMOTE_ONLY = ['deployments'];

const b64url = (data: Buffer | string) => Buffer.from(data).toString('base64url');

/** The app's JWT: RS256, issued a minute back for clock drift, valid for nine minutes. */
export function appJwt(appId: string, key: KeyObject, now: Date): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: appId }));
  const signature = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key);
  return `${head}.${body}.${b64url(signature)}`;
}

/** Reads a PEM private key; a Failure names what is wrong, never the key. */
export function privateKey(pem: string): KeyObject {
  try {
    const key = createPrivateKey(pem);
    if (key.asymmetricKeyType !== 'rsa') throw new Error(`a ${key.asymmetricKeyType} key, not RSA`);
    return key;
  } catch (error) {
    throw new UsageError(`not the private key of a GitHub App (PEM, RSA): ${(error as Error).message.split('\n')[0]}`);
  }
}

/**
 * The app's key from where app_key names it: the Keychain, where `egon app-key import` stored it
 * base64, or a file that holds the PEM.
 */
export async function readAppKey(keychain: Keychain, app: { readonly id: string; readonly key: SecretSource }): Promise<KeyObject> {
  if (app.key.kind === 'file') return privateKey(readSecretFile(app.key.path));
  const stored = await keychain.read(APP_KEY_SERVICE, app.id);
  if (stored === undefined) {
    throw new UsageError(`the Keychain has no key of GitHub App ${app.id} (${APP_KEY_SERVICE})`, runIt('Import it from the key file GitHub gave you:', 'egon app-key import <file>', 'In your own terminal:'));
  }
  return privateKey(Buffer.from(stored, 'base64').toString('utf8'));
}

export interface AppInfo {
  readonly id: number;
  readonly slug: string;
  readonly name: string;
  /**
   * The login of the user or organization that owns the app; absent for an enterprise's app,
   * which its organizations may install (REST docs, "Get the authenticated app": a Simple User or
   * an Enterprise).
   */
  readonly owner?: string;
}

/**
 * The app is not installed on the repository and belongs to another account. GitHub installs a
 * private app only on the account that owns it ("Making a GitHub App public or private"), and
 * the form of appFormUrl registers it private; GET /app does not say whether it is.
 */
export class ForeignApp extends UsageError {}

/** GitHub logins are case-insensitive. */
const sameAccount = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export interface InstallationToken {
  readonly token: string;
  readonly expiresAt: Date;
  readonly permissions: Readonly<Record<string, string>>;
}

export class GitHubApp {
  readonly #ctx: Ctx;
  readonly #appId: string;
  readonly #key: () => Promise<KeyObject>;
  #cached: { repo: string; token: InstallationToken } | undefined;
  #info: AppInfo | undefined;

  constructor(ctx: Ctx, appId: string, key: () => Promise<KeyObject>) {
    this.#ctx = ctx;
    this.#appId = appId;
    this.#key = key;
  }

  async #jwt(): Promise<string> {
    return appJwt(this.#appId, await this.#key(), this.#ctx.now());
  }

  /** GET /app: proves the key and the App ID belong together. Asked once per instance. */
  async info(): Promise<AppInfo> {
    if (this.#info) return this.#info;
    const r = await this.#ctx.http.github('GET', 'app', await this.#jwt());
    if (r.status !== 200) {
      throw new Failure(`GitHub App ${this.#appId}: GET /app answered ${r.status}`, {
        steps: [step("Check the App ID and the key: the key must be one of that app's (the app's page on GitHub: Credentials, Key pairs).")],
      });
    }
    const d = r.data as { id: number; slug: string; name: string; owner?: { login?: string } | null };
    this.#info = { id: d.id, slug: d.slug, name: d.name, ...(d.owner?.login ? { owner: d.owner.login } : {}) };
    return this.#info;
  }

  /** The installation on the repository (ADR-006 §2.4). */
  async installation(repo: RepoName): Promise<number> {
    const r = await this.#ctx.http.github('GET', `repos/${repo.owner}/${repo.name}/installation`, await this.#jwt());
    if (r.status === 404) {
      // An app of another account is installed here only when public: say so, not just "Install
      // App" (2026-12-14). Should GET /app fail now, the plain "not installed" stays the answer.
      const owner = await this.info().then((info) => info.owner, () => undefined);
      if (owner !== undefined && !sameAccount(owner, repo.owner)) {
        throw new ForeignApp(`GitHub App ${this.#appId} belongs to ${owner}, not to ${repo.owner}`, {
          steps: [
            step(
              `GitHub installs a private app only on the account that owns it, and egon registers its apps as private. Register an app that belongs to ${repo.owner} and name its App ID and key in ${LOCAL_PATH}; \`egon doctor\`, run as you with your gh login, gives the filled-in form, /egon:setup guides you through it. Only a public app can be installed on ${repo.owner} as it is.`,
            ),
          ],
        });
      }
      throw new UsageError(`GitHub App ${this.#appId} is not installed on ${repo.owner}/${repo.name}`, {
        steps: [step(`On the app's page on GitHub: Install App, then install it on ${repo.owner}/${repo.name}.`)],
        again: true,
      });
    }
    if (r.status !== 200) throw new Failure(`GitHub App ${this.#appId}: installation of ${repo.owner}/${repo.name}: HTTP ${r.status}`);
    return (r.data as { id: number }).id;
  }

  /** An installation token, reused until five minutes before it ends. */
  async token(repo: RepoName): Promise<InstallationToken> {
    const key = `${repo.owner}/${repo.name}`;
    const cached = this.#cached;
    if (cached && cached.repo === key && cached.token.expiresAt.getTime() - this.#ctx.now().getTime() > 5 * 60_000) return cached.token;
    const id = await this.installation(repo);
    const r = await this.#ctx.http.github('POST', `app/installations/${id}/access_tokens`, await this.#jwt(), { repositories: [repo.name] });
    if (r.status !== 201) throw new Failure(`GitHub App ${this.#appId}: installation token for ${key}: HTTP ${r.status}`);
    const d = r.data as { token: string; expires_at: string; permissions?: Record<string, string> };
    const token = { token: d.token, expiresAt: new Date(d.expires_at), permissions: d.permissions ?? {} };
    this.#cached = { repo: key, token };
    return token;
  }
}

/**
 * The key's fingerprint as GitHub computes it (docs, "Verifying private keys": SHA-256 of the
 * public key in DER, base64): `SHA256:<base64>`, to compare on the app's page and delete the
 * other keys. Nothing of the private key shows.
 */
export function keyFingerprint(key: KeyObject): string {
  const der = createPublicKey(key).export({ type: 'spki', format: 'der' });
  return `SHA256:${createHash('sha256').update(der).digest('base64')}`;
}

/**
 * The form that registers the app, filled in (docs, "Registering a GitHub App using URL
 * parameters"): under the organization when it owns the repository, so the app belongs to the
 * organization and not to a person; else under the person's account. One app per account or
 * organization, one key per machine (ADR-006 §2.4).
 */
export function appFormUrl(repo: RepoName, ownerType: 'User' | 'Organization', name: string): string {
  const base = ownerType === 'Organization' ? `https://github.com/organizations/${repo.owner}/settings/apps/new` : 'https://github.com/settings/apps/new';
  const params = new URLSearchParams({ name, url: `https://github.com/${repo.owner}/${repo.name}`, public: 'false', webhook_active: 'false' });
  for (const [permission, level] of Object.entries({ ...APP_PERMISSIONS, actions: 'read' })) params.set(permission, level);
  return `${base}?${params.toString()}`;
}

/** Permissions the token lacks, against APP_PERMISSIONS ("write" covers "read"). */
export function missingPermissions(granted: Readonly<Record<string, string>>, remote = false): string[] {
  return Object.entries(APP_PERMISSIONS)
    .filter(([name]) => remote || !REMOTE_ONLY.includes(name))
    .filter(([name, level]) => !(granted[name] === level || (level === 'read' && granted[name] === 'write')))
    .map(([name, level]) => `${name}: ${level}`);
}
