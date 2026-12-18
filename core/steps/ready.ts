// egon id and egon ready (Boris, 2026-12-02; ADR-003 §2.3). A person writes an FR in draft/, alone
// or with /egon:new; `egon id` gives it the next free ID, and `egon ready` opens the pull request
// that moves it to ready/, checked as it will lie there. A person merges that pull request, never
// egon: which FR egon builds next is the owner's call. egon reads FRs only from origin/<base>, so
// the merge is what puts the FR into the queue. A blocked FR a person edited goes back the same
// way, without its Blocked section; an edit made where it lies stays in this checkout until the
// merge, and then goes back to this checkout's commit (drafts.ts).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import { Failure, Refused, runIt, UsageError } from '../errors.ts';
import { FR_FILE_NAME, frPathIn, readFr, SECTION, withoutSections, withReadyBy } from '../fr.ts';
import { personLogin } from '../instance.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { changedOnBaseSince, fetchOrigin, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { blobId, headBlob, rememberMovedDraft, rememberProposedFiles, settleMovedDrafts } from '../drafts.ts';
import { buildFrSet, designAsItWillLie, listFrPaths, loadDesignFiles, loadFrFiles, loadTree, withDesign } from '../store.ts';
import { folderOf, SCREENS, SYSTEM, systemProblems } from '../design.ts';
import { freeBranch, openPull, propose } from './propose.ts';

const name = (path: string) => path.split('/').pop() ?? '';

/** The FR files under the features path of this checkout, drafts not yet committed included. */
export function localFrPaths(repo: Repo, features: string): string[] {
  const root = join(repo.main, features);
  if (!existsSync(root)) return [];
  return (readdirSync(root, { recursive: true, encoding: 'utf8' }) as string[])
    .map((path) => `${features}/${path.split('\\').join('/')}`)
    .filter((path) => FR_FILE_NAME.test(name(path)));
}

/**
 * One above every ID in use: on the base, in this checkout (drafts nobody pushed yet), and on the
 * branches of origin (`fr/<id>`, a blocking PR's `fr/<id>-block`, an open `docs/fr-<id>-ready`, or
 * `docs/frs-<first>-<last>-ready` of several, whose last is the highest).
 * In a repository with several authors, two FRs written at once can still meet; `egon validate`
 * finds that on the base, and `egon ready` refuses it.
 */
export async function nextId(ctx: Ctx, repo: Repo, profile: Profile): Promise<string> {
  const ids = new Set<number>([0]);
  const add = (id: string | undefined) => {
    if (id) ids.add(Number(id));
  };
  for (const path of await listFrPaths(ctx, repo, `origin/${profile.base}`, profile.paths.features)) add(FR_FILE_NAME.exec(name(path))?.[1]);
  for (const path of localFrPaths(repo, profile.paths.features)) add(FR_FILE_NAME.exec(name(path))?.[1]);
  const heads = await ctx.git.out(['ls-remote', '--heads', 'origin'], { cwd: repo.main, timeoutMs: 60_000 });
  for (const line of heads.split('\n')) {
    const m = /\trefs\/heads\/(?:fr\/([0-9]{4})(?:-.*)?|docs\/fr-([0-9]{4})-ready(?:-[0-9]+)?|docs\/frs-[0-9]{4}-([0-9]{4})-ready(?:-[0-9]+)?)$/.exec(line);
    add(m?.[1] ?? m?.[2] ?? m?.[3]);
  }
  const next = Math.max(...ids) + 1;
  if (next > 9999) throw new Failure('no four-digit ID is left');
  return String(next).padStart(4, '0');
}

/** One FR on its way to ready/: where it comes from and the text it will have there. */
interface Move {
  readonly id: string;
  readonly title: string;
  /** Where its text comes from: this checkout's file, else the base's. */
  readonly source: string;
  /** Its file in this checkout, in draft/ or blocked/, if there is one. */
  readonly localPath: string | undefined;
  /** Its file on the base, in draft/ or blocked/, if there is one; the pull request removes it. */
  readonly basePath: string | undefined;
  readonly bytes: Buffer;
  readonly target: string;
  readonly text: string;
  /** The sections that stay behind. */
  readonly dropped: readonly string[];
  readonly withScreens: boolean;
}

