// egon design (ADR-007 §2.2): the pull request with the design system a person made with
// /egon:design in this checkout, checked as `egon validate` reads it. A person merges it, never
// egon. It takes the files below `<design>/system/` that differ from the base, and removes the
// preview's images the checkout no longer has (egon render removes the stale ones); it never
// removes another file of the system. An FR's screens go with the FR, through `egon ready`.
// Until the merge the files stay in this checkout; then egon puts back its commit's version, as
// for `egon specs` (drafts.ts).
import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import { systemProblems, folderOf, SYSTEM } from '../design.ts';
import { rememberProposedFiles, settleMovedDrafts } from '../drafts.ts';
import { Refused, UsageError } from '../errors.ts';
import type { GitHub } from '../github/client.ts';
import type { Profile } from '../profile.ts';
import { changedOnBaseSince, fetchOrigin, type Repo } from '../repo.ts';
import { appendEvent } from '../runstate.ts';
import { checkoutDesignFiles, loadDesignFiles } from '../store.ts';
import { freeBranch, openPull, propose } from './propose.ts';

export const DESIGN_BRANCH = 'docs/design-system';

export async function proposeDesign(ctx: Ctx, repo: Repo, profile: Profile, gh: GitHub): Promise<string[]> {
  const design = profile.paths.design;
  if (design === 'off') throw new Refused('the profile has paths.design: off, so this project keeps no design');
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const settled = await settleMovedDrafts(ctx, repo, profile);
  const folder = `${design}/${SYSTEM}`;
  if (!existsSync(join(repo.main, folder))) throw new UsageError(`there is no folder ${folder}/ in this checkout`);
  // A link on the way would carry files from outside the checkout into the pull request.
  const segments = folder.split('/');
  for (let i = 1; i <= segments.length; i++) {
    const at = segments.slice(0, i).join('/');
    if (lstatSync(join(repo.main, at)).isSymbolicLink()) throw new Refused(`${at} is a link; egon design takes only the checkout's own folders and files`);
  }
  const mine = await checkoutDesignFiles(ctx, repo.main, design);
  const problems = systemProblems(folder, folderOf(mine, design, SYSTEM), profile.design);
  if (problems.length > 0) throw new Refused(`the design system would not pass:\n${problems.join('\n')}`);

  const base = `origin/${profile.base}`;
  const onBase = await loadDesignFiles(ctx, repo, base, profile, 'system');
  const changes = new Map<string, Buffer | null>();
  for (const [path, bytes] of mine) if (!onBase.get(path)?.equals(bytes)) changes.set(path, bytes);
  for (const path of onBase.keys()) if (path.startsWith(`${folder}/preview/`) && path.endsWith('.png') && !mine.has(path)) changes.set(path, null);
  if (changes.size === 0) return [...settled, `the design system in this checkout is the one on ${profile.base}: nothing to propose`];
  // Never a version the base changed since this checkout's commit: it would undo a design merged
  // meanwhile (code review, 2026-12-12).
  const behind = await changedOnBaseSince(ctx, repo.main, base, changes.keys());
  if (behind.length > 0) throw new Refused(`${base} changed ${behind.join(', ')} since this checkout's commit, and this pull request would undo it: egon sync first, then egon design`);

  const branch = await freeBranch(ctx, repo, gh, DESIGN_BRANCH);
  const open = await openPull(gh, branch);
  if (open) return [...settled, `the pull request of the design system is open: ${open}; merge or close it first, then egon design proposes what changed since`];
  const body = [
    `The design system in \`${folder}/\` as it lies in this checkout (ADR-007 §2.1): ${changes.size} file(s), checked as egon validate reads it.`,
    '',
    `Look at the images in \`${folder}/preview/\`: every FR's screens are built from these tokens and components. A changed \`tokens.css\` or \`components.css\` asks for the screens in draft/ and ready/ to be rendered again (egon render <id>).`,
    '',
    'A person merges this pull request; egon never does.',
  ].join('\n');
  const proposed = await propose(ctx, repo, profile, gh, { branch, changes, title: 'docs(design): the design system', body });
  const files = [...changes].flatMap(([path, bytes]) => (bytes ? [{ path, bytes }] : []));
  if (!proposed.existed) rememberProposedFiles(repo, ctx.now(), 'design', 'system', branch, files);
  appendEvent(repo, ctx.now(), { event: 'design-proposed', detail: proposed.url });
  return [...settled, `opened ${proposed.url}: the design system, ${changes.size} file(s); a person merges it, and then egon sync (which every egon skill runs first) brings this checkout up to date`];
}
