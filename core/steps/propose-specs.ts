// egon specs <capability or area> (ADR-011 §2.6): the pull request with the specs a person wrote
// with /egon:specs in this checkout, checked as the core reads specs, together with the index the
// core keeps. A person merges it, never egon. One capability or area per pull request, so that
// someone can still review it.
//
// It takes only `spec.md` files below the folder named, and only those that differ from the base.
// It never removes a spec: a spec the base has and this checkout lacks may come from an FR
// since. A spec whose version in this checkout's commit is not the base's is refused, so that no
// FR's change is overwritten. FRs on the base whose lines `Spec:` no longer fit the new specs are
// named, not refused (Boris, 2026-12-08): the person decides which goes first.
//
// Run again while its pull request is open, it brings that up to date instead: the base merged in
// (never a force push), the later changes of this checkout, and the index written anew. Another
// pull request of specs, or an FR, that changed the index meanwhile leaves a conflict there,
// which only the core's own file has; a conflict in a spec is the person's to settle.
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import { proposedOn, rememberProposedSpec, settleMovedDrafts } from '../drafts.ts';
import { Failure, Refused, UsageError } from '../errors.ts';
import { CAPABILITY } from '../fr.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { fetchOrigin, readAtRef, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { capabilityOf, INDEX_FILE, parseSpec, renderIndex } from '../specs.ts';
import { buildFrSet, loadFrFiles, loadTree } from '../store.ts';
import { stageExact } from './files.ts';
import { createPull, openPull, propose } from './propose.ts';

const KEEPER = '.gitkeep';

interface Proposed {
  readonly capability: string;
  readonly path: string;
  readonly bytes: Buffer;
  readonly isNew: boolean;
  readonly complete: boolean;
}