/** Finds FR `id` in draft/ or blocked/, in this checkout first, and its text as it will lie in ready/. */
async function findMove(ctx: Ctx, repo: Repo, profile: Profile, id: string, onBaseAll: readonly string[], localAll: readonly string[]): Promise<Move> {
  const features = profile.paths.features;
  const base = `origin/${profile.base}`;
  const draft = `${features}/draft/`;
  // A blocked FR goes back the same way, after a person edited it (ADR-005 §2.2).
  const blocked = `${features}/blocked/`;
  const isId = (path: string) => name(path).startsWith(`${id}-`);
  const movable = (path: string) => path.startsWith(draft) || path.startsWith(blocked);
  const onBase = onBaseAll.filter(isId);
  const elsewhere = onBase.find((path) => !movable(path));
  if (elsewhere) throw new Refused(`FR ${id} is neither a draft nor blocked: ${elsewhere} on ${base}`);
  const basePath = onBase.find(movable);
  // The checkout comes first: the person may have written or changed it without a push, in
  // draft/ or where a blocked FR lies.
  const local = localAll.filter(isId);
  const localPath = local.find((path) => path.startsWith(draft)) ?? local.find((path) => path.startsWith(blocked));
  const source = localPath ?? basePath;
  if (!source) throw new UsageError(`no FR ${id} in draft/ or blocked/ of this checkout or of ${base}`);
  const bytes = localPath ? readFileSync(join(repo.main, localPath)) : await readAtRef(ctx, repo, base, source);
  if (!bytes) throw new Failure(`cannot read ${source}`);
  const read = readFr(source, bytes, features);
  if (!read.fr) throw new Refused(`FR ${id} would not pass in ready/:\n${read.problems.join('\n')}`);
  // In ready/ the FR is the measure: the conversation's record goes (ADR-003 §2.3 no. 10), and so
  // does the reason it was blocked, which the core writes and the checks refuse in ready/.
  return {
    id,
    title: read.fr.meta.title ?? '',
    source,
    localPath,
    basePath,
    bytes,
    target: frPathIn(read.fr, features, 'ready'),
    text: withoutSections(read.fr, [SECTION.reviewRecord, SECTION.blocked]),
    dropped: [SECTION.blocked, SECTION.reviewRecord].filter((title) => read.fr?.sections.some((s) => s.title === title)),
    withScreens: read.fr.meta.design === 'true' && profile.paths.design !== 'off',
  };
}

/** What the pull request's description says of one FR: where it goes, and what stays behind. */
function moveSentence(m: Move, draft: string): { head: string; tail: string } {
  const dropped = m.dropped.length === 0 ? '' : ` Its ${m.dropped.map((title) => (title === SECTION.blocked ? 'Blocked section' : 'review record')).join(' and ')} ${m.dropped.length === 1 ? 'stays' : 'stay'} behind: in ready/ the FR alone is the measure.`;
  const leaves = m.basePath && m.basePath !== m.target && !m.basePath.startsWith(draft) ? ` It leaves \`${m.basePath}\` in the same pull request.` : '';
  return { head: `FR ${m.id} "${m.title}" from \`${m.source}\` to \`${m.target}\``, tail: `${dropped}${leaves}` };
}

/**
 * The open pull requests of other ready branches that carry one of these FRs already: one line
 * each. An FR in two open pull requests would reach the base twice, perhaps with two texts.
 */
async function openElsewhere(ctx: Ctx, repo: Repo, gh: GitHub, branch: string, moves: readonly Move[]): Promise<string[]> {
  const refs = await ctx.git.out(['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/docs/'], { cwd: repo.main });
  const found: string[] = [];
  for (const other of refs.split('\n')) {
    if (other === branch || !/^docs\/frs?-[0-9]{4}(?:-[0-9]{4})?-ready(?:-[0-9]+)?$/.test(other)) continue;
    const carried: string[] = [];
    for (const m of moves) if (await readAtRef(ctx, repo, `origin/${other}`, m.target)) carried.push(m.id);
    if (carried.length === 0) continue;
    const url = await openPull(gh, other);
    if (url) for (const id of carried) found.push(`FR ${id} is in an open pull request already: ${url}`);
  }
  return found;
}

