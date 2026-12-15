// Design in the repository (ADR-007 §2.1, §2.3): the design system in <design>/system/ and the
// screens of an FR in <design>/screens/<id>/, as HTML and CSS with images rendered from them by
// `egon render`. This module knows the names, the manifest and the README's table, and checks a
// folder as `egon validate` does; it renders nothing and loads no code of the project.
import { createHash } from 'node:crypto';
import type { DesignSettings, Theme, Viewport } from './profile.ts';
import { viewportName } from './profile.ts';

export const SYSTEM = 'system';
export const SCREENS = 'screens';
export const MANIFEST = 'MANIFEST.json';
export const README = 'README.md';
/** The system's CSS, which every screen is built from: its images change with it. */
export const SYSTEM_CSS = ['tokens.css', 'components.css'] as const;
export const PREVIEW = 'preview.html';

/** A screen's file: lower case letters, digits and `-`, no other dot than the one before `html`. */
export const SCREEN_FILE = /^[a-z0-9][a-z0-9-]*\.html$/;

/** An image's name, `<name>.<width>x<height>.<theme>.png`, as imageName makes it. */
export const IMAGE_FILE = /^([a-z0-9][a-z0-9-]*)\.([0-9]+x[0-9]+)\.(light|dark)\.png$/;

/** `<name>.<width>x<height>.<theme>.png` */
export function imageName(html: string, viewport: Viewport, theme: Theme): string {
  return `${html.replace(/\.html$/, '')}.${viewportName(viewport)}.${theme}.png`;
}

/** Every image an HTML file has, one per viewport and theme. */
export function imagesOf(html: string, design: DesignSettings): string[] {
  return design.viewports.flatMap((v) => design.themes.map((t) => imageName(html, v, t)));
}

export function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** What `egon render` wrote: the sha256 of every file the images were rendered from, by path below the design folder. */
export interface Manifest {
  readonly format: 1;
  readonly files: Readonly<Record<string, string>>;
}

export function parseManifest(text: string): Manifest | undefined {
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== 'object' || raw === null || (raw as { format?: unknown }).format !== 1) return undefined;
    const files = (raw as { files?: unknown }).files;
    if (typeof files !== 'object' || files === null || Array.isArray(files)) return undefined;
    if (Object.values(files).some((v) => typeof v !== 'string')) return undefined;
    return { format: 1, files: files as Record<string, string> };
  } catch {
    return undefined;
  }
}

export function renderManifest(files: ReadonlyMap<string, Buffer>): string {
  const sorted = [...files.keys()].sort();
  return `${JSON.stringify({ format: 1, files: Object.fromEntries(sorted.map((p) => [p, sha256(files.get(p) ?? '')])) }, null, 2)}\n`;
}

/** The README of `screens/<id>/`: `| File | Scenario |`, one row per HTML file. */
export function parseScreensReadme(text: string): { rows: Map<string, string>; problems: string[] } {
  const rows = new Map<string, string>();
  const problems: string[] = [];
  const table = text.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('|'));
  const cells = (line: string) => line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/^`|`$/g, ''));
  const [head, rule, ...body] = table;
  if (!head || cells(head).map((c) => c.toLowerCase()).join('|') !== 'file|scenario' || !rule || !/^[\s|:-]+$/.test(rule)) {
    return { rows, problems: ['has no table | File | Scenario |'] };
  }
  for (const line of body) {
    const [file = '', scenario = ''] = cells(line);
    if (!/^R[0-9]+\.[0-9]+$/.test(scenario)) problems.push(`row '${line}': '${scenario}' is not a scenario ID such as R1.2`);
    else if (rows.has(file)) problems.push(`names ${file} twice`);
    else rows.set(file, scenario);
  }
  return { rows, problems };
}

/** What a folder of the design holds: its files by name, read from a checkout or a commit. */
export type Folder = ReadonlyMap<string, Buffer>;

/**
 * The problems of an FR's screens (ADR-007 §2.3): the README's table, a file for every row and a
 * row for every file, scenarios the FR has, every image for every viewport and theme, and the
 * manifest against the files it was rendered from. `where` names the folder in each problem.
 */
