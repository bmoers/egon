// Drafts that `egon ready` moved (Boris, 2026-12-06). A draft written in this checkout stays there
// when `egon ready` opens the pull request that moves it to ready/: until that is merged, it is
// the only copy, and the person may still change it. Once the base has had exactly the text that
// pull request put into ready/, at exactly its path, that pull request is merged, whatever became
// of the FR since (built, done/); then, while the file is unchanged since `egon ready` read it,
// egon removes it and says so. Another FR that lands with the same ID removes nothing. A file
// changed since stays, it is the person's. `egon ready`, `egon run`
// and `egon doctor --fix` settle them; `egon doctor` names what is left.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from './context.ts';
import type { Profile } from './profile.ts';
import type { Repo } from './repo.ts';
import { stateDirOf, stateModes, writeAtomic } from './state.ts';

export interface MovedDraft {
  readonly id: string;
  /** Relative to the root of the checkout. */
  readonly path: string;
  /** Of the draft's bytes as `egon ready` read them. */
  readonly sha256: string;
  /** Where the pull request puts the FR in ready/, and the git blob id of exactly that text. */
  readonly target: string;
  readonly blob: string;
  readonly at: string;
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

/** Whether `origin/<base>` has had exactly the text of the ready pull request at its path. */
async function landed(ctx: Ctx, repo: Repo, base: string, d: MovedDraft): Promise<boolean> {
  const commits = await ctx.git.out(['log', '--format=%H', '-n', '50', `origin/${base}`, '--', d.target], { cwd: repo.main });
  for (const commit of commits.split('\n').filter(Boolean)) {
    const blob = await ctx.git.run(['rev-parse', '--verify', '--quiet', `${commit}:${d.target}`], { cwd: repo.main });
    if (blob.code === 0 && blob.stdout.trim() === d.blob) return true;
  }
  return false;
}

export interface DraftState {
  /** Its pull request merged, and unchanged here: egon removes these. */
  readonly removable: readonly MovedDraft[];
  /** Its pull request merged, but changed in this checkout since egon ready: the person's call. */
  readonly changed: readonly MovedDraft[];
  /** The pull request is not merged yet. */
  readonly pending: readonly MovedDraft[];
}

/** Where each remembered draft stands, against `origin/<base>` as fetched; never fetches, never removes. */
export async function movedDraftState(ctx: Ctx, repo: Repo, profile: Profile): Promise<DraftState> {
  const state = { removable: [] as MovedDraft[], changed: [] as MovedDraft[], pending: [] as MovedDraft[] };
  for (const d of readMovedDrafts(repo)) {
    const file = join(repo.main, d.path);
    if (!existsSync(file)) continue;
    // A record of a version that kept no target cannot prove the merge: it stays a person's.
    if (!d.target || !d.blob || !(await landed(ctx, repo, profile.base, d))) state.pending.push(d);
    else if (sha256(readFileSync(file)) === d.sha256) state.removable.push(d);
    else state.changed.push(d);
  }
  return state;
}

/**
 * Removes every remembered draft whose FR the base has outside draft/ and whose file is unchanged,
 * and forgets the drafts that are gone; one line for each removed. A changed draft stays and stays
 * remembered, so `egon doctor` names it.
 */
export async function settleMovedDrafts(ctx: Ctx, repo: Repo, profile: Profile): Promise<string[]> {
  if (readMovedDrafts(repo).length === 0) return [];
  const state = await movedDraftState(ctx, repo, profile);
  for (const d of state.removable) rmSync(join(repo.main, d.path), { force: true });
  writeMovedDrafts(repo, [...state.changed, ...state.pending]);
  return state.removable.map((d) => `removed the draft of FR ${d.id} from this checkout (${d.path}): its pull request put it on ${profile.base} as ${d.target}`);
}
