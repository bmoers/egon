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
import { rememberMovedDraft, settleMovedDrafts } from '../drafts.ts';
import { buildFrSet, listFrPaths, loadFrFiles, loadTree } from '../store.ts';
import { openPull, propose } from './propose.ts';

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
  const problems = buildFrSet(files, profile, await loadTree(ctx, repo, base, profile.paths.specs)).problems.get(target) ?? [];
  if (problems.length > 0) throw new Refused(`FR ${id} would not pass in ready/:\n${problems.join('\n')}`);

  const changes = new Map<string, string | null>([[target, text]]);
  if (basePath) changes.set(basePath, null);
  const body = [
    `Moves FR ${id} "${read.fr.meta.title}" from \`${source}\` to \`${target}\`, checked as it will lie in ready/ against the FRs on ${base}.${dropped.length === 0 ? '' : ` Its ${dropped.map((title) => (title === SECTION.blocked ? 'Blocked section' : 'review record')).join(' and ')} ${dropped.length === 1 ? 'stays' : 'stay'} behind: in ready/ the FR alone is the measure.`}${basePath && basePath !== target && !basePath.startsWith(draft) ? ` It leaves \`${basePath}\` in the same pull request.` : ''}`,
    '',
    'A person merges this pull request; egon never does. Once it is on the base, `egon run` takes the FR when its dependencies are done; a run that watches sees it within two minutes.',
  ].join('\n');
  const proposed = await propose(ctx, repo, profile, gh, { branch: await readyBranch(ctx, repo, gh, id), changes, title: `docs(fr): ${id} to ready`, body });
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

/**
 * The branch of the pull request that moves FR <id> to ready/: `docs/fr-<id>-ready`, or the next
 * `-<n>` while an earlier one is still on origin, merged or closed. A blocked FR goes back the
 * same way, and the push of its second one was refused (egon.works, 2026-12-10: GitHub kept the
 * merged branch). egon never moves a branch it did not just make. One with an open pull request
 * is taken, and propose names that pull request.
 */
async function readyBranch(ctx: Ctx, repo: Repo, gh: GitHub, id: string): Promise<string> {
  const name = `docs/fr-${id}-ready`;
  const out = await ctx.git.out(['ls-remote', '--heads', 'origin', `refs/heads/${name}`, `refs/heads/${name}-*`], { cwd: repo.main, timeoutMs: 60_000 });
  const taken = new Set<string>();
  for (const line of out.split('\n')) {
    const branch = /\trefs\/heads\/(.+)$/.exec(line)?.[1];
    if (branch === name || (branch && new RegExp(`^${name}-[0-9]+$`).test(branch))) taken.add(branch);
  }
  for (const branch of taken) if (await openPull(gh, branch)) return branch;
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) if (!taken.has(`${name}-${n}`)) return `${name}-${n}`;
}
