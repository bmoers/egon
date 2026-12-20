// egon update (Boris, 2026-12-02; ADR-006 §2.6): a person runs it in a clone. When the base pins
// a version this clone does not run, it installs that version with Claude Code's own commands.
// When a newer release exists, it opens a pull request that raises the pin in
// .claude/settings.json and changes nothing else. It never merges that pull request (`.claude/`
// belongs to a code owner), never moves a tag and never runs a workflow.
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Ctx } from '../context.ts';
import { Failure, runIt, step, UsageError } from '../errors.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, followBase, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { LOCAL_PATH, operationOf } from '../local.ts';
import { findShortcut, renewShortcut, shimTemplate } from '../shortcut.ts';
import { shellWord, yourTurn, type TurnStep } from '../text.ts';
import { propose } from './propose.ts';

const SETTINGS = '.claude/settings.json';
/** The repository is its own marketplace `egon` with the plugin `egon` (README, Installation). */
const MARKETPLACE = 'egon';
const PLUGIN = 'egon@egon';
const TAG = /^v([0-9]+)\.([0-9]+)\.([0-9]+)$/;

export interface Pin {
  /** owner/name on GitHub. */
  readonly repo: string;
  /** The release tag, vX.Y.Z. */
  readonly ref: string;
}

/** The marketplace `egon` in the project settings: where it comes from and which tag. */
export function readPin(text: string): Pin | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${SETTINGS} is not valid JSON: ${(error as Error).message}`);
  }
  const source = (data as { extraKnownMarketplaces?: Record<string, { source?: Record<string, unknown> }> } | null)?.extraKnownMarketplaces?.[MARKETPLACE]?.source;
  const repo = source?.['repo'];
  const ref = source?.['ref'];
  if (source?.['source'] !== 'github' || typeof repo !== 'string' || typeof ref !== 'string') return undefined;
  return { repo, ref };
}

/** Where egon cannot raise the pin safely itself. */
const byHand = { steps: [step(`Raise the pin in ${SETTINGS} by hand, in a pull request.`)] };

/** The settings with only the pin of egon raised to `to`, byte for byte otherwise. */
export function raisePin(text: string, to: string): string {
  const pin = readPin(text);
  if (!pin) throw new UsageError(`${SETTINGS} pins no egon marketplace`);
  const pattern = new RegExp(`"ref"\\s*:\\s*"${pin.ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'g');
  const count = text.match(pattern)?.length ?? 0;
  if (count !== 1) throw new Failure(`"ref": "${pin.ref}" is in ${SETTINGS} ${count} times`, byHand);
  const next = text.replace(pattern, (match) => match.replace(pin.ref, to));
  const expected = JSON.parse(text) as { extraKnownMarketplaces: Record<string, { source: Record<string, unknown> }> };
  const source = expected.extraKnownMarketplaces[MARKETPLACE]?.source;
  if (source) source['ref'] = to;
  if (!isDeepStrictEqual(JSON.parse(next), expected)) throw new Failure(`raising the pin would change more than the ref in ${SETTINGS}`, byHand);
  return next;
}

function tagNumbers(tag: string): number[] {
  return (TAG.exec(tag) ?? []).slice(1).map(Number);
}

