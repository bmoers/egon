// An FR built in a person's own conversation, `/egon:implement` (ADR-012). The core reserves it
// as `egon run` does, keeps the FR's text as the person handed it over, takes the clone's commits
// at each hand-over, and drives it on with the steps of `egon run` (run.ts, driveConversation):
// never a build session, and every finding, stop or red check back to the person. A person
// starts, finishes and cancels it; egon never does.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import { Failure, Refused, runIt, step, UsageError } from '../errors.ts';
import { frPathIn, readFr, SECTION, withoutSections, type Fr, someoneElses } from '../fr.ts';
import type { GitHub } from '../github/client.ts';
import { openFr, type FrContext } from '../frctx.ts';
import { operationOf } from '../local.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, readAtRef, remoteFrBranches, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { readFrSnapshot, readFrState, saveFrSnapshot, updateFrState, type FrState } from '../state.ts';
import { donePath } from '../checks/scope.ts';
import { readAside, superseded } from '../aside.ts';
import { blobId, headBlob, rememberMovedDraft } from '../drafts.ts';
import { buildFrSet, listFrPaths, loadFrFiles, loadFrSet, loadTree, localFrPaths } from '../store.ts';
import { prepareWork, workMergeOpen, workState } from '../work.ts';
import { releaseFr, type Released } from './release.ts';
import { reserve } from './reserve.ts';
import { instanceName, personLogin } from '../instance.ts';
import { branchesElsewhere } from '../elsewhere.ts';
import { overlapsElsewhere, type Overlap } from '../queue.ts';

const name = (path: string) => path.split('/').pop() ?? '';

/** The FR as the person hands it over: where the branch moves it from, where its text came from, and the text. */
export interface HandOver {
  /** The FR file on the base, else the draft of the checkout alone: what finalize moves or adds. */
  readonly path: string;
  /** The file of the checkout the text came from, if any. */
  readonly local?: string;
  /** The text as it would lie in ready/: without the review record and a Blocked section. */
  readonly text: Buffer;
  readonly fr: Fr;
}

/**
 * Finds FR `id` in draft/, blocked/ or ready/, in this checkout first, and checks its text as it
 * would lie in ready/ against the FRs on the base, as `egon ready` does (ADR-012 §2.2).
 */
export async function handOverText(ctx: Ctx, repo: Repo, profile: Profile, id: string): Promise<HandOver> {
  const features = profile.paths.features;
  const base = `origin/${profile.base}`;
  const isId = (path: string) => name(path).startsWith(`${id}-`);
  const open = ['draft', 'blocked', 'ready'].map((s) => `${features}/${s}/`);
  const movable = (path: string) => open.some((folder) => path.startsWith(folder));
  const onBase = (await listFrPaths(ctx, repo, base, features)).filter(isId);
  const elsewhere = onBase.find((path) => !movable(path));
  if (elsewhere) throw new Refused(`FR ${id} is not open for a build: ${elsewhere} on ${base}`);
  const basePath = onBase.find(movable);
  // The checkout's file counts where the person wrote or changed it; an unchanged copy of this
  // checkout's commit may be behind the base, whose text then holds.
  // A draft first, as egon ready takes it: a blocked FR copied to draft/ and corrected there lies in both.
  let localPath: string | undefined;
  for (const path of open.flatMap((folder) => localFrPaths(repo, features).filter((p) => isId(p) && p.startsWith(folder)))) {
    if (basePath && (await headBlob(ctx, repo, path)) === blobId(readFileSync(join(repo.main, path)))) continue;
    localPath = path;
    break;
  }
  const source = localPath ?? basePath;
  // Its draft was proposed, and is out of the checkout until that is decided (FR 0056). The base's
  // text outside ready/ is then the one the draft corrects (a blocked FR moved to draft/), and never
  // built, unless the base got the FR by a merge since: its text is the newer one.
  const aside = localPath || basePath?.startsWith(`${features}/ready/`) ? undefined : readAside(repo).find((a) => a.id === id);
  if (aside && !(basePath && (await superseded(ctx, repo, profile, aside)))) {
    throw new Refused(`${basePath ? `${basePath} on ${base} has the text of FR ${id} from before your draft` : `FR ${id} is not on ${base} yet`}: ${aside.url} proposes the draft, and egon keeps it aside meanwhile`, {
      steps: [step('Merge that pull request, and start the FR then. Or close it, and get the draft back to build it here:', `egon ready --back ${id}`)],
    });
  }
  if (!source) throw new UsageError(`no FR ${id} in draft/, blocked/ or ready/ of this checkout or of ${base}`);
  const bytes = localPath ? readFileSync(join(repo.main, localPath)) : await readAtRef(ctx, repo, base, source);
  if (!bytes) throw new Failure(`cannot read ${source}`);
  const read = readFr(source, bytes, features);
  if (!read.fr) throw new Refused(`FR ${id} cannot be built:\n${read.problems.join('\n')}`);
  // As in ready/: the FR alone is the measure (ADR-003 §2.3 no. 10).
  const text = Buffer.from(withoutSections(read.fr, [SECTION.reviewRecord, SECTION.blocked]));
  const target = frPathIn(read.fr, features, 'ready');
  const files = await loadFrFiles(ctx, repo, base, features);
  for (const path of [...files.keys()]) if (name(path) === name(target)) files.delete(path);
  files.set(target, text);
  const set = buildFrSet(files, profile, await loadTree(ctx, repo, base, profile.paths.specs));
  const problems = set.problems.get(target) ?? [];
  if (problems.length > 0) throw new Refused(`FR ${id} would not pass in ready/:\n${problems.join('\n')}`);
  // The screens of an FR with design come from the base (ADR-007 §2.4); a draft's are not there yet.
  if (read.fr.meta.design === 'true' && profile.paths.design !== 'off' && !(basePath && basePath.startsWith(`${features}/ready/`))) {
    throw new Refused(`FR ${id} has design: its screens must be on ${base} first`, runIt('Move it to ready/ with its screens, and once that is merged, start it here:', `egon ready ${id}`));
  }
  const path = basePath ?? source;
  const fr = readFr(path, text, features).fr;
  if (!fr) throw new Failure(`FR ${id} cannot be read at ${path}`);
  return { path, ...(localPath ? { local: localPath } : {}), text, fr };
}

