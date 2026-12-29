// Drafts egon put aside (FR 0056; Boris, 2026-12-24; ADR-003 §2.3). Once `egon ready` has opened the
// pull request that moves a draft to ready/, a draft only this checkout has leaves draft/ at once,
// so that the checkout is clean. The pull request does not carry all of it (`## Review record` and
// `## Blocked` stay behind), so egon keeps the whole draft, byte for byte, in its state directory:
// `<state>/drafts-aside/<file name>.<hash>.md` and beside it a record `.json` of where the draft
// lay and of its pull request.
//
// The draft is in one of the two places at every moment, also when egon is ended in between: the
// copy is written and read back before the file goes, and the file is back before the copy goes. A
// record without its copy is nothing put aside: the record is written first and goes last.
//
// What becomes of a copy: forgotten once the base has had the text its pull request carried; back in
// draft/ when that was closed without a merge, or when the person asks (`egon ready --back <id>`).
// Where egon cannot tell, the merge had another text, or the base got the FR another way since, the
// copy stays, and egon says where it is.
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, constants, existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import type { Ctx } from './context.ts';
import { blobId, forgetMoved, hasText, landed, rememberMoved } from './drafts.ts';
import { errorText, Failure, Refused } from './errors.ts';
import type { GitHub } from './github/client.ts';
import type { Profile } from './profile.ts';
import { fetchOrigin, loadBaseProfile, type Repo } from './repo.ts';
import { stateDirOf, stateModes, writeAtomic } from './state.ts';
import { localFrPaths } from './store.ts';

export interface AsideDraft {
  readonly id: string;
  /** Where the draft lay, relative to the root of the checkout, and its file mode there. */
  readonly path: string;
  readonly mode: number;
  /** Of the draft's bytes. */
  readonly sha256: string;
  /** Where the pull request puts the FR in ready/, and the git blob id of exactly that text. */
  readonly target: string;
  readonly blob: string;
  /** The base branch, and its commit the pull request started from: only what the base has since can be its merge. */
  readonly base: string;
  readonly since: string;
  readonly pr: number;
  readonly url: string;
  readonly branch: string;
  readonly at: string;
  /** The copy, absolute; not in the record, but where the record lies. */
  readonly copy: string;
}

const asideDir = (repo: Repo) => join(repo.stateDir, 'drafts-aside');
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const isCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException).code === code;

/** Where a copy lies, as egon names it to the person: relative to their checkout. */
export const shownCopy = (repo: Repo, a: AsideDraft): string => relative(repo.main, a.copy);

/** The drafts put aside in this checkout, the newest first. */
export function readAside(repo: Repo): AsideDraft[] {
  const dir = asideDir(repo);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found: AsideDraft[] = [];
  for (const name of names) {
    const copy = join(dir, name.replace(/\.json$/, '.md'));
    if (!name.endsWith('.json') || !existsSync(copy)) continue;
    try {
      found.push({ ...(JSON.parse(readFileSync(join(dir, name), 'utf8')) as AsideDraft), copy });
    } catch {
      // Unreadable: the copy beside it stays where it is.
    }
  }
  return found.sort((a, b) => b.at.localeCompare(a.at) || a.path.localeCompare(b.path));
}

function forget(a: AsideDraft): void {
  rmSync(a.copy, { force: true });
  for (const left of ['.tmp', '.back']) rmSync(`${a.copy}${left}`, { force: true });
  rmSync(a.copy.replace(/\.md$/, '.json'), { force: true });
}

/**
 * Puts the draft at `move.path` aside, whose pull request is open. Returns why it stays in the
 * checkout instead: `changed` since egon read it, or why no copy could be kept.
 */
