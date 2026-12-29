// egon id and egon ready (Boris, 2026-12-02; ADR-003 §2.3). A person writes an FR in draft/, alone
// or with /egon:new; `egon id` gives it the next free ID, and `egon ready` opens the pull request
// that moves it to ready/, checked as it will lie there. A person merges that pull request, never
// egon: which FR egon builds next is the owner's call. egon reads FRs only from origin/<base>, so
// the merge is what puts the FR into the queue. A blocked FR a person edited goes back the same
// way, without its Blocked section; an edit made where it lies stays in this checkout until the
// merge, and then goes back to this checkout's commit (drafts.ts). A draft only this checkout has
// leaves it once the pull request is open; egon keeps it aside until the merge (aside.ts, FR 0056).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import { errorText, Failure, Refused, runIt, UsageError } from '../errors.ts';
import { asideInstead, putAside, readAside, settleAside, type AsideDraft } from '../aside.ts';
import { FR_FILE_NAME, frPathIn, readFr, SECTION, withoutSections, withReadyBy, type Fr } from '../fr.ts';
import { personLogin } from '../instance.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { changedOnBaseSince, fetchOrigin, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { readFrState } from '../state.ts';
import { blobId, headBlob, rememberMovedDraft, rememberProposedFiles, settleMovedDrafts } from '../drafts.ts';
import { buildFrSet, designAsItWillLie, listFrPaths, loadDesignFiles, loadFrFiles, loadTree, localFrPaths, withDesign } from '../store.ts';
import { folderOf, SCREENS, SYSTEM, systemProblems } from '../design.ts';
import { freeBranch, openPull, propose } from './propose.ts';

const name = (path: string) => path.split('/').pop() ?? '';

/**
 * One above every ID in use: on the base, in this checkout (drafts nobody pushed yet, and those put
 * aside, whose pull request may be closed and its branch gone), and on the branches of origin
 * (`fr/<id>`, a blocking PR's `fr/<id>-block`, an open `docs/fr-<id>-ready`, or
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
  for (const a of readAside(repo)) add(a.id);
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
  const drafts = local.filter((path) => path.startsWith(draft));
  if (drafts.length > 1) throw new Refused(`${drafts.length} drafts of FR ${id} lie in this checkout: ${drafts.join(', ')}; keep the one to propose, and give the other an ID of its own (egon id) or remove it`);
  const localPath = drafts[0] ?? local.find((path) => path.startsWith(blocked));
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
 * The open pull requests of other ready branches that carry one of these FRs already: one entry
 * each. An FR in two open pull requests would reach the base twice, perhaps with two texts.
 */