export interface Started {
  readonly frc: FrContext;
  /** The login in the FR's `ready_by`, where it is another person's than the one who starts (ADR-013 §2.3). */
  readonly whose?: string;
  /** False when it was started before: nothing changed. */
  readonly started: boolean;
  /** The FRs built elsewhere whose `touches` overlap this one's: said, never refused (ADR-013 §2.6). */
  readonly overlaps?: readonly Overlap[];
}

/** `egon implement start`: refusals first, then the reservation exactly as `egon run`'s (ADR-012 §2.2). */
export async function startConversation(ctx: Ctx, repo: Repo, gh: GitHub, profile: Profile, id: string): Promise<Started> {
  const known = readFrState(repo, id);
  if (known?.conversation && known.status !== 'complete') return { frc: await openFr(ctx, id, repo), started: false };
  if (known && known.status !== 'complete') throw new Refused(`FR ${id} is in work by egon run already (${known.stage}, ${known.status})`, runIt('See where it stands:', 'egon status'));
  if (profile.implement === 'off') throw new Refused(`the profile on origin/${profile.base} says implement: off; FRs of this project are built by egon run only (ADR-012 §2.9)`);
  if (operationOf(repo) === 'autonomous') throw new Refused('this checkout runs autonomously; an FR is built in a conversation only attended, in the person\'s own checkout (ADR-012 §2.2)');
  // Checked against the base as it is now, not as this checkout last saw it.
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const handed = await handOverText(ctx, repo, profile, id);
  const at = ctx.now().toISOString();
  // The person at this checkout, by their own gh login, also where the core acts as the app: an
  // installation token has no user to name (live, 2026-12-18). Without one, the instance's name.
  const login = await personLogin(ctx);
  const instance = await instanceName(ctx, repo, undefined, { login });
  const by = login ?? instance;
  // What another instance builds that may change the same files, as origin has it now. A run
  // would wait with this FR; a person who names it takes it and hears of it.
  const base = `origin/${profile.base}`;
  const elsewhere = await branchesElsewhere(ctx, repo, await remoteFrBranches(ctx, repo), profile.base, instance);
  const overlaps = overlapsElsewhere(await loadFrSet(ctx, repo, base, profile), new Set(elsewhere.map((f) => f.id)), handed.fr.meta.touches);
  const r = await reserve(ctx, repo, gh, profile, id, { conversation: { by, at, path: handed.path, ...(handed.local ? { local: handed.local } : {}) }, text: handed.text }, instance);
  if (!r.reserved) throw new Refused(`FR ${id} was not reserved: ${r.reason}`);
  appendEvent(repo, ctx.now(), { event: 'conversation-started', fr: id, detail: by });
  // A person who names an FR takes it, whoever moved it to ready/; it is said, not refused.
  const whose = someoneElses(handed.fr, login);
  return { frc: r.frc, started: true, ...(whose ? { whose } : {}), ...(overlaps.length > 0 ? { overlaps } : {}) };
}

/** What a hand-over changed. */
export interface HandedIn {
  readonly sha: string;
  readonly round: number;
  /** The person changed the FR's text since the last hand-over. */
  readonly textChanged: boolean;
}