export async function putAside(ctx: Ctx, repo: Repo, move: { id: string; path: string; bytes: Buffer; target: string; text: string; base: string; since: string; pr: number; url: string; branch: string }): Promise<{ stays: 'changed' } | { stays: 'unkept'; why: string } | undefined> {
  const file = join(repo.main, move.path);
  const dir = asideDir(repo);
  const hash = sha256(move.bytes);
  const copy = join(dir, `${basename(move.path, '.md')}.${hash.slice(0, 12)}.md`);
  let draft: AsideDraft | undefined;
  try {
    const { id, path, target, base, since, pr, url, branch } = move;
    draft = { id, path, mode: (statSync(file, { throwIfNoEntry: false })?.mode ?? 0o644) & 0o777, sha256: hash, target, blob: blobId(move.text), base, since, pr, url, branch, at: ctx.now().toISOString(), copy };
    const modes = stateModes(repo);
    stateDirOf(repo, dir);
    const { copy: _place, ...record } = draft;
    writeAtomic(copy.replace(/\.md$/, '.json'), `${JSON.stringify(record, null, 2)}\n`, modes.file);
    // Flushed to the disk before the file in draft/ goes.
    writeFileSync(`${copy}.tmp`, move.bytes, { mode: modes.file, flush: true });
    renameSync(`${copy}.tmp`, copy);
    if (!readFileSync(copy).equals(move.bytes)) throw new Failure('the copy does not read back as it was written');
    // One the person staged would stay in git's index, as a file that is gone.
    await ctx.git.run(['update-index', '--force-remove', '--', move.path], { cwd: repo.main });
    // Compared and removed back to back, with nothing awaited in between: what the person saved
    // until now stays theirs. One they removed meanwhile leaves nothing to take out; the copy stays.
    if (existsSync(file) && !readFileSync(file).equals(move.bytes)) {
      forget(draft);
      return { stays: 'changed' };
    }
    rmSync(file, { force: true });
  } catch (error) {
    // Only while the draft is still in the checkout: else the copy is all there is.
    try {
      if (draft && existsSync(file)) forget(draft);
    } catch {
      // A copy too many loses nothing.
    }
    return { stays: 'unkept', why: errorText(error).split('\n')[0] ?? '' };
  }
  // It is no file of the checkout any more (drafts.ts): another one at its path is not this draft.
  try {
    forgetMoved(repo, move.path);
  } catch {
    // Aside all the same; a record of a file that is gone settles itself.
  }
  return undefined;
}

/**
 * Lays the draft back at its path, byte for byte, never over a file that lies there: `other` then,
 * or `same` where it has the draft's text already (egon was ended before the copy went).
 */
function layBack(repo: Repo, a: AsideDraft): 'back' | 'same' | 'other' {
  const file = join(repo.main, a.path);
  const temp = `${a.copy}.back`;
  mkdirSync(dirname(file), { recursive: true });
  try {
    // One left from an egon that was ended right after the link below is the person's file in draft/
    // itself, by another name: its name goes, and it is never written to.
    rmSync(temp, { force: true });
    // A link appears with its whole content or not at all, and fails where a file lies.
    writeFileSync(temp, readFileSync(a.copy), { flag: 'wx', flush: true });
    chmodSync(temp, a.mode);
    try {
      linkSync(temp, file);
    } catch (error) {
      if (isCode(error, 'EEXIST')) throw error;
      // A file system without hard links, or another one than the state directory's.
      copyFileSync(temp, file, constants.COPYFILE_EXCL);
    }
    return 'back';
  } catch (error) {
    if (!isCode(error, 'EEXIST')) throw error;
    return lstatSync(file).isFile() && readFileSync(file).equals(readFileSync(a.copy)) ? 'same' : 'other';
  } finally {
    rmSync(temp, { force: true });
  }
}

/** What became of the pull request of a draft put aside. */
export type Standing =
  /** The base has had exactly the text it carried. */
  | { readonly is: 'landed' }
  | { readonly is: 'open' }
  /** Closed without a merge. */
  | { readonly is: 'closed' }
  /** Closed without a merge, and the base got the FR by another pull request since. */
  | { readonly is: 'superseded' }
  /** Merged, and the base never had the text as this checkout proposed it. */
  | { readonly is: 'reworded' }
  | { readonly is: 'unknown'; readonly why: string };

/**
 * Whether the base got FR `a.id` since the pull request of this draft was opened: into ready/, or
 * into done/ straight from a conversation, whatever became of it. That one was not this draft's, so
 * the draft is an older text of the FR (or its ID is another FR's by now).
 */
async function superseded(ctx: Ctx, repo: Repo, profile: Profile, a: AsideDraft): Promise<boolean> {
  const paths = ['ready', 'done'].map((s) => `:(glob)${profile.paths.features}/${s}/**/${a.id}-*.md`);
  const log = await ctx.git.run(['log', '--format=%H', '-n', '1', `${a.since}..origin/${profile.base}`, '--', ...paths], { cwd: repo.main });
  return log.code === 0 && log.stdout.trim() !== '';
}

/**
 * The draft put aside of FR `id` that the base does not have yet, for a checkout without a changed
 * text of the FR. `basePath` is where the base has the FR, if it does. Its text in draft/ or
 * blocked/ is the one from before the draft (a blocked FR moved to draft/ and corrected there), and
 * is neither built nor proposed; once the base got the FR by a merge since, its text is the newer one.
 */
export async function asideInstead(ctx: Ctx, repo: Repo, profile: Profile, id: string, basePath: string | undefined): Promise<AsideDraft | undefined> {
  if (basePath && !['draft', 'blocked'].some((s) => basePath.startsWith(`${profile.paths.features}/${s}/`))) return undefined;
  const a = readAside(repo).find((x) => x.id === id);
  return a && !(basePath && (await superseded(ctx, repo, profile, a))) ? a : undefined;
}

