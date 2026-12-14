// Drafts that `egon ready` moved (Boris, 2026-12-06). A draft written in this checkout stays there
// when `egon ready` opens the pull request that moves it to ready/: until that is merged, it is
// the only copy, and the person may still change it. Once the base has had exactly the text that
// pull request put into ready/, at exactly its path, that pull request is merged, whatever became
// of the FR since (built, done/); then, while the file is unchanged since `egon ready` read it,
// egon removes it and says so. Another FR that lands with the same ID removes nothing. A file
// changed since stays, it is the person's. `egon ready`, `egon run`, `egon sync`
// and `egon doctor --fix` settle them; `egon doctor` names what is left.
//
// A blocked FR a person edited where it lies (ADR-005 §2.2), or a draft on the base edited in
// place, is a change to a tracked file, not a new one (2026-12-14: an edited blocked FR kept
// `egon sync` from following the base after its ready pull request was merged). It is remembered
// the same way, and settled like a spec: egon puts back this checkout's committed version, so that
// `git pull` brings the merged base. Every remembered file goes back to this checkout's commit, and
// only one the commit does not have is removed; for a draft written here, that is the same.
//
// The specs `egon specs` proposed (ADR-011 §2.6) the same way: a spec the person wrote with
// /egon:specs stays in this checkout while its pull request is open. Once the base has had
// exactly its text at its path, and while the file is unchanged, egon puts back the version of
// this checkout's commit (or removes a spec the commit does not have), so that `git pull` brings
// the merged one: git refuses to overwrite a local change, even one equal to what it brings.
// The files of the design `egon ready` and `egon design` proposed (ADR-007 §2.2) the same way.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from './context.ts';
import type { Profile } from './profile.ts';
import { readAtRef, type Repo } from './repo.ts';
import { stateDirOf, stateModes, writeAtomic } from './state.ts';

export interface MovedDraft {
  readonly id: string;
  /** Relative to the root of the checkout: a draft written here, or an FR edited where it lies. */
  readonly path: string;
  /** Of the draft's bytes as `egon ready` read them. */
  readonly sha256: string;
  /** Where the pull request puts the FR in ready/, and the git blob id of exactly that text. */
  readonly target: string;
  readonly blob: string;
  readonly at: string;
  /**
   * A spec `egon specs` proposed (`id` its capability), or a file of the design `egon ready` or
   * `egon design` proposed (`id` the FR or `system`); `target` is then its own path.
   */
  readonly kind?: 'spec' | 'design';
  /** The branch of its pull request. */
  readonly branch?: string;
}

const FILE = 'moved-drafts.json';
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