/**
 * The hand-over of `egon implement finish` (ADR-012 §2.4 no. 0): the FR's text from the checkout,
 * checked and kept; the clone clean, without an open merge; its commits taken into the core's
 * worktree, as after a build session.
 */
export async function handIn(ctx: Ctx, repo: Repo, id: string, summary?: string): Promise<HandedIn> {
  const state = readFrState(repo, id);
  if (!state?.conversation) throw new Refused(`FR ${id} is not built in a conversation here`, runIt('Start it first:', `egon implement start ${id}`));
  if (state.status === 'complete') throw new Refused(`FR ${id} is merged and finished`);
  if (state.status === 'failed') throw new Refused(`FR ${id} is Failed: ${state.failure?.message ?? ''}`, runIt('After fixing the cause:', `egon resume ${id}`));
  const frc = await openFr(ctx, id, repo);
  const handed = await handOverText(ctx, repo, frc.profile, id);
  if (handed.path !== state.conversation.path) throw new Refused(`FR ${id} lies at ${handed.path} now, not at ${state.conversation.path}, where it was started; a person needs to look at it`);
  const before = readFrSnapshot(repo, id);
  const textChanged = before === undefined || !before.equals(handed.text);
  if (existsSync(join(frc.work, '.git'))) {
    if (await workMergeOpen(ctx, frc)) throw new Refused(`the merge of the base is still open in ${frc.work}: resolve it and commit the merge first`);
    const w = await workState(ctx, frc);
    if (w.changes.length > 0) throw new Refused(`the clone ${frc.work} has uncommitted changes: ${w.changes.slice(0, 10).join(', ')}; commit them first, or remove what does not belong to the FR`);
  }
  const sha = await prepareWork(ctx, frc);
  const now = ctx.now().toISOString();
  if (textChanged) saveFrSnapshot(repo, id, handed.text);
  const after = updateFrState(repo, id, (s) => {
    if (!s.conversation) return s;
    const { next, finalized, ...rest } = s;
    // What the person says they built goes into the PR description, a round's last word (ADR-011 §2.4).
    const built = summary === undefined ? s.built : [...(s.built ?? []).filter((b) => b.round !== s.fixRound), { round: s.fixRound, summary }];
    const handedIn = s.conversation.handedIn?.round === s.fixRound ? s.conversation.handedIn : { round: s.fixRound, sha, at: now };
    return {
      ...rest,
      // A new text is finalized and reviewed anew (ADR-012 §2.2), also on the same code.
      ...(finalized && !textChanged ? { finalized } : {}),
      // What the round was for stays, for a follow-up review (ADR-004 §2.7).
      ...(next ? { lastRound: next } : {}),
      ...(built ? { built } : {}),
      // A copy of the checkout the person changed only after start is theirs too: after the merge
      // it leaves the checkout as one changed before (rememberHandedFile), or `git pull` refuses.
      conversation: { ...s.conversation, ...(handed.local ? { local: handed.local } : {}), handedIn },
    };
  });
  appendEvent(repo, ctx.now(), { event: 'conversation-handed-in', fr: id, detail: `round ${after.fixRound} at ${sha.slice(0, 7)}${textChanged ? ', new FR text' : ''}` });
  return { sha, round: after.fixRound, textChanged };
}

/** `egon implement cancel` (ADR-012 §2.8): the FR is let go as one merged without egon is, and stays where it was. */
export async function cancelConversation(ctx: Ctx, repo: Repo, gh: GitHub, id: string, state: FrState | undefined = readFrState(repo, id)): Promise<Released> {
  if (!state?.conversation) throw new Refused(`FR ${id} is not built in a conversation here; egon implement cancel lets go only such an FR`);
  if (state.status === 'complete') throw new Refused(`FR ${id} is merged and finished; nothing to cancel`);
  return releaseFr(ctx, repo, gh, id, `FR ${id} was cancelled by a person (egon implement cancel); it stays where it was.`);
}

/**
 * After finalize: the FR file of the person's checkout leaves it once the base has exactly the text
 * finalize put in done/, as a draft `egon ready` moved does (drafts.ts); a file the person changed
 * since stays theirs. Without it, a draft stays behind, and an FR edited where it lies in ready/
 * keeps `git pull` from following the base.
 */
export async function rememberHandedFile(ctx: Ctx, repo: Repo, frc: FrContext, state: FrState, sha: string): Promise<void> {
  const local = state.conversation?.local;
  if (!local || !existsSync(join(repo.main, local))) return;
  const done = donePath(frc.fr, frc.profile);
  const text = await ctx.git.bytes(['show', `${sha}:${done}`], { cwd: frc.worktree });
  rememberMovedDraft(repo, ctx.now(), { id: frc.id, path: local, bytes: readFileSync(join(repo.main, local)), target: done, text: text.toString('utf8') });
}