/**
 * The IDs of the FRs the pull request from `branch` puts into ready/, sorted. The name of a
 * branch for several FRs holds only the first and the last ID, so an open one may move others.
 */
async function movedBy(ctx: Ctx, repo: Repo, base: string, branch: string, features: string): Promise<string[]> {
  const out = await ctx.git.out(['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', `${base}...origin/${branch}`, '--', `${features}/ready/`], { cwd: repo.main });
  return out.split('\0').flatMap((path) => FR_FILE_NAME.exec(path.split('/').pop() ?? '')?.[1] ?? []).sort();
}

/**
 * The pull request that moves FRs from draft/ or blocked/ to ready/, or the one that is open
 * already. Several FRs go in one pull request, checked together as they will lie, so an FR that
 * depends on another of them passes (Boris, 2026-12-17); all of them pass, or none is proposed.
 */
export async function ready(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, ...requested: string[]): Promise<string[]> {
  const ids = [...new Set(requested)].sort();
  if (ids.length === 0) throw new UsageError('egon ready takes the ID of at least one FR');
  // Whose the FRs are from now on (ADR-013 §2.2): the person who hands them over, by their own gh
  // login, also where the pull request is the app's. Without one nothing is opened.
  const login = await personLogin(ctx);
  if (login === undefined) throw new Refused('egon ready writes who moved an FR to ready/ (ready_by), and gh has no login to say who you are', runIt('Log in to GitHub, then run egon ready again:', 'gh auth login'));
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  // Drafts an earlier egon ready moved and the base has now: gone from this checkout first.
  const settled = await settleMovedDrafts(ctx, repo, profile);
  const features = profile.paths.features;
  const base = `origin/${profile.base}`;
  const draft = `${features}/draft/`;
  const onBaseAll = await listFrPaths(ctx, repo, base, features);
  const localAll = localFrPaths(repo, features);

  const moves: Move[] = [];
  const refused: Error[] = [];
  for (const id of ids) {
    try {
      moves.push(await findMove(ctx, repo, profile, id, onBaseAll, localAll));
    } catch (error) {
      if (!(error instanceof Refused || error instanceof UsageError)) throw error;
      refused.push(error);
    }
  }
  if (ids.length === 1 && refused[0]) throw refused[0];
  // Before anything is checked: the text in ready/ carries the person's login, replacing one a
  // blocked FR brought along.
  // The one line is all that may change: a `ready_by` written over several lines would leave its
  // other lines behind, where YAML reads them as part of the key above (a wider `touches`, say).
  // So the front matter must mean the same before and after, but for `ready_by`.
  for (const [i, m] of moves.entries()) {
    const text = withReadyBy(m.text, login);
    const before = readFr(m.target, Buffer.from(m.text), features).fr?.meta;
    const after = readFr(m.target, Buffer.from(text), features).fr?.meta;
    if (!before || !after || JSON.stringify({ ...before, readyBy: undefined }) !== JSON.stringify({ ...after, readyBy: undefined })) {
      throw new Refused(`FR ${m.id}: its ready_by cannot be replaced without changing the rest of the front matter; write it as one line, ready_by: <login>, or remove it, then egon ready ${ids.join(' ')}`);
    }
    moves[i] = { ...m, text };
  }
  const together = `no pull request: the ${ids.length} FRs go together or not at all`;
  if (refused.length > 0) throw new Refused([...refused.map((e) => e.message), together].join('\n\n'));

  // Checked together, as they will lie in ready/ against the FRs on the base.
  const files = await loadFrFiles(ctx, repo, base, features);
  for (const m of moves) {
    for (const path of [...files.keys()]) if (name(path) === name(m.target)) files.delete(path);
    files.set(m.target, Buffer.from(m.text));
  }
  let set = buildFrSet(files, profile, await loadTree(ctx, repo, base, profile.paths.specs));
  // The screens go with their FR (ADR-007 §2.2): checked as they will lie, and in the same pull request.
  const screened = moves.filter((m) => m.withScreens).map((m) => m.id);
  const designFiles = new Map<string, Buffer>();
  for (const id of screened) for (const [path, bytes] of await designAsItWillLie(ctx, repo, base, profile, id)) designFiles.set(path, bytes);
  if (screened.length > 0) set = withDesign(set, profile, designFiles, 'this checkout', ['ready']);
  const problems = moves.flatMap((m) => {
    const found = set.problems.get(m.target) ?? [];
    return found.length === 0 ? [] : [`FR ${m.id} would not pass in ready/:\n${found.join('\n')}`];
  });
  if (problems.length > 0) throw new Refused((ids.length === 1 ? problems : [...problems, together]).join('\n\n'));

  const changes = new Map<string, string | Buffer | null>();
  for (const m of moves) {
    changes.set(m.target, m.text);
    if (m.basePath) changes.set(m.basePath, null);
  }
  const designChanged: string[] = [];
  const named = ids.join(', ');
  if (screened.length > 0) {
    const onBase = await loadDesignFiles(ctx, repo, base, profile, screened);
    for (const [path, bytes] of designFiles) {
      if (!onBase.get(path)?.equals(bytes)) {
        changes.set(path, bytes);
        designChanged.push(path);
      }
    }
    // A screen this checkout removed goes from the base too; the system's files only change, never go.
    for (const path of onBase.keys()) {
      if (screened.some((id) => path.startsWith(`${profile.paths.design}/${SCREENS}/${id}/`)) && !designFiles.has(path)) {
        changes.set(path, null);
        designChanged.push(path);
      }
    }
    // Never a version of the system or the screens the base changed since this checkout's commit:
    // it would undo a design merged meanwhile.
    const behind = await changedOnBaseSince(ctx, repo.main, base, designChanged);
    if (behind.length > 0) throw new Refused(`${base} changed ${behind.join(', ')} since this checkout's commit, and this pull request would undo it: egon sync first, then egon ready ${ids.join(' ')}`);
    // The system as it will lie, where the FRs change it.
    if (designChanged.some((p) => p.startsWith(`${profile.paths.design}/${SYSTEM}/`))) {
      const sys = systemProblems(`${profile.paths.design}/${SYSTEM} (this checkout)`, folderOf(designFiles, profile.paths.design, SYSTEM), profile.design);
      if (sys.length > 0) throw new Refused(`the design system, as FR ${named} ${ids.length === 1 ? 'changes' : 'change'} it, would not pass:\n${sys.join('\n')}`);
    }
  }
  const single = moves.length === 1 ? moves[0] : undefined;
  const body = [
    ...(single
      ? [((s) => `Moves ${s.head}, checked as it will lie in ready/ against the FRs on ${base}.${s.tail}`)(moveSentence(single, draft))]
      : [`Moves ${moves.length} FRs to ready/, checked together as they will lie there against the FRs on ${base}:`, '', ...moves.map((m) => ((s) => `- ${s.head}.${s.tail}`)(moveSentence(m, draft)))]),
    '',
    ...(designChanged.length > 0
      ? [`With ${single ? 'its' : 'their'} screens and the changes to the design system (ADR-007 §2.2): ${designChanged.length} file(s) below \`${profile.paths.design}/\`. The images show what the FR${single ? '' : 's'} ask${single ? 's' : ''} for; read them with the requirements.`, '']
      : []),
    `${single ? 'It is' : 'They are'} ${login}'s from here on (\`ready_by\`): with \`take: mine\`, the egon of ${login} builds ${single ? 'it' : 'them'}; one set to \`take: all\`, like an autonomous Mac, builds ${single ? 'it' : 'them'} too.`,
    '',
    `A person merges this pull request; egon never does. Once it is on the base, \`egon run\` takes ${single ? 'the FR when its dependencies are' : 'each FR when its dependencies are'} done; a run that watches sees ${single ? 'it' : 'them'} within two minutes.`,
  ].join('\n');
  const branch = await freeBranch(ctx, repo, gh, single ? `docs/fr-${single.id}-ready` : `docs/frs-${ids[0]}-${ids[ids.length - 1]}-ready`);
  const open = await openPull(gh, branch);
  if (open && !single) {
    const moved = await movedBy(ctx, repo, base, branch, features);
    if (moved.join() !== ids.join()) throw new Refused(`the open pull request ${open} moves FR ${moved.join(', ') || 'none'}, not ${named}\nmerge or close it first, then egon ready ${ids.join(' ')}`);
  }
  if (!open) {
    const elsewhere = await openElsewhere(ctx, repo, gh, branch, moves);
    if (elsewhere.length > 0) throw new Refused(`${elsewhere.join('\n')}\nmerge or close it first, then egon ready ${ids.join(' ')}`);
  }
  const proposed = await propose(ctx, repo, profile, gh, { branch, changes, title: `docs(fr): ${named} to ready`, body });
  // The design's files stay in this checkout until the merge, then go back to its commit (drafts.ts).
  if (!proposed.existed) {
    for (const [i, id] of screened.entries()) {
      const mine = designChanged.flatMap((path) => {
        const bytes = changes.get(path);
        const ownScreen = path.startsWith(`${profile.paths.design}/${SCREENS}/${id}/`);
        const system = path.startsWith(`${profile.paths.design}/${SYSTEM}/`) && i === 0;
        return Buffer.isBuffer(bytes) && (ownScreen || system) ? [{ path, bytes }] : [];
      });
      if (mine.length > 0) rememberProposedFiles(repo, ctx.now(), 'design', id, branch, mine);
    }
  }
  // A draft stays until the merge: it is the only copy while the pull request is open, and the
  // person may change it. egon removes it once the base has it, while it is unchanged. An edit of
  // a file this checkout's commit has (a blocked FR edited where it lies) stays the same way, and
  // goes back to the committed version then: git pull refuses to overwrite a local change.
  // An open pull request keeps what an earlier egon ready pushed: the file is remembered again
  // only while the pull request carries exactly its text. One changed since is not in it, and
  // its record (of what the pull request carries) stays, so the file stays the person's after the
  // merge, and egon doctor names it.
  const kept: string[] = [];
  for (const m of moves) {
    const committed = m.localPath ? await headBlob(ctx, repo, m.localPath) : undefined;
    if (!m.localPath || committed === blobId(m.bytes)) continue;
    const carried = !proposed.existed || (await readAtRef(ctx, repo, `origin/${branch}`, m.target))?.equals(Buffer.from(m.text)) === true;
    if (carried) {
      rememberMovedDraft(repo, ctx.now(), { id: m.id, path: m.localPath, bytes: m.bytes, target: m.target, text: m.text });
      kept.push(
        committed === undefined
          ? `the draft in this checkout stays until the pull request is merged; egon removes it then, as long as it's unchanged (${m.localPath})`
          : `your edit of FR ${m.id} in this checkout stays until the pull request is merged; egon puts back the committed version then, as long as it's unchanged (${m.localPath})`,
      );
    } else {
      kept.push(`${m.localPath} in this checkout is not what the open pull request carries: egon leaves it to you; close the pull request, and egon ready ${ids.join(' ')} opens a new one with it`);
    }
  }
  const frs = single ? `FR ${named}` : `FRs ${named}`;
  // An open pull request gets nothing pushed: what changed here since is not in it.
  if (proposed.existed) return [...settled, `the PR for ${frs} is open: ${proposed.url}${designChanged.length > 0 ? `; this checkout's screens and design as they are now are not in it: close it, and egon ready ${ids.join(' ')} opens a new one with them` : `; merge it, and egon run takes ${single ? 'the FR' : 'the FRs'}`}`, ...kept];
  for (const id of ids) appendEvent(repo, ctx.now(), { event: 'ready-proposed', fr: id, detail: proposed.url });
  return [...settled, `opened ${proposed.url}: ${frs} to ready; a person merges it, and egon run takes ${single ? 'the FR' : 'them'}`, ...kept];
}