/** Positive when `a` is the newer release. */
export function compareTags(a: string, b: string): number {
  const [x, y] = [tagNumbers(a), tagNumbers(b)];
  for (let i = 0; i < 3; i += 1) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** The newest release tag vX.Y.Z in the output of `git ls-remote --tags`. */
export function newestTag(lsRemote: string): string | undefined {
  const tags = lsRemote
    .split('\n')
    .map((line) => line.split('\t')[1]?.replace(/^refs\/tags\//, '') ?? '')
    .filter((tag) => TAG.test(tag));
  return tags.sort(compareTags).at(-1);
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

interface InstalledEntry {
  readonly scope?: string;
  readonly projectPath?: string;
  readonly installPath?: string;
  readonly version?: string;
}

/** Claude Code's record of egon for the project at `top` (installed_plugins.json). */
function installedEntry(configDir: string, top: string): InstalledEntry | undefined {
  const file = join(configDir, 'plugins', 'installed_plugins.json');
  if (!existsSync(file)) return undefined;
  let data: { plugins?: Record<string, InstalledEntry[]> };
  try {
    data = JSON.parse(readFileSync(file, 'utf8')) as typeof data;
  } catch (error) {
    throw new Failure(`cannot read ${file}: ${(error as Error).message}`);
  }
  return (data.plugins?.[PLUGIN] ?? []).find((e) => e.scope === 'project' && e.projectPath !== undefined && real(e.projectPath) === real(top));
}

/** Where Claude Code installed egon for the project at `top`. */
export function installedPath(configDir: string, top: string): string | undefined {
  return installedEntry(configDir, top)?.installPath;
}

/** The version Claude Code installed for the project at `top` (installed_plugins.json). */
export function installedVersion(configDir: string, top: string): string | undefined {
  const entry = installedEntry(configDir, top);
  if (!entry) return undefined;
  if (entry.version) return entry.version;
  const manifest = entry.installPath ? join(entry.installPath, '.claude-plugin', 'plugin.json') : '';
  return manifest && existsSync(manifest) ? (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }).version : undefined;
}

/** Claude Code's configuration directory, with plugins/installed_plugins.json. */
export function claudeConfigDir(ctx: Ctx): string {
  return ctx.config.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');
}

/**
 * The version of egon running from `pluginRoot` when that is an installed release, a copy in
 * Claude Code's plugin cache; undefined from a working tree (a person developing egon).
 */
export function runningRelease(pluginRoot: string, configDir: string): string | undefined {
  const cache = real(join(configDir, 'plugins', 'cache'));
  const root = real(pluginRoot);
  if (!root.startsWith(`${cache}/`)) return undefined;
  const manifest = join(root, '.claude-plugin', 'plugin.json');
  if (!existsSync(manifest)) return undefined;
  const version = (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: unknown }).version;
  return typeof version === 'string' ? version : undefined;
}

/** The pin of egon on the base, or undefined when the base pins none or its settings do not read. */
export async function basePin(ctx: Ctx, repo: Repo, base: string): Promise<Pin | undefined> {
  const bytes = await readAtRef(ctx, repo, `origin/${base}`, SETTINGS);
  if (!bytes) return undefined;
  try {
    return readPin(bytes.toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * The release tag the base pins when it is not `running`, the installed release this process
 * runs (FR 0013, FR 0030): a merged pin PR changes what the base expects, and this process is
 * still the old code until egon update. Undefined from a working tree (`running` undefined) and
 * for a pin that is no release tag, which is egon update's to refuse.
 */
export async function otherPin(ctx: Ctx, repo: Repo, base: string, running: string | undefined): Promise<{ readonly pinned: string; readonly running: string } | undefined> {
  if (running === undefined) return undefined;
  const pin = await basePin(ctx, repo, base);
  if (!pin || !TAG.test(pin.ref) || pin.ref === `v${running}`) return undefined;
  return { pinned: pin.ref, running: `v${running}` };
}

/** Other clones on this machine with egon installed in another version, whose folder still exists. */
function otherClones(configDir: string, top: string, version: string): { readonly path: string; readonly version: string }[] {
  const file = join(configDir, 'plugins', 'installed_plugins.json');
  if (!existsSync(file)) return [];
  const data = JSON.parse(readFileSync(file, 'utf8')) as { plugins?: Record<string, { scope?: string; projectPath?: string; version?: string }[]> };
  return (data.plugins?.[PLUGIN] ?? [])
    .filter((e) => e.scope === 'project' && e.projectPath !== undefined && real(e.projectPath) !== real(top) && existsSync(e.projectPath) && e.version !== undefined && e.version !== version)
    .map((e) => ({ path: e.projectPath ?? '', version: e.version ?? '' }));
}

export interface UpdateOptions {
  /** Where the release tags come from: GitHub, or a local repository in tests. */
  readonly tagsUrl?: (repo: string) => string;
  /** Claude Code's configuration directory, with plugins/installed_plugins.json. */
  readonly configDir?: string;
  /**
   * The profile wants the GitHub App, and this clone has no settings for it yet (a fresh
   * clone): it installs the pin through the person's own gh login and proposes nothing, since
   * the pin PR is the app's (ADR-006 §2.6; second Mac, 2026-12-05).
   */
  readonly appMissing?: boolean;
  /**
   * This Mac runs the repository autonomously and is set up below the level of the release at
   * `releaseRoot` (ADR-010 §2.11). The command reads it from the Mac; tests replace it.
   */
  readonly hostBehind?: (releaseRoot: string) => Promise<{ readonly project: string; readonly level: number; readonly need: number } | undefined>;
}

/**
 * The daemon follows the pin itself (Boris, 2026-12-06; ADR-010): it installs exactly the
 * release the base pins, in its own clone, as the core user; never a newer one and never a pin
 * PR, which stay a person's (egon update, merged by a code owner). The run has fetched already.
 * Returns what it did; nothing when that release runs already.
 */
export async function installPinned(ctx: Ctx, repo: Repo, profile: Profile, options: { configDir?: string } = {}): Promise<string[]> {
  const base = `origin/${profile.base}`;
  const text = (await readAtRef(ctx, repo, base, SETTINGS))?.toString('utf8');
  const pin = text === undefined ? undefined : readPin(text);
  if (text === undefined || !pin || !TAG.test(pin.ref)) throw new Failure(`${SETTINGS} on ${base} pins no egon release`);
  const configDir = options.configDir ?? claudeConfigDir(ctx);
  // Without a person, only another release of the source this daemon came from: a pin that names
  // another repository is a person's to install (egon host do update), even merged by a code
  // owner (the security review of this change).
  const from = registeredSource(configDir);
  if (!REPO_NAME.test(pin.repo)) throw new Failure(`the pin names '${pin.repo}', which is not a GitHub repository as owner/name`);
  if (from === undefined || from.toLowerCase() !== pin.repo.toLowerCase()) {
    throw new Failure(
      `the pin names ${pin.repo}, and this daemon came from ${from ?? 'no source it can read'}: a new source must be installed by a person`,
      runIt('Install it:', 'egon host do update', 'In your own terminal, in the checkout of the project:'),
    );
  }
  const was = installedVersion(configDir, repo.main);
  if (was === pin.ref.slice(1)) return [];
  return (await install(ctx, repo, profile, pin, text, configDir, was)).lines;
}

/** A GitHub repository as owner/name, never something that reads as a flag. */
const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._][A-Za-z0-9._-]*$/;

/** The repository the marketplace egon was registered from on this machine, for this user. */
export function registeredSource(configDir: string): string | undefined {
  try {
    const data = JSON.parse(readFileSync(join(configDir, 'plugins', 'known_marketplaces.json'), 'utf8')) as Record<string, { source?: { source?: string; repo?: unknown } }>;
    const source = data[MARKETPLACE]?.source;
    return source?.source === 'github' && typeof source.repo === 'string' ? source.repo : undefined;
  } catch {
    return undefined;
  }
}

/** One step of egon update; returns what it did, line by line, for the person. */
export async function update(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, options: UpdateOptions = {}): Promise<string[]> {
  const base = `origin/${profile.base}`;
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const bytes = await readAtRef(ctx, repo, base, SETTINGS);
  const text = bytes?.toString('utf8');
  const pin = text === undefined ? undefined : readPin(text);
  if (text === undefined || !pin) throw new UsageError(`${SETTINGS} on ${base} pins no egon release`, { steps: [step('Pin one first, as the README says under Installation.')] });
  if (!TAG.test(pin.ref)) throw new UsageError(`the pin ${pin.ref} in ${SETTINGS} is not a release tag vX.Y.Z`);

  const configDir = options.configDir ?? claudeConfigDir(ctx);
  const was = installedVersion(configDir, repo.main);
  const url = (options.tagsUrl ?? ((name) => `https://github.com/${name}.git`))(pin.repo);
  const listed = await ctx.git.run(['ls-remote', '--tags', url], { cwd: repo.main, timeoutMs: 60_000 });
  if (listed.code !== 0) throw new Failure(`cannot read the releases of egon from ${url}: ${listed.stderr.trim()}`);
  const newest = newestTag(listed.stdout);

  // Where this clone stands, in three lines; then what egon did; then what is left (FR 0013).
  const state: [string, string][] = [
    ['installed:', was === undefined ? 'none' : `v${was}`],
    [`pinned on ${profile.base}:`, pin.ref],
    ['newest release:', newest ?? 'none'],
  ];
  const width = Math.max(...state.map(([label]) => label.length)) + 2;
  const lines = state.map(([label, value]) => `${label.padEnd(width)}${value}`);
  const next: TurnStep[] = [];
  let merge = false;
  if (was !== pin.ref.slice(1)) {
    const done = await install(ctx, repo, profile, pin, text, configDir, was);
    lines.push(...done.lines);
    next.push(...done.next);
  }
  if (newest && compareTags(newest, pin.ref) > 0 && options.appMissing) {
    lines.push(`${newest} is available. The pin PR is opened as the GitHub App, and this clone has no settings for it yet.`);
    next.push({ say: `Note the app in ${LOCAL_PATH} (app_id and app_key; /egon:setup does it), then propose ${newest}:`, copy: ['egon update'] });
  } else if (newest && compareTags(newest, pin.ref) > 0) {
    const pr = await proposePin(ctx, repo, profile, gh, text, pin, newest);
    lines.push(pr.line, ...pr.closed);
    // The core's clone of an autonomous project is updated through the shortcut, as root.
    const again = operationOf(repo) === 'autonomous' ? 'egon host do update' : 'egon update';
    next.unshift({ say: `On GitHub, merge the pin PR ${pr.url}. Then install ${newest} here:`, copy: [again] });
    merge = true;
  } else {
    // The pin is the newest release: a pin PR still open for it or an older one is stale; the
    // app, which opened it, closes it.
    if (!options.appMissing) lines.push(...(await closeStalePins(gh, profile.base, (tag) => compareTags(tag, pin.ref) <= 0, `Superseded: ${profile.base} pins ${pin.ref} already.`)));
    if (was === pin.ref.slice(1)) lines.push(`egon ${pin.ref} is installed and the newest release.`);
  }
  // The shortcut, one per machine: renewed where the release installed here brings a newer one.
  const at = installedPath(configDir, repo.main);
  const shortcut = findShortcut(ctx.config.env['PATH'] ?? '');
  const renewed = at !== undefined && shortcut !== undefined ? renewShortcut(shortcut, shimTemplate(at)) : undefined;
  if (renewed) lines.push(`Renewed the shortcut ${shortcut} (egon-shim ${renewed.from} → ${renewed.to}).`);
  // What egon host install sets up as root, behind the release installed here (§2.11).
  const behind = at !== undefined ? await options.hostBehind?.(at) : undefined;
  if (behind) {
    next.push({
      say: `This Mac runs ${behind.project} autonomously, set up at level ${behind.level}; egon v${installedVersion(configDir, repo.main) ?? '?'} needs level ${behind.need}. Bring it up to date; it keeps everything else, and sudo may ask for your password:`,
      copy: ['egon host install --yes'],
    });
  }
  // What is left is the person's, last: on GitHub, or in their own terminal.
  return [...lines, ...(next.length > 0 ? yourTurn({ ...(merge ? {} : { where: 'In your own terminal:' }), steps: next }) : [])];
}

/** Claude Code's own two commands (README, A new release), with the person's own setup. */
async function install(ctx: Ctx, repo: Repo, profile: Profile, pin: Pin, baseText: string, configDir: string, was: string | undefined): Promise<{ lines: string[]; next: TurnStep[] }> {
  const path = join(repo.main, SETTINGS);
  const before = existsSync(path) ? readFileSync(path) : undefined;
  const clean = before !== undefined && (await ctx.git.ok(['diff', '--quiet', 'HEAD', '--', SETTINGS], { cwd: repo.main }));
  for (const args of [
    ['plugin', 'marketplace', 'add', `${pin.repo}@${pin.ref}`, '--scope', 'project'],
    ['plugin', 'update', PLUGIN, '--scope', 'project'],
  ]) {
    const r = await ctx.claude.run(args, { cwd: repo.main, env: ctx.config.env, timeoutMs: 300_000 });
    if (r.code !== 0) throw new Failure(`claude ${args.join(' ')} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  }
  const lines: string[] = [];
  const next: TurnStep[] = [];
  // `marketplace add` writes the declaration with the tag into the checkout's settings and may
  // re-sort the keys. When the result is the committed file or the one on the base, put the
  // committed bytes back: a checkout behind the base would otherwise hold the new pin as a local
  // change that `git pull` refuses to overwrite (live, egon.works, 2026-12-02).
  if (before !== undefined && clean) {
    const after = readFileSync(path);
    if (!after.equals(before)) {
      const now = JSON.parse(after.toString('utf8')) as unknown;
      const behind = isDeepStrictEqual(now, JSON.parse(baseText));
      if (behind || isDeepStrictEqual(now, JSON.parse(before.toString('utf8')))) {
        writeFileSync(path, before);
        if (behind && !isDeepStrictEqual(now, JSON.parse(before.toString('utf8')))) {
          // The checkout follows the base where that is safe, as run does after a merge; the
          // core's in /var/egon has nobody to run git pull (live, 2026-12-04).
          const stayed = await followBase(ctx, repo, profile.base);
          if (stayed) next.push({ say: `Bring the new pin into this checkout; it stayed where it was (${stayed}):`, copy: ['git pull'] });
        }
      } else {
        lines.push(`note: claude changed ${SETTINGS} in this clone; look at git diff before you commit anything`);
      }
    }
  }
  const now = installedVersion(configDir, repo.main);
  if (now !== pin.ref.slice(1)) throw new Failure(`after claude plugin update this clone runs ${now ?? 'no egon'}, not ${pin.ref}`, runIt('See what Claude Code has installed:', 'claude plugin list'));
  appendEvent(repo, ctx.now(), { event: 'updated', detail: `${was ?? 'none'} -> ${pin.ref}` });
  lines.unshift(`Installed egon ${pin.ref} in this clone.`);
  // The marketplace is registered per machine: the other clones go on with what they have.
  // There it installs what that clone's base pins, which may still be an older release.
  for (const other of otherClones(configDir, repo.main, pin.ref.slice(1))) {
    next.push({ say: `${other.path} runs v${other.version}. There, egon update installs what that repository pins:`, copy: [`cd ${shellWord(other.path)}`, 'egon update'] });
  }
  return { lines, next };
}

/** A pull request that raises the pin, or the one that is open already. */
/**
 * egon's own pin PRs, open on the base, for a tag `stale` calls old: closed with `word`, their
 * branches deleted (live, 2026-12-04: one for v0.12.0 stayed open beside the one for v0.13.0).
 */
async function closeStalePins(gh: GitHub, base: string, stale: (tag: string) => boolean, word: string): Promise<string[]> {
  const open = await gh.call<{ number: number; html_url: string; head: { ref: string } }[]>('GET', gh.path(`pulls?state=open&base=${encodeURIComponent(base)}&per_page=100`));
  const lines: string[] = [];
  for (const pr of open) {
    const tag = /^chore\/pin-egon-(v\d+\.\d+\.\d+)$/.exec(pr.head.ref)?.[1];
    if (!tag || !stale(tag)) continue;
    await gh.call('POST', gh.path(`issues/${pr.number}/comments`), { body: word }, [201]);
    await gh.call('PATCH', gh.path(`pulls/${pr.number}`), { state: 'closed' });
    await gh.request('DELETE', gh.path(`git/refs/heads/${pr.head.ref}`));
    lines.push(`Closed ${pr.html_url} (pin ${tag}): superseded.`);
  }
  return lines;
}

async function proposePin(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, text: string, pin: Pin, to: string): Promise<{ line: string; url: string; closed: string[] }> {
  const body = [
    `Raises the pin of egon from ${pin.ref} to ${to} in \`${SETTINGS}\`; nothing else changes.`,
    '',
    `What changed: https://github.com/${pin.repo}/compare/${pin.ref}...${to}`,
    '',
    'It changes `.claude/`, which a code owner merges; egon never merges it (ADR-006).',
    `After the merge, run \`egon update\` in each clone: it installs ${to} there.`,
  ].join('\n');
  const proposed = await propose(ctx, repo, profile, gh, { branch: `chore/pin-egon-${to}`, changes: new Map([[SETTINGS, raisePin(text, to)]]), title: `chore: pin egon ${to}`, body });
  const closed = await closeStalePins(gh, profile.base, (tag) => compareTags(tag, to) < 0, `Superseded by ${proposed.url}, which pins ${to}.`);
  if (proposed.existed) return { line: `The PR for ${to} is open: ${proposed.url}`, url: proposed.url, closed };
  appendEvent(repo, ctx.now(), { event: 'pin-proposed', detail: `${pin.ref} -> ${to}: ${proposed.url}` });
  return { line: `Opened ${proposed.url} (pin ${pin.ref} → ${to}).`, url: proposed.url, closed };
}
