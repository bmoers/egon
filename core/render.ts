// egon render (ADR-007 §2.1): the images of the design system or of an FR's screens, rendered
// from their HTML with the project's Playwright, loaded from the project (egon brings no
// dependency of its own, ADR-002). A page lies under a made-up origin that only the design folder
// serves: `route` aborts every other request, `routeWebSocket` every socket, the context is
// offline, and a file:// URL Chromium refuses itself shows as a failed request. An HTML file that
// asked for anything outside is refused by name, and no image of it is written (checked live on
// 2026-12-12, CLAUDE.md). For a person, or /egon:design in the person's own session; refused in
// a session the core started, like every writing command.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { IMAGE_FILE, imageName, MANIFEST, PREVIEW, renderManifest, SCREEN_FILE, SCREENS, SYSTEM, SYSTEM_CSS } from './design.ts';
import { Failure, Refused, step, UsageError } from './errors.ts';
import type { DesignSettings, Theme, Viewport } from './profile.ts';
import { viewportName } from './profile.ts';
import { packageManagerAt, playwrightInstall } from './bun.ts';

/** The made-up origin the design folder is served under; nothing else answers. */
export const ORIGIN = 'http://design.egon';

/** As much of Playwright as egon uses (Page, BrowserContext and Route in its documentation). */
export interface PwRoute {
  request(): { url(): string };
  fulfill(o: { path: string }): Promise<void>;
  abort(code?: string): Promise<void>;
}
export interface PwPage {
  on(event: 'requestfailed', fn: (r: { url(): string; failure(): { errorText: string } | null }) => void): void;
  goto(url: string, o: { waitUntil: 'load'; timeout: number }): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  screenshot(o: { fullPage: boolean }): Promise<Buffer>;
}
export interface PwContext {
  route(pattern: string, fn: (route: PwRoute) => Promise<void>): Promise<void>;
  routeWebSocket(pattern: RegExp, fn: (ws: { url(): string; close(): Promise<void> | void }) => void): Promise<void>;
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
export interface PwBrowser {
  newContext(o: { viewport: Viewport; colorScheme: Theme; serviceWorkers: 'block'; offline: boolean }): Promise<PwContext>;
  close(): Promise<void>;
}
export interface PwChromium {
  launch(): Promise<PwBrowser>;
  executablePath(): string;
}


/** The project's Playwright: `playwright`, else `@playwright/test`, from its package.json; never egon's. */
export function projectChromium(top: string): { chromium: PwChromium; from: string } {
  const require = createRequire(join(top, 'package.json'));
  for (const name of ['playwright', '@playwright/test']) {
    let path: string;
    try {
      path = require.resolve(name);
    } catch {
      continue;
    }
    const mod = require(path) as { chromium?: PwChromium };
    if (mod.chromium) return { chromium: mod.chromium, from: name };
  }
  // The project's own package manager, by its lockfile (FR 0022).
  const pw = playwrightInstall(packageManagerAt(top));
  throw new UsageError(`the project has no Playwright: egon render renders with the project's own (ADR-007 §2.1)`, {
    steps: [step('Add it to the project, and its Chromium:', `${pw.add} && ${pw.browser}`)],
  });
}

/** Which folder: the system, or an FR's screens. */
export type RenderTarget = { readonly kind: 'system' } | { readonly kind: 'screens'; readonly id: string };

export interface RenderResult {
  readonly lines: string[];
  /** HTML files refused, with what they asked for. */
  readonly refused: readonly { readonly file: string; readonly asked: readonly string[] }[];
}

/** Renders every HTML file of the target, writes its images and the manifest. */
export async function render(chromium: PwChromium, top: string, design: string, settings: DesignSettings, target: RenderTarget): Promise<RenderResult> {
  const root = resolve(top, design);
  const folder = target.kind === 'system' ? join(root, SYSTEM) : join(root, SCREENS, target.id);
  const rel = target.kind === 'system' ? `${design}/${SYSTEM}` : `${design}/${SCREENS}/${target.id}`;
  // A link on the way would carry what render writes and removes outside the checkout (security
  // review, 2026-12-12): a repository may hold one, and a person runs render on what it holds.
  noLinkOnTheWay(top, folder);
  if (!existsSync(folder) || !lstatSync(folder).isDirectory()) {
    throw new UsageError(`there is no folder ${rel}/ in this checkout`, { steps: [step('/egon:design makes it, in Claude Code in this repository:', target.kind === 'system' ? '/egon:design' : `/egon:design ${target.id}`)] });
  }
  const html = target.kind === 'system' ? [PREVIEW] : readdirSync(folder).filter((n) => n.endsWith('.html')).sort();
  if (html.length === 0) throw new UsageError(`${rel}/ has no HTML file to render`);
  const badNames = html.filter((n) => target.kind === 'screens' && !SCREEN_FILE.test(n));
  if (badNames.length > 0) {
    throw new Refused(`${badNames.map((n) => `${rel}/${n}`).join(', ')}: a screen's name has lower case letters, digits and - only, and no other dot than the one before html`);
  }
  for (const n of html) if (!existsSync(join(folder, n))) throw new UsageError(`${rel}/${n} is missing`);
  const out = target.kind === 'system' ? join(folder, 'preview') : folder;
  // Where a page lies below the design folder: its URL under the made-up origin.
  const pathOf = (n: string) => `/${(target.kind === 'system' ? `${SYSTEM}/${n}` : `${SCREENS}/${target.id}/${n}`)}`;

  const refused: { file: string; asked: string[] }[] = [];
  const images = new Map<string, Buffer>();
  /** Every file a page was served, by its path below the design folder: what its images come from. */
  const served = new Set<string>();
  // A page may load from the system and from its own folder only, judged by the real path.
  const allowed = [join(root, SYSTEM), folder].map((dir) => realpathSync(dir));
  let browser: PwBrowser;
  try {
    browser = await chromium.launch();
  } catch (error) {
    throw new UsageError(`the project's Playwright cannot start its Chromium: ${String(error).split('\n')[0]}`, { steps: [step('Install it, in the project:', playwrightInstall(packageManagerAt(top)).browser)] });
  }
  try {
    for (const name of html) {
      const asked = new Set<string>();
      const mine = new Map<string, Buffer>();
      const files = new Set<string>();
      for (const viewport of settings.viewports) {
        for (const theme of settings.themes) {
          const shot = await renderOne(browser, root, allowed, pathOf(name), viewport, theme, asked, files);
          if (shot) mine.set(imageName(name, viewport, theme), shot);
        }
      }
      if (asked.size > 0) refused.push({ file: name, asked: [...asked].sort() });
      else {
        for (const [k, v] of mine) images.set(k, v);
        for (const f of files) served.add(f);
      }
    }
  } finally {
    await browser.close();
  }

  // The images of refused files go too: an old one would pass for the new markup.
  mkdirSync(out, { recursive: true });
  noLinkOnTheWay(top, out);
  const keep = new Set(html.filter((n) => !refused.some((r) => r.file === n)).flatMap((n) => settings.viewports.flatMap((v) => settings.themes.map((t) => imageName(n, v, t)))));
  const removed: string[] = [];
  for (const n of readdirSync(out)) {
    if (IMAGE_FILE.test(n) && !keep.has(n)) {
      rmSync(join(out, n), { force: true });
      removed.push(n);
    }
  }
  for (const [n, bytes] of images) writeReplacing(join(out, n), bytes);

  const lines = [
    ...html.filter((n) => !refused.some((r) => r.file === n)).map((n) => `rendered ${rel}/${n}: ${settings.viewports.length * settings.themes.length} image(s), ${settings.viewports.map(viewportName).join(', ')} in ${settings.themes.join(', ')}`),
    ...(removed.filter((n) => !images.has(n)).length > 0 ? [`removed ${removed.filter((n) => !images.has(n)).length} image(s) of files that are gone or refused`] : []),
    ...refused.map((r) => `refused ${rel}/${r.file}: it asked for ${r.asked.join(', ')}; a page loads only files of ${design}/${SYSTEM}/ and of its own folder, and no image of it was written`),
  ];
  if (refused.length > 0) return { lines, refused };

  // The manifest: every file the images were rendered from, by its path below the design folder
  // (ADR-007 §2.1), and the system's CSS, which every screen follows even where a page did not load it.
  const from = new Map<string, Buffer>();
  for (const rel of served) from.set(rel, readFileSync(join(root, rel)));
  for (const n of SYSTEM_CSS) {
    const path = join(root, SYSTEM, n);
    if (existsSync(path)) from.set(`${SYSTEM}/${n}`, readFileSync(path));
  }
  writeReplacing(join(folder, MANIFEST), renderManifest(from));
  lines.push(`wrote ${rel}/${MANIFEST}`);
  return { lines, refused };
}

/** Refuses a link at any folder from the checkout's top down to `path`, `path` included where it exists. */
function noLinkOnTheWay(top: string, path: string): void {
  const parts = relative(top, path).split(sep).filter((p) => p !== '');
  for (let i = 1; i <= parts.length; i++) {
    const at = join(top, ...parts.slice(0, i));
    if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Refused(`${relative(top, at)} is a link: egon render writes only into the checkout's own folders`);
  }
}

/** Writes through a temp file and a rename, which replaces a link at `path` itself, never its target. */
function writeReplacing(path: string, data: string | Buffer): void {
  const tmp = join(dirname(path), `.${basename(path)}.egon-tmp`);
  rmSync(tmp, { force: true });
  writeFileSync(tmp, data, { flag: 'wx' });
  renameSync(tmp, path);
}

/** One image of one page, or undefined when it asked for anything outside (`asked` gets it). */
async function renderOne(browser: PwBrowser, root: string, allowed: readonly string[], path: string, viewport: Viewport, theme: Theme, asked: Set<string>, served: Set<string>): Promise<Buffer | undefined> {
  const context = await browser.newContext({ viewport, colorScheme: theme, serviceWorkers: 'block', offline: true });
  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) {
        asked.add(url.href);
        return route.abort('blockedbyclient');
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(url.pathname);
      } catch {
        asked.add(`${url.pathname} (no path egon can read)`);
        return route.abort('blockedbyclient');
      }
      const file = resolve(root, `.${decoded}`);
      // The real path, so that a link on the way leads nowhere outside.
      const real = existsSync(file) ? realpathSync(file) : '';
      if (real === '' || !lstatSync(real).isFile() || !allowed.some((dir) => real.startsWith(dir + sep))) {
        asked.add(`${url.pathname} (not a file of the system or of this folder)`);
        return route.abort('blockedbyclient');
      }
      // By its path below the design folder, as the manifest names it: normalised, not as asked.
      served.add(relative(realpathSync(root), real).split(sep).join('/'));
      return route.fulfill({ path: real });
    });
    await context.routeWebSocket(/.*/, (ws) => {
      asked.add(ws.url());
      void ws.close();
    });
    const page = await context.newPage();
    // A file:// URL never reaches route: Chromium refuses it itself, and it shows here.
    page.on('requestfailed', (r) => {
      const url = r.url();
      if (!url.startsWith(`${ORIGIN}/`)) asked.add(url);
    });
    await page.goto(`${ORIGIN}${path}`, { waitUntil: 'load', timeout: 30_000 });
    await page.evaluate(() => (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }).document.fonts.ready.then(() => true));
    if (asked.size > 0) return undefined;
    return await page.screenshot({ fullPage: true });
  } catch (error) {
    throw new Failure(`rendering ${path} at ${viewportName(viewport)} ${theme}: ${String(error).split('\n')[0]}`);
  } finally {
    await context.close();
  }
}