interface Pull {
  readonly state: string;
  readonly merged_at: string | null;
  readonly merge_commit_sha: string | null;
}

/** Each draft put aside and how it stands. GitHub is asked only where the base does not have its text. */
export async function asideStandings(ctx: Ctx, repo: Repo, profile: Profile, connect: () => Promise<GitHub>, drafts: readonly AsideDraft[] = readAside(repo)): Promise<{ draft: AsideDraft; standing: Standing }[]> {
  let client: GitHub | undefined;
  // Out of reach for one draft is out of reach for all: asked once, not once per draft.
  let down: string | undefined;
  const why = (error: unknown) => errorText(error).split('\n')[0] ?? '';
  const standing = async (a: AsideDraft): Promise<Standing> => {
    if (await landed(ctx, repo, profile, a)) return { is: 'landed' };
    if (down !== undefined) return { is: 'unknown', why: down };
    let pull: { status: number; data: Pull };
    try {
      client ??= await connect();
      pull = await client.request<Pull>('GET', client.path(`pulls/${a.pr}`));
    } catch (error) {
      down = why(error);
      return { is: 'unknown', why: down };
    }
    if (pull.status !== 200) return { is: 'unknown', why: `HTTP ${pull.status}` };
    if (pull.data.state === 'open') return { is: 'open' };
    if (!pull.data.merged_at) return { is: (await superseded(ctx, repo, profile, a)) ? 'superseded' : 'closed' };
    // What the merge brought is what counts: the commit GitHub names, of a squash, a merge or a
    // rebase alike. Merged after this checkout last fetched, the base does not have it yet.
    const merged = pull.data.merge_commit_sha;
    const onBase = async () => merged !== null && (await ctx.git.run(['merge-base', '--is-ancestor', merged, `origin/${profile.base}`], { cwd: repo.main })).code === 0;
    if (!(await onBase())) {
      try {
        await fetchOrigin(ctx, repo, await client.gitEnv());
      } catch (error) {
        return { is: 'unknown', why: why(error) };
      }
    }
    return { is: merged !== null && (await onBase()) && (await hasText(ctx, repo, merged, a)) ? 'landed' : 'reworded' };
  };
  const all: { draft: AsideDraft; standing: Standing }[] = [];
  for (const draft of drafts) all.push({ draft, standing: await standing(draft) });
  return all;
}

/** Forgets every copy whose text the base has had, without a word and without asking GitHub (`egon run`). */
export async function forgetLanded(ctx: Ctx, repo: Repo, profile: Profile): Promise<void> {
  for (const a of readAside(repo)) if (await landed(ctx, repo, profile, a)) forget(a);
}

/** What egon says of a draft put aside that a person has to know of, and how to go on; nothing for one that is well where it is. */
export function asideTrouble(repo: Repo, a: AsideDraft, s: Standing): { detail: string; fix: string } | undefined {
  const copy = shownCopy(repo, a);
  if (s.is === 'reworded') {
    return { detail: `pull request #${a.pr} of FR ${a.id} was merged with another text than this checkout proposed; your draft stays aside: ${copy}`, fix: `remove it once you don't need it: rm ${copy}; or get it back: egon ready --back ${a.id}` };
  }
  if (s.is === 'superseded') {
    return { detail: `pull request #${a.pr} of FR ${a.id} was closed without a merge, and origin/${a.base} has had FR ${a.id} from elsewhere since; the older draft stays aside: ${copy}`, fix: `remove it once you don't need it: rm ${copy}; or get it back: egon ready --back ${a.id}` };
  }
  if (s.is === 'unknown') {
    return { detail: `the draft of FR ${a.id} stays aside (${copy}): GitHub does not say what became of ${a.url}: ${s.why}`, fix: 'egon sync asks again' };
  }
  return undefined;
}

export interface AsideLine {
  readonly line: string;
  /** The draft is back; else egon only says how it stands. */
  readonly back: boolean;
}

export interface AsideSettled {
  readonly lines: readonly AsideLine[];
  /** The drafts still aside whose pull request is open, the newest first. */
  readonly open: readonly AsideDraft[];
}

