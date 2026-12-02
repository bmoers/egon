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
import { Failure, UsageError } from '../errors.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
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

/** The settings with only the pin of egon raised to `to`, byte for byte otherwise. */
export function raisePin(text: string, to: string): string {
  const pin = readPin(text);
  if (!pin) throw new UsageError(`${SETTINGS} pins no egon marketplace`);
  const pattern = new RegExp(`"ref"\\s*:\\s*"${pin.ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'g');
  const count = text.match(pattern)?.length ?? 0;
  if (count !== 1) throw new Failure(`"ref": "${pin.ref}" is in ${SETTINGS} ${count} times; raise the pin by hand`);
  const next = text.replace(pattern, (match) => match.replace(pin.ref, to));
  const expected = JSON.parse(text) as { extraKnownMarketplaces: Record<string, { source: Record<string, unknown> }> };
  const source = expected.extraKnownMarketplaces[MARKETPLACE]?.source;
  if (source) source['ref'] = to;
  if (!isDeepStrictEqual(JSON.parse(next), expected)) throw new Failure(`raising the pin would change more than the ref in ${SETTINGS}; raise it by hand`);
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

/** The version Claude Code installed for the project at `top` (installed_plugins.json). */
export function installedVersion(configDir: string, top: string): string | undefined {
  const file = join(configDir, 'plugins', 'installed_plugins.json');
  if (!existsSync(file)) return undefined;
  let data: { plugins?: Record<string, { scope?: string; projectPath?: string; installPath?: string; version?: string }[]> };
  try {
    data = JSON.parse(readFileSync(file, 'utf8')) as typeof data;
  } catch (error) {
    throw new Failure(`cannot read ${file}: ${(error as Error).message}`);
  }
  const entry = (data.plugins?.[PLUGIN] ?? []).find((e) => e.scope === 'project' && e.projectPath !== undefined && real(e.projectPath) === real(top));
  if (!entry) return undefined;
  if (entry.version) return entry.version;
  const manifest = entry.installPath ? join(entry.installPath, '.claude-plugin', 'plugin.json') : '';
  return manifest && existsSync(manifest) ? (JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }).version : undefined;
}

export interface UpdateOptions {
  /** Where the release tags come from: GitHub, or a local repository in tests. */
  readonly tagsUrl?: (repo: string) => string;
  /** Claude Code's configuration directory, with plugins/installed_plugins.json. */
  readonly configDir?: string;
}

/** One step of egon update; returns what it did, line by line, for the person. */
export async function update(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, options: UpdateOptions = {}): Promise<string[]> {
  const base = `origin/${profile.base}`;
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const bytes = await readAtRef(ctx, repo, base, SETTINGS);
  const text = bytes?.toString('utf8');
  const pin = text === undefined ? undefined : readPin(text);
  if (text === undefined || !pin) throw new UsageError(`${SETTINGS} on ${base} pins no egon release; pin one first (README, Installation)`);
  if (!TAG.test(pin.ref)) throw new UsageError(`the pin ${pin.ref} in ${SETTINGS} is not a release tag vX.Y.Z`);

  const lines: string[] = [];
  const configDir = options.configDir ?? ctx.config.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');
  const was = installedVersion(configDir, repo.main);
  if (was !== pin.ref.slice(1)) lines.push(...(await install(ctx, repo, profile, pin, text, configDir, was)));

  const url = (options.tagsUrl ?? ((name) => `https://github.com/${name}.git`))(pin.repo);
  const listed = await ctx.git.run(['ls-remote', '--tags', url], { cwd: repo.main, timeoutMs: 60_000 });
  if (listed.code !== 0) throw new Failure(`cannot read the releases of egon from ${url}: ${listed.stderr.trim()}`);
  const newest = newestTag(listed.stdout);
  if (!newest || compareTags(newest, pin.ref) <= 0) {
    lines.push(`egon ${pin.ref} is installed and the newest release`);
    return lines;
  }
  lines.push(await proposePin(ctx, repo, profile, gh, text, pin, newest));
  return lines;
}

/** Claude Code's own two commands (README, A new release), with the person's own setup. */
async function install(ctx: Ctx, repo: Repo, profile: Profile, pin: Pin, baseText: string, configDir: string, was: string | undefined): Promise<string[]> {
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
          lines.push(`this checkout is behind origin/${profile.base}; git pull brings the new pin into it`);
        }
      } else {
        lines.push(`note: claude changed ${SETTINGS} in this clone; look at git diff before you commit anything`);
      }
    }
  }
  const now = installedVersion(configDir, repo.main);
  if (now !== pin.ref.slice(1)) throw new Failure(`after claude plugin update this clone runs ${now ?? 'no egon'}, not ${pin.ref}; see claude plugin list`);
  appendEvent(repo, ctx.now(), { event: 'updated', detail: `${was ?? 'none'} -> ${pin.ref}` });
  lines.unshift(`installed egon ${pin.ref} for this clone (was ${was ?? 'none'}); the marketplace is registered per machine, so run egon update in the other clones on this machine too`);
  return lines;
}

/** A pull request that raises the pin, or the one that is open already. */
async function proposePin(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, text: string, pin: Pin, to: string): Promise<string> {
  const body = [
    `Raises the pin of egon from ${pin.ref} to ${to} in \`${SETTINGS}\`; nothing else changes.`,
    '',
    `What changed: https://github.com/${pin.repo}/compare/${pin.ref}...${to}`,
    '',
    'It changes `.claude/`, which a code owner merges; egon never merges it (ADR-006).',
    `After the merge, run \`egon update\` in each clone: it installs ${to} there.`,
  ].join('\n');
  const proposed = await propose(ctx, repo, profile, gh, { branch: `chore/pin-egon-${to}`, changes: new Map([[SETTINGS, raisePin(text, to)]]), title: `chore: pin egon ${to}`, body });
  if (proposed.existed) return `the PR for egon ${to} is open: ${proposed.url}; after its merge, run egon update in each clone`;
  appendEvent(repo, ctx.now(), { event: 'pin-proposed', detail: `${pin.ref} -> ${to}: ${proposed.url}` });
  return `opened ${proposed.url}: egon ${pin.ref} -> ${to}; a code owner merges it; after its merge, run egon update in each clone`;
}