/** The pull request with the specs below `<paths.specs>/<scope>/`: opened, or brought up to date. */
export async function proposeSpecs(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub, scope: string): Promise<string[]> {
  const specs = profile.paths.specs;
  if (specs === 'off') throw new Refused('the profile has paths.specs: off, so this project keeps no specs');
  if (!CAPABILITY.test(scope)) throw new UsageError(`'${scope}' is not a capability or area: kebab-case segments separated by / (e.g. identity or identity/user-auth)`);
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  // Drafts and specs an earlier pull request put on the base leave this checkout first.
  const settled = await settleMovedDrafts(ctx, repo, profile);
  const base = `origin/${profile.base}`;
  const folder = `${specs}/${scope}`;
  const root = join(repo.main, folder);
  if (!existsSync(root)) throw new UsageError(`there is no folder ${folder}/ in this checkout`);
  // A link on the way would carry files from outside the checkout into the pull request.
  const segments = folder.split('/');
  for (let i = 1; i <= segments.length; i++) {
    const at = segments.slice(0, i).join('/');
    if (lstatSync(join(repo.main, at)).isSymbolicLink()) throw new Refused(`${at} is a link; egon specs takes only the checkout's own folders and files`);
  }

  const tree = await loadTree(ctx, repo, base, specs);
  const baseSpecs = tree.specs ?? new Map<string, string>();
  const problems: string[] = [];
  const ignored: string[] = [];
  const proposed: Proposed[] = [];
  /** Specs an earlier `egon specs` proposed, unchanged since: they wait in their open pull request. */
  const waiting: { readonly capability: string; readonly path: string; readonly text: string }[] = [];
  const opened = new Map<string, string | undefined>();
  const openOn = async (branch: string) => {
    if (!opened.has(branch)) opened.set(branch, await openPull(gh, branch));
    return opened.get(branch) !== undefined;
  };
  // Plain files only: a link could carry text from outside the checkout into the pull request.
  const files = (readdirSync(root, { recursive: true, encoding: 'utf8' }) as string[])
    .map((rel) => `${folder}/${rel.split('\\').join('/')}`)
    .filter((path) => lstatSync(join(repo.main, path)).isFile())
    .sort();
  for (const path of files) {
    const name = path.split('/').pop() ?? '';
    const capability = capabilityOf(specs, path);
    if (name !== 'spec.md' || capability === undefined) {
      if (name !== KEEPER) ignored.push(path);
      continue;
    }
    if (!CAPABILITY.test(capability)) {
      problems.push(`${path}: '${capability}' is not a capability name: kebab-case segments separated by /`);
      continue;
    }
    const bytes = readFileSync(join(repo.main, path));
    const text = bytes.toString('utf8');
    const onBase = baseSpecs.get(capability);
    if (text === onBase) continue;
    const on = proposedOn(repo, path, bytes);
    if (on !== undefined && (await openOn(on))) {
      waiting.push({ capability, path, text });
      continue;
    }
    const committed = (await readAtRef(ctx, repo, 'HEAD', path))?.toString('utf8');
    if (committed !== onBase) {
      problems.push(
        onBase === undefined
          ? `${path}: this checkout's commit has a version ${base} does not have; propose it from a checkout of ${base}`
          : `${path}: this checkout's commit has another version of this spec than ${base} (an FR may have changed it since); bring the checkout to ${base}'s version and check your change against it`,
      );
      continue;
    }
    const read = parseSpec(text, path);
    problems.push(...read.problems);
    if (read.doc) proposed.push({ capability, path, bytes, isNew: onBase === undefined, complete: read.doc.startedBy === undefined });
  }
  if (problems.length > 0) throw new Refused(`the specs below ${folder}/ would not pass:\n${problems.join('\n')}`);

  const branch = `docs/specs-${scope.replaceAll('/', '-')}`;
  await openOn(branch);
  const open = opened.get(branch);
  if (!open && proposed.length === 0) {
    if (waiting.length > 0) return [...settled, `nothing new to propose below ${folder}/; already in an open pull request, unchanged: ${waiting.map((w) => w.path).join(', ')}`];
    throw new Refused(`no spec below ${folder}/ in this checkout differs from ${base}`);
  }

  // The specs after this pull request: the base's, with those it holds. An open one holds the
  // waiting ones too.
  const after = new Map(baseSpecs);
  if (open) for (const w of waiting) after.set(w.capability, w.text);
  for (const p of proposed) after.set(p.capability, p.bytes.toString('utf8'));
  const affected = await brokenFrs(ctx, repo, profile, tree, after);
  const warn = affected.length === 0 ? [] : [`once it is merged, these FRs no longer pass until their Spec: lines follow the new specs:`, ...affected.map((p) => `  ${p}`)];
  const skipped = ignored.length === 0 ? [] : [`not taken, only spec.md files are: ${ignored.join(', ')}`];
  const listed = proposed.map((p) => `${p.capability}, ${p.isNew ? 'new' : 'changed'}`).join('; ');
  const stay = `the specs stay in this checkout until the pull request is merged; egon puts back the committed version then, as long as they're unchanged`;

  if (open) {
    const updated = await bringUpToDate(ctx, repo, profile, gh, { branch, specs, scope, files: proposed });
    for (const p of proposed) rememberProposedSpec(repo, ctx.now(), { capability: p.capability, path: p.path, bytes: p.bytes, branch });
    if (!updated.pushed) return [...settled, `the PR for the specs of ${scope} is up to date: ${open}`, ...warn, ...skipped];
    appendEvent(repo, ctx.now(), { event: 'specs-updated', detail: `${scope} ${open}` });
    const what = [
      ...(updated.merged ? [`${base} merged in`] : []),
      ...proposed.map((p) => `${p.capability} ${p.isNew ? 'new' : 'changed'}`),
      ...(updated.index ? ['the index rewritten'] : []),
    ];
    return [...settled, `brought ${open} up to date: ${what.join(', ')}`, ...warn, ...skipped, ...(proposed.length === 0 ? [] : [stay])];
  }

  const indexPath = `${specs}/${INDEX_FILE}`;
  const index = renderIndex(after);
  const changes = new Map<string, string | null>(proposed.map((p) => [p.path, p.bytes.toString('utf8')]));
  if ((await readAtRef(ctx, repo, base, indexPath))?.toString('utf8') !== index) changes.set(indexPath, index);
  const body = [
    `The specs below \`${folder}/\` that a person wrote with \`/egon:specs\`, checked as the core reads specs, and the index of the specs (ADR-011 §2.6).`,
    '',
    ...proposed.map((p) => `- \`${p.capability}\`: ${p.isNew ? 'new' : 'changed'}${p.complete ? '' : '; not complete yet, its line "Started by FR …" stays'}`),
    '',
    'A spec says what the system does today. Check each requirement against the code: one the code does not do belongs in an FR, not in a spec.',
    ...(affected.length === 0
      ? []
      : ['', `Once this is merged, these FRs on ${base} no longer pass until their lines \`Spec:\` follow the new specs:`, '', ...affected.map((p) => `- ${p}`)]),
    '',
    `When the index conflicts, because another pull request of specs or an FR changed it meanwhile, \`egon specs ${scope}\` brings this one up to date.`,
    '',
    'A person merges this pull request; egon never does.',
  ].join('\n');
  const title = `docs(specs): ${scope}`;
  // A branch of that name left by an earlier pull request (merged by squash, or closed) is
  // never forced: the new one goes on top of it, with the base merged in.
  const left = (await ctx.git.run(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], { cwd: repo.main })).code === 0;
  let url: string;
  if (left) {
    await bringUpToDate(ctx, repo, profile, gh, { branch, specs, scope, files: proposed });
    url = (await createPull(gh, profile, { branch, title, body })).url;
  } else {
    url = (await propose(ctx, repo, profile, gh, { branch, changes, title, body })).url;
  }
  for (const p of proposed) rememberProposedSpec(repo, ctx.now(), { capability: p.capability, path: p.path, bytes: p.bytes, branch });
  appendEvent(repo, ctx.now(), { event: 'specs-proposed', detail: `${scope} ${url}` });
  const leftOut = waiting.length === 0 ? [] : [`left out, already in an open pull request, unchanged: ${waiting.map((w) => w.path).join(', ')}`];
  return [...settled, `opened ${url}: the specs of ${scope} (${listed}); a person merges it`, ...warn, ...leftOut, ...skipped, stay];
}

