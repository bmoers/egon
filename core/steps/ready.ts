// egon id and egon ready (Boris, 2026-12-02; ADR-003 §2.3). A person writes an FR in draft/, alone
// or with /egon:new; `egon id` gives it the next free ID, and `egon ready` opens the pull request
// that moves it to ready/, checked as it will lie there. A person merges that pull request, never
// egon: which FR egon builds next is the owner's call. egon reads FRs only from origin/<base>, so
// the merge is what puts the FR into the queue. A blocked FR a person edited goes back the same
// way, without its Blocked section.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import { Failure, Refused, UsageError } from '../errors.ts';
import { FR_FILE_NAME, frPathIn, readFr, SECTION, withoutSections } from '../fr.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { rememberMovedDraft, rememberProposedFiles, settleMovedDrafts } from '../drafts.ts';
import { buildFrSet, designAsItWillLie, listFrPaths, loadDesignFiles, loadFrFiles, loadTree, withDesign } from '../store.ts';
import { folderOf, SCREENS, SYSTEM, systemProblems } from '../design.ts';
import { freeBranch, propose } from './propose.ts';

const name = (path: string) => path.split('/').pop() ?? '';

/** The FR files under the features path of this checkout, drafts not yet committed included. */
function localFrPaths(repo: Repo, features: string): string[] {
  const root = join(repo.main, features);
  if (!existsSync(root)) return [];
  return (readdirSync(root, { recursive: true, encoding: 'utf8' }) as string[])
    .map((path) => `${features}/${path.split('\\').join('/')}`)
    .filter((path) => FR_FILE_NAME.test(name(path)));
}