export function screensProblems(where: string, id: string, screens: Folder | undefined, system: Folder, scenarios: ReadonlySet<string>, design: DesignSettings): string[] {
  if (!screens || screens.size === 0) return [`${where}/ is missing: /egon:design <id> makes it`];
  const problems: string[] = [];
  const html = [...screens.keys()].filter((n) => n.endsWith('.html')).sort();
  for (const name of html) if (!SCREEN_FILE.test(name)) problems.push(`${where}/${name}: a screen's name has only lower-case letters, digits and -, and no dot other than the one before html`);
  const readme = screens.get(README);
  if (!readme) problems.push(`${where}/${README} is missing: the table | File | Scenario |`);
  else {
    const table = parseScreensReadme(readme.toString('utf8'));
    for (const p of table.problems) problems.push(`${where}/${README} ${p}`);
    for (const [file, scenario] of table.rows) {
      if (!screens.has(file)) problems.push(`${where}/${README} names ${file}, which is not there`);
      if (!scenarios.has(scenario)) problems.push(`${where}/${README} maps ${file} to ${scenario}, which the FR does not have`);
    }
    for (const name of html) if (!table.rows.has(name)) problems.push(`${where}/${name} belongs to no scenario: it needs a row in ${README}`);
  }
  for (const name of html) {
    for (const v of design.viewports) {
      for (const t of design.themes) {
        if (!screens.has(imageName(name, v, t))) problems.push(`${where}/${name} has no image for ${viewportName(v)} ${t}: egon render`);
      }
    }
  }
  problems.push(...manifestProblems(where, screens, `${SCREENS}/${id}/`, system, html));
  return problems;
}

/**
 * The manifest against the files (ADR-007 §2.1): it names every file the images were rendered
 * from by its path below the design folder; each must still be there with the same sha256, and
 * every HTML file of the folder must be among them. `prefix` is the folder's own path below the
 * design folder (`screens/0042/`, `system/`).
 */
function manifestProblems(where: string, folder: Folder, prefix: string, system: Folder, html: readonly string[]): string[] {
  const text = folder.get(MANIFEST);
  const manifest = text ? parseManifest(text.toString('utf8')) : undefined;
  if (!manifest) return [`${where}/${MANIFEST} is ${text ? 'not a manifest egon can read' : 'missing'}: egon render writes it`];
  const stale: string[] = [];
  for (const name of html) if (manifest.files[`${prefix}${name}`] === undefined) stale.push(`${prefix}${name}`);
  for (const [path, hash] of Object.entries(manifest.files)) {
    const bytes = path.startsWith(prefix) ? folder.get(path.slice(prefix.length)) : path.startsWith(`${SYSTEM}/`) ? system.get(path.slice(SYSTEM.length + 1)) : undefined;
    if (!bytes || sha256(bytes) !== hash) stale.push(path);
  }
  // The system's CSS changes every screen, also where a page did not load it.
  for (const name of SYSTEM_CSS) {
    const bytes = system.get(name);
    if (bytes && manifest.files[`${SYSTEM}/${name}`] === undefined) stale.push(`${SYSTEM}/${name}`);
  }
  return stale.length === 0 ? [] : [`${where}: changed since its images were rendered: ${[...new Set(stale)].join(', ')}; egon render renders them again`];
}

/** The problems of the design system (ADR-007 §2.1): its files, the preview's images and its manifest. */
export function systemProblems(where: string, system: Folder, design: DesignSettings): string[] {
  if (system.size === 0) return [`${where}/ is missing: /egon:design makes it`];
  const problems: string[] = [];
  for (const name of [README, ...SYSTEM_CSS, PREVIEW]) if (!system.has(name)) problems.push(`${where}/${name} is missing`);
  for (const v of design.viewports) {
    for (const t of design.themes) {
      if (!system.has(`preview/${imageName(PREVIEW, v, t)}`)) problems.push(`${where}/${PREVIEW} has no image for ${viewportName(v)} ${t}: egon render system`);
    }
  }
  problems.push(...manifestProblems(where, system, `${SYSTEM}/`, system, [PREVIEW]));
  return problems;
}

/** The files of `<design>/<sub>/` out of a map of paths below the repository, by their path within that folder. */
export function folderOf(files: ReadonlyMap<string, Buffer>, design: string, sub: string): Map<string, Buffer> {
  const prefix = `${design}/${sub}/`;
  const out = new Map<string, Buffer>();
  for (const [path, bytes] of files) if (path.startsWith(prefix)) out.set(path.slice(prefix.length), bytes);
  return out;
}
