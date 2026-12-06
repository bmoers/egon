// Drafts that `egon ready` moved (Boris, 2026-12-06). A draft written in this checkout stays there
// when `egon ready` opens the pull request that moves it to ready/: until that is merged, it is
// the only copy, and the person may still change it. Once the base has the FR (in ready/, done/ or
// blocked/) and the file is unchanged since `egon ready` read it, its content is in git, and egon
// removes it and says so; a file changed since stays, it is the person's. `egon ready`, `egon run`
// and `egon doctor --fix` settle them; `egon doctor` names what is left.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from './context.ts';
import type { Profile } from './profile.ts';
import type { Repo } from './repo.ts';
import { stateDirOf, stateModes, writeAtomic } from './state.ts';
import { listFrPaths } from './store.ts';

export interface MovedDraft {
  readonly id: string;
  /** Relative to the root of the checkout. */
  readonly path: string;
  readonly sha256: string;
  readonly at: string;
}

const FILE = 'moved-drafts.json';
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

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

/** Remembers the draft `egon ready` read, with the hash of the bytes it read. */
export function rememberMovedDraft(repo: Repo, now: Date, id: string, path: string, bytes: Buffer): void {
  const others = readMovedDrafts(repo).filter((d) => d.path !== path);
  writeMovedDrafts(repo, [...others, { id, path, sha256: sha256(bytes), at: now.toISOString() }]);
}

export interface DraftState {
  /** On the base outside draft/, and unchanged here: egon removes these. */
  readonly removable: readonly (MovedDraft & { readonly landed: string })[];
  /** On the base already, but changed in this checkout since egon ready: the person's call. */
  readonly changed: readonly (MovedDraft & { readonly landed: string })[];
  /** The pull request is not merged yet. */
  readonly pending: readonly MovedDraft[];
}

/** Where each remembered draft stands, against `origin/<base>` as fetched; never fetches, never removes. */
export async function movedDraftState(ctx: Ctx, repo: Repo, profile: Profile): Promise<DraftState> {
  const drafts = readMovedDrafts(repo);
  const state = { removable: [] as (MovedDraft & { landed: string })[], changed: [] as (MovedDraft & { landed: string })[], pending: [] as MovedDraft[] };
  if (drafts.length === 0) return state;
  const features = profile.paths.features;
  const draftDir = `${features}/draft/`;
  const onBase = await listFrPaths(ctx, repo, `origin/${profile.base}`, features);
  for (const d of drafts) {
    const file = join(repo.main, d.path);
    if (!existsSync(file)) continue;
    const landed = onBase.find((p) => !p.startsWith(draftDir) && (p.split('/').pop() ?? '').startsWith(`${d.id}-`));
    if (!landed) state.pending.push(d);
    else if (sha256(readFileSync(file)) === d.sha256) state.removable.push({ ...d, landed });
    else state.changed.push({ ...d, landed });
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
  writeMovedDrafts(repo, [...state.changed, ...state.pending].map(({ id, path, sha256: hash, at }) => ({ id, path, sha256: hash, at })));
  return state.removable.map((d) => `removed the draft of FR ${d.id} from this checkout (${d.path}): it's on ${profile.base} as ${d.landed}`);
}