async function openElsewhere(ctx: Ctx, repo: Repo, gh: GitHub, branch: string, moves: readonly Move[]): Promise<{ line: string; branch: string }[]> {
  const refs = await ctx.git.out(['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin/docs/'], { cwd: repo.main });
  const found: { line: string; branch: string }[] = [];
  for (const other of refs.split('\n')) {
    if (other === branch || !/^docs\/frs?-[0-9]{4}(?:-[0-9]{4})?-ready(?:-[0-9]+)?$/.test(other)) continue;
    const carried: string[] = [];
    for (const m of moves) if (await readAtRef(ctx, repo, `origin/${other}`, m.target)) carried.push(m.id);
    if (carried.length === 0) continue;
    const url = await openPull(gh, other);
    if (url) for (const id of carried) found.push({ line: inOpenPull({ id, url }), branch: other });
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

const inOpenPull = (a: { readonly id: string; readonly url: string }) => `FR ${a.id} is in an open pull request already: ${a.url}`;

/** The text of an FR as `egon ready` lays it into ready/ for the person `login`. */
const readyText = (fr: Fr, login: string) => withReadyBy(withoutSections(fr, [SECTION.reviewRecord, SECTION.blocked]), login);

/** Whether two texts of an FR are the same but for whose it is (`ready_by`). */
const sameFr = (a: string, b: string, login: string) => withReadyBy(a, login) === withReadyBy(b, login);

/**
 * One line for each file of `ids` in this checkout, in draft/ or edited in blocked/, that is not
 * what the open pull request from one of `branches` carries of that FR: whoever is told of the pull
 * request must not take it for their latest text (FR 0056, R3).
 */
async function notCarried(ctx: Ctx, repo: Repo, profile: Profile, branches: readonly string[], ids: readonly string[], login: string): Promise<string[]> {
  const features = profile.paths.features;
  const local = localFrPaths(repo, features);
  const lines = new Set<string>();
  for (const branch of new Set(branches)) {
    const carried = await movedBy(ctx, repo, `origin/${profile.base}`, branch, features);
    for (const id of ids.filter((x) => carried.includes(x))) {
      for (const path of local.filter((p) => name(p).startsWith(`${id}-`))) {
        const bytes = readFileSync(join(repo.main, path));
        const edited = path.startsWith(`${features}/blocked/`) && (await headBlob(ctx, repo, path)) !== blobId(bytes);
        if (!path.startsWith(`${features}/draft/`) && !edited) continue;
        const { fr } = readFr(path, bytes, features);
        const there = fr && (await readAtRef(ctx, repo, `origin/${branch}`, frPathIn(fr, features, 'ready')));
        if (fr && there && sameFr(there.toString('utf8'), readyText(fr, login), login)) continue;
        lines.add(`${path} in this checkout is not what the open pull request carries: the change is not in it, and egon leaves it to you; close the pull request, and egon ready ${ids.join(' ')} opens a new one with it`);
      }
    }
  }
  return [...lines];
}

/** Whether this checkout has a text of FR `id` in draft/ or blocked/ that its commit does not have. */
async function writtenHere(ctx: Ctx, repo: Repo, features: string, id: string, localAll: readonly string[]): Promise<boolean> {
  for (const path of localAll) {
    if (!name(path).startsWith(`${id}-`) || !['draft', 'blocked'].some((s) => path.startsWith(`${features}/${s}/`))) continue;
    if ((await headBlob(ctx, repo, path)) !== blobId(readFileSync(join(repo.main, path)))) return true;
  }
  return false;
}

/** The drafts put aside of `ids` that an open pull request carries and that this checkout has no other text for. */
async function heldAside(ctx: Ctx, repo: Repo, features: string, ids: readonly string[], localAll: readonly string[], open: readonly AsideDraft[]): Promise<AsideDraft[]> {
  const held: AsideDraft[] = [];
  for (const id of ids) {
    const a = open.find((x) => x.id === id);
    if (a && !(await writtenHere(ctx, repo, features, id, localAll))) held.push(a);
  }
  return held;
}

/**
 * Whether the screens of `ids` or the design system, as they are in this checkout now, are not what
 * the pull request from `branch` puts on the base. A file this checkout never changed is no
 * difference where the base went on since its commit.
 */
async function designDiffers(ctx: Ctx, repo: Repo, profile: Profile, branch: string, ids: readonly string[]): Promise<boolean> {
  if (profile.paths.design === 'off') return false;
  const ref = `origin/${branch}`;
  const { features } = profile.paths;
  for (const path of await listFrPaths(ctx, repo, ref, features)) {
    const id = FR_FILE_NAME.exec(name(path))?.[1];
    if (!id || !ids.includes(id)) continue;
    const bytes = await readAtRef(ctx, repo, ref, path);
    if (!bytes || readFr(path, bytes, features).fr?.meta.design !== 'true') continue;
    const there = await loadDesignFiles(ctx, repo, ref, profile, [id]);
    const here = await designAsItWillLie(ctx, repo, ref, profile, id);
    for (const file of new Set([...there.keys(), ...here.keys()])) {
      const mine = here.get(file);
      const theirs = there.get(file);
      if (mine && theirs?.equals(mine)) continue;
      const untouched = (await headBlob(ctx, repo, file)) === (mine && blobId(mine));
      if (untouched && (await changedOnBaseSince(ctx, repo.main, `origin/${profile.base}`, [file])).length > 0) continue;
      return true;
    }
  }
  return false;
}

/** `egon ready` again for drafts put aside: names the pull request that carries exactly these FRs, or refuses with those that carry some. */
async function namePulls(ctx: Ctx, repo: Repo, profile: Profile, ids: readonly string[], held: readonly AsideDraft[], login: string): Promise<string[]> {
  const [first] = held;
  const named = ids.join(', ');
  // Those that are not aside lie in the checkout, where the person may have changed them since.
  const differs = await notCarried(ctx, repo, profile, held.map((a) => a.branch), ids, login);
  const again = [...differs, `merge or close it first, then egon ready ${ids.join(' ')}`].join('\n');
  if (first && held.every((a) => a.pr === first.pr)) {
    const carried = await movedBy(ctx, repo, `origin/${profile.base}`, first.branch, profile.paths.features);
    if (carried.join() === ids.join()) return [openLine(ids, first.url, await designDiffers(ctx, repo, profile, first.branch, ids)), ...differs];
    // The branch these FRs would get is that pull request's: its name has only the first and the last ID.
    if (ids.length > 1 && first.branch.replace(/-ready-[0-9]+$/, '-ready') === readyBranch(ids)) throw new Refused(`the open pull request ${first.url} moves FR ${carried.join(', ') || 'none'}, not ${named}\n${again}`);
  }
  throw new Refused(`${held.map(inOpenPull).join('\n')}\n${again}`);
}

const readyBranch = (ids: readonly string[]) => (ids.length === 1 ? `docs/fr-${ids[0]}-ready` : `docs/frs-${ids[0]}-${ids[ids.length - 1]}-ready`);

/** The pull request of these FRs is open; nothing is pushed to it, so what changed here since is not in it. */
function openLine(ids: readonly string[], url: string, design: boolean): string {
  const one = ids.length === 1;
  return `the PR for ${one ? 'FR' : 'FRs'} ${ids.join(', ')} is open: ${url}${design ? `; this checkout's screens and design as they are now are not in it: close it, and egon ready ${ids.join(' ')} opens a new one with them` : `; merge it, and egon run takes ${one ? 'the FR' : 'the FRs'}`}`;
}

/** Puts a draft aside whose pull request is open now; says so only where it stays in the checkout. */
async function takeOut(ctx: Ctx, repo: Repo, move: Parameters<typeof putAside>[2], ids: readonly string[]): Promise<string | undefined> {
  const unkept = (why: string) => `the draft of FR ${move.id} stays in this checkout (${move.path}): egon could not keep a copy of it (${why})`;
  try {
    rememberMovedDraft(repo, ctx.now(), move);
    const stayed = await putAside(ctx, repo, move);
    if (!stayed) return undefined;
    if (stayed.stays === 'unkept') return unkept(stayed.why);
    return `${move.path} changed since egon ready read it: it stays in this checkout, and the pull request does not have the change; to propose it, close the pull request, then egon ready ${ids.join(' ')}`;
  } catch (error) {
    // The pull request is open: the command goes on, and the draft is where it was.
    return unkept(errorText(error).split('\n')[0] ?? '');
  }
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
  // Of the drafts put aside, those whose pull request was closed are back in draft/ now.
  const aside = await settleAside(ctx, repo, profile, async () => gh);
  settled.push(...aside.lines.map((l) => l.line));
  try {
    return [...settled, ...(await moveToReady(ctx, repo, profile, gh, ids, login, aside.open))];
  } catch (error) {
    // Refused or failed: what was settled before happened all the same, and is said.
    for (const line of settled) ctx.out.print(line);
    throw error;
  }
}

async function moveToReady(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, ids: readonly string[], login: string, asideOpen: readonly AsideDraft[]): Promise<string[]> {
  const features = profile.paths.features;
  const base = `origin/${profile.base}`;
  const draft = `${features}/draft/`;
  const onBaseAll = await listFrPaths(ctx, repo, base, features);
  const localAll = localFrPaths(repo, features);

  // Before anything is checked: what an open pull request carries is not proposed again, and a draft
  // of it may depend on another of it, which the base does not have yet.
  const held = await heldAside(ctx, repo, features, ids, localAll, asideOpen);
  if (held.length > 0) return namePulls(ctx, repo, profile, ids, held, login);

  const moves: Move[] = [];
  const refused: Error[] = [];
  for (const id of ids) {
    try {
      // Its pull request is not known to be open, and its draft could not come back: the base's text
      // is the one from before it.
      const aside = (await writtenHere(ctx, repo, features, id, localAll)) ? undefined : await asideInstead(ctx, repo, profile, id, onBaseAll.find((path) => name(path).startsWith(`${id}-`)));
      if (aside) throw new Refused(`the draft of FR ${id} is still aside, proposed in ${aside.url}, and egon does not propose an older text in its place: get it back with egon ready --back ${id}, then egon ready ${ids.join(' ')}`);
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
  const branch = await freeBranch(ctx, repo, gh, readyBranch(ids));
  const open = await openPull(gh, branch);
  const mergeOrClose = `merge or close it first, then egon ready ${ids.join(' ')}`;
  const differing = (branches: readonly string[]) => notCarried(ctx, repo, profile, branches, ids, login);
  if (open && !single) {
    const moved = await movedBy(ctx, repo, base, branch, features);
    if (moved.join() !== ids.join()) throw new Refused([`the open pull request ${open} moves FR ${moved.join(', ') || 'none'}, not ${named}`, ...(await differing([branch])), mergeOrClose].join('\n'));
  }
  if (!open) {
    const elsewhere = await openElsewhere(ctx, repo, gh, branch, moves);
    // One written anew while the draft put aside is in an open pull request, under another title.
    if (elsewhere.length === 0) elsewhere.push(...asideOpen.filter((a) => ids.includes(a.id)).map((a) => ({ line: inOpenPull(a), branch: a.branch })));
    if (elsewhere.length > 0) throw new Refused([...elsewhere.map((e) => e.line), ...(await differing(elsewhere.map((e) => e.branch))), mergeOrClose].join('\n'));
  }
  // The commit the pull request starts from: its merge is among what the base has after it.
  const since = await ctx.git.out(['rev-parse', base], { cwd: repo.main });
  // One built in conversation stays where it is: the hand-over takes its text from there (ADR-012 §2.4).
  const inConversation = new Set(ids.filter((id) => ((s) => s?.conversation && s.status !== 'complete')(readFrState(repo, id))));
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
  // A draft only this checkout has goes aside now that the pull request is open: egon keeps it
  // whole until that is merged, since the pull request does not carry all of it (aside.ts). It is
  // remembered as a file of the checkout first, so that egon ended before it went, or a copy that
  // cannot be kept, leaves a draft egon removes after the merge. An edit of a file this checkout's
  // commit has (a blocked FR edited where it lies) stays until the merge, and goes back to the
  // committed version then: git pull refuses to overwrite a local change.
  // An open pull request keeps what an earlier egon ready pushed: the file is remembered again
  // only while the pull request carries its text. One changed since is not in it and is named, and
  // its record (of what the pull request carries) stays, so the file stays the person's after the
  // merge, and egon doctor names it.
  const kept: string[] = [];
  for (const m of moves) {
    const committed = m.localPath ? await headBlob(ctx, repo, m.localPath) : undefined;
    if (!m.localPath || committed === blobId(m.bytes)) continue;
    // What the pull request puts on the base for it: this text, but for whose it is, in one opened before.
    const there = proposed.existed ? (await readAtRef(ctx, repo, `origin/${branch}`, m.target))?.toString('utf8') : m.text;
    if (!proposed.existed && committed === undefined && m.localPath.startsWith(draft) && !inConversation.has(m.id)) {
      const said = await takeOut(ctx, repo, { ...m, path: m.localPath, base: profile.base, since, pr: proposed.number, url: proposed.url, branch }, ids);
      if (said) kept.push(said);
    } else if (there !== undefined && sameFr(there, m.text, login)) {
      rememberMovedDraft(repo, ctx.now(), { id: m.id, path: m.localPath, bytes: m.bytes, target: m.target, text: there, ...(committed === undefined ? { since, branch, pr: proposed.number } : {}) });
      kept.push(
        committed === undefined
          ? `the draft in this checkout stays until the pull request is merged; egon removes it then, as long as it's unchanged (${m.localPath})`
          : `your edit of FR ${m.id} in this checkout stays until the pull request is merged; egon puts back the committed version then, as long as it's unchanged (${m.localPath})`,
      );
    }
  }
  if (proposed.existed) kept.push(...(await differing([branch])));
  const frs = single ? `FR ${named}` : `FRs ${named}`;
  if (proposed.existed) return [openLine(ids, proposed.url, await designDiffers(ctx, repo, profile, branch, ids)), ...kept];
  for (const id of ids) appendEvent(repo, ctx.now(), { event: 'ready-proposed', fr: id, detail: proposed.url });
  return [`opened ${proposed.url}: ${frs} to ready; a person merges it, and egon run takes ${single ? 'the FR' : 'them'}`, ...kept];
}