/** Settles every draft put aside: forgotten once merged, back in draft/ once closed; what stays for another reason is named. */
export async function settleAside(ctx: Ctx, repo: Repo, profile: Profile, connect: () => Promise<GitHub>): Promise<AsideSettled> {
  const lines: AsideLine[] = [];
  const open: AsideDraft[] = [];
  const standings = await asideStandings(ctx, repo, profile, connect);
  for (const { draft: a, standing } of standings) {
    if (standing.is === 'landed') forget(a);
    if (standing.is === 'open') open.push(a);
    const trouble = asideTrouble(repo, a, standing);
    if (trouble) lines.push({ line: `${trouble.detail}; ${trouble.fix}`, back: false });
    if (standing.is !== 'closed') continue;
    const closed = `pull request #${a.pr} of FR ${a.id} was closed without a merge`;
    // One of the same FR proposed since is the person's current draft: the older does not take its place.
    const newer = standings.find((x) => x.draft !== a && x.draft.id === a.id && x.draft.at > a.at && x.standing.is !== 'landed')?.draft;
    if (newer) {
      lines.push({ line: `${closed}, and you proposed a newer draft since (${shownCopy(repo, newer)}): the older one stays aside: ${shownCopy(repo, a)}; remove it once you don't need it: rm ${shownCopy(repo, a)}`, back: false });
      continue;
    }
    try {
      // The FR written anew under another title lies in its place too: two drafts with one ID would
      // leave open which of them egon ready takes.
      const anew = localFrPaths(repo, profile.paths.features).find((path) => path !== a.path && path.startsWith(`${profile.paths.features}/draft/`) && basename(path).startsWith(`${a.id}-`));
      if (anew || layBack(repo, a) === 'other') {
        lines.push({ line: `${closed}, but another file lies ${anew ? `in its place: ${anew}` : `at ${a.path}`}: egon leaves it, and your draft stays aside: ${shownCopy(repo, a)}; move that file away, then egon ready --back ${a.id}`, back: false });
        continue;
      }
    } catch (error) {
      lines.push({ line: `${closed}, but its draft could not be put back (${errorText(error).split('\n')[0] ?? ''}); it stays aside: ${shownCopy(repo, a)}`, back: false });
      continue;
    }
    forgetMoved(repo, a.path);
    forget(a);
    lines.push({ line: `${closed}: its draft is back in this checkout (${a.path})`, back: true });
  }
  return { lines, open };
}

/** How one draft stands, as well as can be told now: with origin out of reach, by the base as last fetched. */
async function standingNow(ctx: Ctx, repo: Repo, connect: (profile: Profile) => Promise<GitHub>, a: AsideDraft): Promise<Standing> {
  try {
    const { profile } = await fetchOrigin(ctx, repo).then(
      () => loadBaseProfile(ctx, repo),
      () => loadBaseProfile(ctx, repo, { base: a.base }),
    );
    const [one] = await asideStandings(ctx, repo, profile, () => connect(profile), [a]);
    if (one) return one.standing;
  } catch (error) {
    // Also a profile this release cannot read: the draft is the person's all the same.
    return { is: 'unknown', why: errorText(error).split('\n')[0] ?? '' };
  }
  return { is: 'unknown', why: 'no answer' };
}

/**
 * `egon ready --back <id>`: the draft of FR `id` is an ordinary file of the checkout again; GitHub is
 * only read. It needs nothing but the copy: what cannot be reached or read changes only what egon
 * can say of the pull request.
 */
export async function bringBack(ctx: Ctx, repo: Repo, connect: (profile: Profile) => Promise<GitHub>, id: string): Promise<string[]> {
  const a = readAside(repo).find((x) => x.id === id);
  if (!a) throw new Refused(`no draft of FR ${id} is aside in this checkout`);
  const occupied = () => new Refused(`a file lies at ${a.path} already, and egon never overwrites it; the draft of FR ${id} stays aside: ${shownCopy(repo, a)}\nmove that file away, then egon ready --back ${id}`);
  if (lstatSync(join(repo.main, a.path), { throwIfNoEntry: false })) throw occupied();
  const standing = await standingNow(ctx, repo, connect, a);
  // While its pull request may still be merged, it leaves the checkout then, unchanged (drafts.ts).
  if (standing.is === 'open' || standing.is === 'landed' || standing.is === 'unknown') {
    rememberMoved(repo, { id: a.id, path: a.path, sha256: a.sha256, target: a.target, blob: a.blob, at: a.at, since: a.since, branch: a.branch, pr: a.pr });
  } else forgetMoved(repo, a.path);
  if (layBack(repo, a) === 'other') {
    forgetMoved(repo, a.path);
    throw occupied();
  }
  forget(a);
  const lines = [`the draft of FR ${id} is back in this checkout (${a.path})`];
  const change = `a change to the draft is not in it: to propose the changed draft, close it, then egon ready ${id}`;
  if (standing.is === 'open') lines.push(`its pull request is open: ${a.url}; ${change}`);
  if (standing.is === 'landed') lines.push(`origin/${a.base} has had its text: egon sync removes it again, as long as it's unchanged`);
  if (standing.is === 'unknown') lines.push(`GitHub does not say whether its pull request ${a.url} is still open (${standing.why}); while it is, ${change}`);
  return lines;
}