/**
 * One above every ID in use: on the base, in this checkout (drafts nobody pushed yet), and on the
 * branches of origin (`fr/<id>`, a blocking PR's `fr/<id>-block`, an open `docs/fr-<id>-ready`).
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
    const m = /\trefs\/heads\/(?:fr\/([0-9]{4})(?:-.*)?|docs\/fr-([0-9]{4})-ready)$/.exec(line);
    add(m?.[1] ?? m?.[2]);
  }
  const next = Math.max(...ids) + 1;
  if (next > 9999) throw new Failure('no four-digit ID is left');
  return String(next).padStart(4, '0');
}

/** The pull request that moves FR `id` from draft/ to ready/, or the one that is open already. */
export async function ready(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, id: string): Promise<string[]> {
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  // Drafts an earlier egon ready moved and the base has now: gone from this checkout first.
  const settled = await settleMovedDrafts(ctx, repo, profile);
  const features = profile.paths.features;
  const base = `origin/${profile.base}`;
  const draft = `${features}/draft/`;
  // A blocked FR goes back the same way, after a person edited it (ADR-005 §2.2).
  const blocked = `${features}/blocked/`;
  const isId = (path: string) => name(path).startsWith(`${id}-`);
  const movable = (path: string) => path.startsWith(draft) || path.startsWith(blocked);
  const onBase = (await listFrPaths(ctx, repo, base, features)).filter(isId);
  const elsewhere = onBase.find((path) => !movable(path));
  if (elsewhere) throw new Refused(`FR ${id} is neither a draft nor blocked: ${elsewhere} on ${base}`);
  const basePath = onBase.find(movable);
  // The checkout comes first: the person may have written or changed it without a push, in
  // draft/ or where a blocked FR lies.
  const local = localFrPaths(repo, features).filter(isId);
  const localPath = local.find((path) => path.startsWith(draft)) ?? local.find((path) => path.startsWith(blocked));
  const source = localPath ?? basePath;
  if (!source) throw new UsageError(`no FR ${id} in draft/ or blocked/ of this checkout or of ${base}`);
  const bytes = localPath ? readFileSync(join(repo.main, localPath)) : await readAtRef(ctx, repo, base, source);
  if (!bytes) throw new Failure(`cannot read ${source}`);
  const read = readFr(source, bytes, features);
  if (!read.fr) throw new Refused(`FR ${id} would not pass in ready/:\n${read.problems.join('\n')}`);

  // In ready/ the FR is the measure: the conversation's record goes (ADR-003 §2.3 no. 10), and so
  // does the reason it was blocked, which the core writes and the checks refuse in ready/.
  const text = withoutSections(read.fr, [SECTION.reviewRecord, SECTION.blocked]);
  const dropped = [SECTION.blocked, SECTION.reviewRecord].filter((title) => read.fr?.sections.some((s) => s.title === title));
  const target = frPathIn(read.fr, features, 'ready');
  const files = await loadFrFiles(ctx, repo, base, features);
  for (const path of [...files.keys()]) if (name(path) === name(target)) files.delete(path);
  files.set(target, Buffer.from(text));
  let set = buildFrSet(files, profile, await loadTree(ctx, repo, base, profile.paths.specs));
  // The screens go with the FR (ADR-007 §2.2): checked as they will lie, and in the same pull request.
  const withScreens = read.fr.meta.design === 'true' && profile.paths.design !== 'off';
  const designFiles = withScreens ? await designAsItWillLie(ctx, repo, base, profile, id) : new Map<string, Buffer>();
  if (withScreens) set = withDesign(set, profile, designFiles, 'this checkout', ['ready']);
  const problems = set.problems.get(target) ?? [];
  if (problems.length > 0) throw new Refused(`FR ${id} would not pass in ready/:\n${problems.join('\n')}`);

  const changes = new Map<string, string | Buffer | null>([[target, text]]);
  if (basePath) changes.set(basePath, null);
  const designChanged: string[] = [];
  if (withScreens) {
    const onBase = await loadDesignFiles(ctx, repo, base, profile, [id]);
    // The system as it will lie: checked, and never a version this checkout is behind on, which
    // would undo a design merged since (as egon specs refuses a spec, ADR-011 §2.6).
    const systemPrefix = `${profile.paths.design}/${SYSTEM}/`;
    const systemChanged = [...designFiles.keys()].filter((p) => p.startsWith(systemPrefix) && !onBase.get(p)?.equals(designFiles.get(p) ?? Buffer.alloc(0)));
    if (systemChanged.length > 0) {
      const behind: string[] = [];
      for (const path of systemChanged) {
        const head = await ctx.git.run(['rev-parse', '--verify', '--quiet', `HEAD:${path}`], { cwd: repo.main });
        const there = await ctx.git.run(['rev-parse', '--verify', '--quiet', `${base}:${path}`], { cwd: repo.main });
        if (head.stdout.trim() !== there.stdout.trim()) behind.push(path);
      }
      if (behind.length > 0) throw new Refused(`this checkout's commit is not ${base} for ${behind.join(', ')}: its changes there would undo what the base has since; git pull first, then egon ready ${id}`);
      const sys = systemProblems(`${profile.paths.design}/${SYSTEM} (this checkout)`, folderOf(designFiles, profile.paths.design, SYSTEM), profile.design);
      if (sys.length > 0) throw new Refused(`the design system FR ${id} changes would not pass:\n${sys.join('\n')}`);
    }
    for (const [path, bytes] of designFiles) {
      if (!onBase.get(path)?.equals(bytes)) {
        changes.set(path, bytes);
        designChanged.push(path);
      }
    }
    // A screen this checkout removed goes from the base too; the system's files only change, never go.
    for (const path of onBase.keys()) {
      if (path.startsWith(`${profile.paths.design}/${SCREENS}/${id}/`) && !designFiles.has(path)) {
        changes.set(path, null);
        designChanged.push(path);
      }
    }
  }
  const body = [
    `Moves FR ${id} "${read.fr.meta.title}" from \`${source}\` to \`${target}\`, checked as it will lie in ready/ against the FRs on ${base}.${dropped.length === 0 ? '' : ` Its ${dropped.map((title) => (title === SECTION.blocked ? 'Blocked section' : 'review record')).join(' and ')} ${dropped.length === 1 ? 'stays' : 'stay'} behind: in ready/ the FR alone is the measure.`}${basePath && basePath !== target && !basePath.startsWith(draft) ? ` It leaves \`${basePath}\` in the same pull request.` : ''}`,
    '',
    ...(designChanged.length > 0
      ? [`With its screens and the changes to the design system (ADR-007 §2.2): ${designChanged.length} file(s) below \`${profile.paths.design}/\`. The images show what the FR asks for; read them with the requirements.`, '']
      : []),
    withScreens
      ? 'A person merges this pull request; egon never does. egon builds an FR with design from FR 0018 of egon on (ADR-007 §2.6).'
      : 'A person merges this pull request; egon never does. Once it is on the base, `egon run` takes the FR when its dependencies are done; a run that watches sees it within two minutes.',
  ].join('\n');
  const branch = await freeBranch(ctx, repo, gh, `docs/fr-${id}-ready`);
  const proposed = await propose(ctx, repo, profile, gh, { branch, changes, title: `docs(fr): ${id} to ready`, body });
  // The design's files stay in this checkout until the merge, then go back to its commit (drafts.ts).
  const proposedDesign = designChanged.flatMap((path) => {
    const bytes = changes.get(path);
    return Buffer.isBuffer(bytes) ? [{ path, bytes }] : [];
  });
  if (!proposed.existed && proposedDesign.length > 0) rememberProposedFiles(repo, ctx.now(), 'design', id, branch, proposedDesign);
  // The draft stays until the merge: it is the only copy while the pull request is open, and the
  // person may change it. egon removes it once the base has it, while it is unchanged.
  const kept: string[] = [];
  if (localPath && localPath !== basePath) {
    rememberMovedDraft(repo, ctx.now(), { id, path: localPath, bytes, target, text });
    kept.push(`the draft in this checkout stays until the pull request is merged; egon removes it then, as long as it's unchanged (${localPath})`);
  }
  if (proposed.existed) return [...settled, `the PR for FR ${id} is open: ${proposed.url}; merge it, and egon run takes the FR`, ...kept];
  appendEvent(repo, ctx.now(), { event: 'ready-proposed', fr: id, detail: proposed.url });
  return [...settled, `opened ${proposed.url}: FR ${id} to ready; a person merges it, and egon run takes the FR`, ...kept];
}
