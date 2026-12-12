// The build's images of an FR with design (ADR-004 §2.8, ADR-007 §2.4): `uat` of the stage local
// saves a screenshot of every screen into EGON_SHOTS as `<id>/<image>`, the image's name as it is
// in `screens/<id>/`. The folder lies in the git directory of the agent's clone, one per fix round
// and one for a session's own `egon exec uat`. The core makes and empties it and lists its names
// as the agent, and never opens an image: the review session reads them. The images expected come
// from the README of the screens on the base, which the build does not change; a brief names
// those, never the names the core found.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { agentFileNames, emptyAgentFolder } from './agent.ts';
import type { Ctx } from './context.ts';
import { Failure } from './errors.ts';
import { imagesOf, parseScreensReadme, README, SCREEN_FILE, SCREENS, SYSTEM } from './design.ts';
import type { FrContext } from './frctx.ts';
import { hasStage, viewportName, type Profile } from './profile.ts';

/** Below the clone's top: `.git/egon/shots/<round>`. */
const SHOTS = ['.git', 'egon', 'shots'] as const;

/** The FR's build must show its screens: design on, and the stage local that saves the images. */
export function hasScreens(frc: Pick<FrContext, 'fr' | 'profile'>): boolean {
  return frc.fr.meta.design === 'true' && frc.profile.paths.design !== 'off' && hasStage(frc.profile, 'local');
}

/** The folder of a fix round's images, or of a session's own `egon exec uat`, relative to the clone. */
export function shotsPath(round: number | 'exec'): string {
  return join(...SHOTS, String(round));
}

/** The same folder in the clone at `work`. */
export function shotsFolder(work: string, round: number | 'exec'): string {
  return join(work, shotsPath(round));
}

/** A screen of the FR: its HTML file, the scenario it shows, and its images per viewport and theme. */
export interface Screen {
  readonly file: string;
  readonly scenario: string;
  readonly images: readonly string[];
}

/**
 * The screens the README of `screens/<id>/` names at `ref` (the base: the person confirmed them
 * there, and the build does not change them), in the README's order. Empty when there is no
 * README with a table; `egon validate` refuses such an FR before the core takes it.
 */
export async function screensAt(ctx: Ctx, cwd: string, ref: string, profile: Profile, id: string): Promise<Screen[]> {
  const r = await ctx.git.run(['cat-file', 'blob', `${ref}:${profile.paths.design}/${SCREENS}/${id}/${README}`], { cwd });
  if (r.code !== 0) return [];
  return [...parseScreensReadme(r.stdout).rows]
    .filter(([file]) => SCREEN_FILE.test(file))
    .map(([file, scenario]) => ({ file, scenario, images: imagesOf(file, profile.design) }));
}

/** An FR with design whose screens the base no longer names: the FR fails, a person looks. */
export class ScreensMissing extends Failure {}

/**
 * The FR's screens when its build must show them: none without a design. With one, a base whose
 * README of the screens names none is ScreensMissing, never a build without the comparison
 * (review, 2026-12-12): `egon validate` refused such an FR before, so the base changed under it.
 */
export async function screensOf(ctx: Ctx, frc: FrContext): Promise<Screen[]> {
  if (!hasScreens(frc)) return [];
  const screens = await screensAt(ctx, frc.repo.main, frc.baseRef, frc.profile, frc.id);
  if (screens.length === 0) {
    throw new ScreensMissing(`FR ${frc.id} has design: true, but ${frc.profile.paths.design}/${SCREENS}/${frc.id}/${README} on ${frc.baseRef} names no screen; egon validate says why`);
  }
  return screens;
}

/** Makes the folder of a round empty, as the agent; returns it for EGON_SHOTS. */
export async function prepareShots(ctx: Ctx, frc: FrContext, round: number | 'exec'): Promise<string> {
  // `egon exec` runs only in a clone, and the run's cycle follows a build session, which made it.
  // Never a `.git` where no clone is: work.ts would take the folder for one.
  if (!existsSync(join(frc.work, '.git'))) throw new Failure(`the clone ${frc.work} is missing: EGON_SHOTS lies in its git directory`);
  const folder = shotsFolder(frc.work, round);
  await emptyAgentFolder(ctx, frc.agent, folder);
  return folder;
}

/** The images of the screens that are not in the folder as plain files, as `<id>/<image>`; the agent's word. */
export async function missingShots(ctx: Ctx, frc: FrContext, folder: string, screens: readonly Screen[]): Promise<string[]> {
  const found = await agentFileNames(ctx, frc.agent, join(folder, frc.id));
  return screens.flatMap((s) => s.images).filter((image) => !found.has(image)).map((image) => `${frc.id}/${image}`);
}

/** What the build brief says about the design (ADR-007 §2.4). */
export interface DesignBrief {
  readonly id: string;
  readonly system: string;
  readonly screens: string;
  readonly viewports: readonly string[];
  readonly themes: readonly string[];
  readonly list: readonly Screen[];
  /** Where the session's own `egon exec uat` saves the images. */
  readonly exec: string;
}

/**
 * Every path is absolute, in the clone `work`: the Read tool takes absolute paths only, and a
 * session that joined `.git/egon/…` itself looked in the person's checkout (sandbox, 2026-12-12).
 */
export function designBrief(profile: Profile, id: string, screens: readonly Screen[], work: string): DesignBrief {
  return {
    id,
    system: join(work, profile.paths.design, SYSTEM),
    screens: join(work, profile.paths.design, SCREENS, id),
    viewports: profile.design.viewports.map(viewportName),
    themes: [...profile.design.themes],
    list: screens,
    exec: join(work, shotsPath('exec'), id),
  };
}

/** A pair the review compares (ADR-007 §2.5): both images by their absolute path in the clone. */
export interface ShotPair {
  readonly image: string;
  readonly scenario: string;
  readonly design: string;
  readonly build: string;
}

/** Every pair of the FR, with the build's images of `round`. */
export function shotPairs(profile: Profile, id: string, round: number, screens: readonly Screen[], work: string): ShotPair[] {
  return screens.flatMap((s) =>
    s.images.map((image) => ({
      image,
      scenario: s.scenario,
      design: join(work, profile.paths.design, SCREENS, id, image),
      build: join(work, shotsPath(round), id, image),
    })),
  );
}