/** The FRs on the base that pass now and would not against `after`, with what is wrong. */
async function brokenFrs(ctx: Ctx, repo: Repo, profile: Profile, tree: Awaited<ReturnType<typeof loadTree>>, after: ReadonlyMap<string, string>): Promise<string[]> {
  const frFiles = await loadFrFiles(ctx, repo, tree.ref, profile.paths.features);
  const before = buildFrSet(frFiles, profile, tree).problems;
  const later = buildFrSet(frFiles, profile, { ...tree, specs: after }).problems;
  return [...later].flatMap(([path, list]) => list.filter((p) => !(before.get(path) ?? []).includes(p)));
}

/**
 * The open pull request brought up to date, on its own branch and only forward: the base merged
 * in, the specs of `files` written, the index from the specs the result holds. A conflict
 * anywhere but in the index stops it, and nothing is pushed. What it did: whether it pushed,
 * merged the base in, and changed the index.
 */
async function bringUpToDate(
  ctx: Ctx,
  repo: Repo,
  profile: Profile,
  gh: GitHub,
  p: { branch: string; specs: string; scope: string; files: readonly Proposed[] },
): Promise<{ pushed: boolean; merged: boolean; index: boolean }> {
  const index = `${p.specs}/${INDEX_FILE}`;
  const tree = join(repo.worktreesDir, p.branch.replaceAll('/', '-'));
  await ctx.git.out(['worktree', 'add', '--quiet', '--detach', tree, `origin/${p.branch}`], { cwd: repo.main });
  try {
    const head = await ctx.git.out(['rev-parse', 'HEAD'], { cwd: tree });
    const merge = await ctx.git.run(['merge', '--quiet', '--no-edit', `origin/${profile.base}`], { cwd: tree });
    if (merge.code !== 0) {
      const unmerged = (await ctx.git.out(['diff', '--name-only', '--diff-filter=U'], { cwd: tree })).split('\n').filter(Boolean);
      const others = unmerged.filter((path) => path !== index);
      if (unmerged.length === 0 || others.length > 0) {
        await ctx.git.run(['merge', '--abort'], { cwd: tree });
        throw new Refused(
          `the branch ${p.branch} conflicts with origin/${profile.base} ${others.length > 0 ? `in ${others.join(', ')}` : `(${merge.stderr.trim() || merge.stdout.trim()})`}: settle it in the pull request; egon rewrites only the index`,
        );
      }
    }
    // Through git's index and its blobs, never through the file system: a link the base holds
    // at a spec, at the index or above them would carry a read or a write outside the worktree.
    for (const f of p.files) await stageExact(ctx, tree, f.path, f.bytes);
    // The index from the specs the result holds, as finalize writes it: their blobs, as
    // loadTree reads them.
    const listed = (await ctx.git.out(['ls-files', '--stage', '-z', '--', p.specs], { cwd: tree })).split('\0').filter(Boolean);
    const all = new Map<string, string>();
    for (const entry of listed) {
      const m = /^[0-7]+ ([0-9a-f]+) 0\t(.+)$/s.exec(entry);
      const capability = m ? capabilityOf(p.specs, m[2] ?? '') : undefined;
      if (m && capability !== undefined) all.set(capability, (await ctx.git.bytes(['cat-file', 'blob', m[1] ?? ''], { cwd: tree })).toString('utf8'));
    }
    await stageExact(ctx, tree, index, Buffer.from(renderIndex(all)));
    const merging = (await ctx.git.run(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], { cwd: tree })).code === 0;
    // A clean merge has committed already, a conflicted one waits for the commit below.
    const merged = merging || (await ctx.git.out(['rev-parse', 'HEAD'], { cwd: tree })) !== head;
    const indexChanged = (await ctx.git.run(['diff', '--cached', '--quiet', head, '--', index], { cwd: tree })).code !== 0;
    const staged = (await ctx.git.run(['diff', '--cached', '--quiet'], { cwd: tree })).code !== 0;
    if (merging) await ctx.git.out(['commit', '--quiet', '--no-verify', '--no-edit'], { cwd: tree });
    else if (staged) await ctx.git.out(['commit', '--quiet', '--no-verify', '-m', `docs(specs): ${p.scope}`], { cwd: tree });
    if ((await ctx.git.out(['rev-parse', 'HEAD'], { cwd: tree })) === head) return { pushed: false, merged: false, index: false };
    const pushed = await ctx.git.run(['push', '--quiet', '--no-follow-tags', 'origin', `HEAD:refs/heads/${p.branch}`], { cwd: tree, env: await gh.gitEnv(), timeoutMs: 300_000 });
    if (pushed.code !== 0) throw new Failure(`push of ${p.branch} failed: ${pushed.stderr.trim()}`);
    return { pushed: true, merged, index: indexChanged };
  } finally {
    await ctx.git.run(['worktree', 'remove', '--force', tree], { cwd: repo.main });
  }
}