/** The git blob id of a text, as `git hash-object` makes it. */
export function blobId(text: string | Buffer): string {
  const bytes = Buffer.from(text);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

export function readMovedDrafts(repo: Repo): MovedDraft[] {
  try {
    return JSON.parse(readFileSync(join(repo.stateDir, FILE), 'utf8')) as MovedDraft[];
  } catch {
    // None yet, or unreadable: nothing is removed on a record egon cannot read.
    return [];
  }
}

function writeMovedDrafts(repo: Repo, drafts: readonly MovedDraft[]): void {
  if (drafts.length === 0) {
    rmSync(join(repo.stateDir, FILE), { force: true });
    return;
  }
  stateDirOf(repo, repo.stateDir);
  writeAtomic(join(repo.stateDir, FILE), `${JSON.stringify(drafts, null, 2)}\n`, stateModes(repo).file);
}

/** Remembers the draft `egon ready` read, and the text its pull request puts at `target`. */
export function rememberMovedDraft(repo: Repo, now: Date, move: { id: string; path: string; bytes: Buffer; target: string; text: string }): void {
  const others = readMovedDrafts(repo).filter((d) => d.path !== move.path);
  const entry: MovedDraft = { id: move.id, path: move.path, sha256: sha256(move.bytes), target: move.target, blob: blobId(move.text), at: now.toISOString() };
  writeMovedDrafts(repo, [...others, entry]);
}

/** Remembers a spec `egon specs` read; its pull request from `branch` puts exactly these bytes at its path. */
export function rememberProposedSpec(repo: Repo, now: Date, spec: { capability: string; path: string; bytes: Buffer; branch: string }): void {
  rememberProposedFiles(repo, now, 'spec', spec.capability, spec.branch, [{ path: spec.path, bytes: spec.bytes }]);
}

/** Remembers files of this checkout a pull request from `branch` puts on the base exactly as they are. */
export function rememberProposedFiles(repo: Repo, now: Date, kind: 'spec' | 'design', id: string, branch: string, files: readonly { path: string; bytes: Buffer }[]): void {
  const paths = new Set(files.map((f) => f.path));
  const others = readMovedDrafts(repo).filter((d) => !paths.has(d.path));
  const entries: MovedDraft[] = files.map((f) => ({ id, path: f.path, sha256: sha256(f.bytes), target: f.path, blob: blobId(f.bytes), at: now.toISOString(), kind, branch }));
  writeMovedDrafts(repo, [...others, ...entries]);
}

/** A file a pull request proposed as it lies here (a spec, a file of the design), not a moved draft. */
export function proposedFile(d: MovedDraft): boolean {
  return d.kind === 'spec' || d.kind === 'design';
}

/** The branch of the pull request `egon specs` proposed exactly these bytes at `path` with, if it did. */
export function proposedOn(repo: Repo, path: string, bytes: Buffer): string | undefined {
  return readMovedDrafts(repo).find((d) => d.kind === 'spec' && d.path === path && d.sha256 === sha256(bytes))?.branch;
}

/** The blob id of `path` in this checkout's commit, or undefined where the commit has none. */
export async function headBlob(ctx: Ctx, repo: Repo, path: string): Promise<string | undefined> {
  const r = await ctx.git.run(['rev-parse', '--verify', '--quiet', `HEAD:${path}`], { cwd: repo.main });
  return r.code === 0 ? r.stdout.trim() : undefined;
}

/**
 * Puts back this checkout's committed version of `path`, or removes it where the commit has none.
 * Returns whether the commit had it.
 */
async function backToCommit(ctx: Ctx, repo: Repo, path: string): Promise<boolean> {
  const file = join(repo.main, path);
  const committed = (await headBlob(ctx, repo, path)) === undefined ? undefined : await readAtRef(ctx, repo, 'HEAD', path);
  if (committed) writeFileSync(file, committed);
  else rmSync(file, { force: true });
  return committed !== undefined;
}

/**
 * Whether `origin/<base>` has had exactly the text of the ready pull request at its path. For a
 * spec, also whether its branch is merged: a person may have changed the pull request on GitHub
 * before the merge, and then the base never had the text egon proposed.
 */
async function landed(ctx: Ctx, repo: Repo, base: string, d: MovedDraft): Promise<boolean> {
  if (proposedFile(d) && d.branch) {
    const head = await ctx.git.run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${d.branch}`], { cwd: repo.main });
    if (head.code === 0 && (await ctx.git.run(['merge-base', '--is-ancestor', head.stdout.trim(), `origin/${base}`], { cwd: repo.main })).code === 0) return true;
  }
  const commits = await ctx.git.out(['log', '--format=%H', '-n', '50', `origin/${base}`, '--', d.target], { cwd: repo.main });
  for (const commit of commits.split('\n').filter(Boolean)) {
    const blob = await ctx.git.run(['rev-parse', '--verify', '--quiet', `${commit}:${d.target}`], { cwd: repo.main });
    if (blob.code === 0 && blob.stdout.trim() === d.blob) return true;
  }
  return false;
}

export interface DraftState {
  /** Its pull request merged, and unchanged here: egon puts these back to this checkout's commit. */
  readonly removable: readonly MovedDraft[];
  /** Its pull request merged, but changed in this checkout since egon ready: the person's call. */
  readonly changed: readonly MovedDraft[];
  /** The pull request is not merged yet. */
  readonly pending: readonly MovedDraft[];
  /**
   * Proposed specs among `pending` whose branch is gone from origin, while the base never had
   * their text: the pull request was closed, or merged by squash after a change on GitHub. egon
   * cannot tell which; `egon doctor` names them.
   */
  readonly gone: readonly MovedDraft[];
}

/** Where each remembered draft stands, against `origin/<base>` as fetched; never fetches, never removes. */
export async function movedDraftState(ctx: Ctx, repo: Repo, profile: Profile): Promise<DraftState> {
  const state = { removable: [] as MovedDraft[], changed: [] as MovedDraft[], pending: [] as MovedDraft[], gone: [] as MovedDraft[] };
  for (const d of readMovedDrafts(repo)) {
    const file = join(repo.main, d.path);
    if (!existsSync(file)) continue;
    // A file this checkout's commit has as it stands is no local change any more (pulled, committed
    // or put back by the person): nothing to settle, and forgotten.
    if ((await headBlob(ctx, repo, d.path)) === blobId(readFileSync(file))) continue;
    // A record of a version that kept no target cannot prove the merge: it stays a person's.
    if (!d.target || !d.blob || !(await landed(ctx, repo, profile.base, d))) {
      state.pending.push(d);
      if (proposedFile(d) && d.branch && (await ctx.git.run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${d.branch}`], { cwd: repo.main })).code !== 0) state.gone.push(d);
    }
    else if (sha256(readFileSync(file)) === d.sha256) state.removable.push(d);
    else state.changed.push(d);
  }
  return state;
}

/**
 * Puts every remembered file whose pull request the base has, and which is unchanged, back to this
 * checkout's commit (a draft written here, which the commit does not have, is removed), and
 * forgets the files that are gone; one line for each, the design's files in one. A changed file
 * stays and stays remembered, so `egon doctor` names it.
 */
export async function settleMovedDrafts(ctx: Ctx, repo: Repo, profile: Profile): Promise<string[]> {
  if (readMovedDrafts(repo).length === 0) return [];
  const state = await movedDraftState(ctx, repo, profile);
  const lines: string[] = [];
  const design = { back: 0, gone: 0 };
  for (const d of state.removable) {
    const committed = await backToCommit(ctx, repo, d.path);
    if (d.kind === 'design') {
      design[committed ? 'back' : 'gone'] += 1;
      continue;
    }
    if (d.kind !== 'spec') {
      lines.push(
        committed
          ? `put back the committed version of FR ${d.id} in this checkout (${d.path}): its pull request put your edit on ${profile.base} as ${d.target}, and git pull brings it`
          : `removed the draft of FR ${d.id} from this checkout (${d.path}): its pull request put it on ${profile.base} as ${d.target}`,
      );
      continue;
    }
    lines.push(
      committed
        ? `put back the committed version of the spec ${d.path} in this checkout: its pull request put yours on ${profile.base}, and git pull brings it`
        : `removed the spec ${d.path} from this checkout: its pull request put it on ${profile.base}, and git pull brings it`,
    );
  }
  // The design's files in one line: a screen has an image per viewport and theme.
  if (design.back + design.gone > 0) {
    lines.push(`put back this checkout's committed version of ${design.back + design.gone} file(s) of the design (${design.gone} new ones removed): their pull request put yours on ${profile.base}, and git pull brings them`);
  }
  writeMovedDrafts(repo, [...state.changed, ...state.pending]);
  return lines;
}
