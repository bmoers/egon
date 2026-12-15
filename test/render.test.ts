// egon render (FR 0017 R2): names, refusals, the manifest and old images, against a stand-in for
// Playwright that requests what a page's href and src name (the real one was checked live, CLAUDE.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseManifest, sha256 } from '../core/design.ts';
import { UsageError, Refused } from '../core/errors.ts';
import { ORIGIN, projectChromium, render, type PwChromium, type PwRoute } from '../core/render.ts';
import type { DesignSettings } from '../core/profile.ts';
import { tempDir } from './helpers/ctx.ts';

const TWO_BY_TWO: DesignSettings = { viewports: [{ width: 1280, height: 800 }, { width: 390, height: 844 }], themes: ['light', 'dark'] };

/** Playwright as far as egon uses it: a page requests itself, then every href and src in it. */
function fakeChromium(exe: string): PwChromium & { launches: number } {
  const fake = {
    launches: 0,
    executablePath: () => exe,
    async launch() {
      fake.launches += 1;
      if (!existsSync(exe)) throw new Error(`browserType.launch: Executable doesn't exist at ${exe}`);
      return {
        async close() {},
        async newContext(o: { viewport: { width: number; height: number }; colorScheme: string }) {
          let handler: ((r: PwRoute) => Promise<void>) | undefined;
          return {
            async route(_p: string, fn: (r: PwRoute) => Promise<void>) {
              handler = fn;
            },
            async routeWebSocket() {},
            async close() {},
            async newPage() {
              const failed: ((r: { url(): string; failure(): { errorText: string } }) => void)[] = [];
              let body = '';
              const request = async (url: string) => {
                let fulfilled: string | undefined;
                await handler?.({ request: () => ({ url: () => url }), fulfill: async ({ path }) => void (fulfilled = path), abort: async () => {} });
                return fulfilled;
              };
              return {
                on(_e: 'requestfailed', fn: (r: { url(): string; failure(): { errorText: string } }) => void) {
                  failed.push(fn);
                },
                async goto(url: string) {
                  const path = await request(url);
                  body = path ? readFileSync(path, 'utf8') : '';
                  for (const m of body.matchAll(/(?:href|src)="([^"]+)"/g)) {
                    const next = new URL(m[1] ?? '', url).href;
                    if (next.startsWith('file:')) for (const fn of failed) fn({ url: () => next, failure: () => ({ errorText: 'other' }) });
                    else await request(next);
                  }
                },
                async evaluate() {
                  return true;
                },
                async screenshot() {
                  return Buffer.from(`png of ${body.length} at ${o.viewport.width}x${o.viewport.height} ${o.colorScheme}`);
                },
              };
            },
          };
        },
      };
    },
  };
  return fake as unknown as PwChromium & { launches: number };
}

function project(t: Parameters<typeof tempDir>[0]) {
  const top = tempDir(t);
  const exe = join(top, 'chromium');
  writeFileSync(exe, '');
  const write = (files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(top, path, '..'), { recursive: true });
      writeFileSync(join(top, path), text);
    }
  };
  write({ 'docs/design/system/tokens.css': ':root{--a:1}', 'docs/design/system/components.css': '.b{}' });
  return { top, exe, write, screens: join(top, 'docs/design/screens/0042') };
}

// R2.1, R2.4
test('one image per viewport and theme, and a manifest of what they were rendered from', async (t) => {
  const p = project(t);
  p.write({ 'docs/design/screens/0042/list-empty.html': '<link rel="stylesheet" href="../../system/components.css">' });
  const r = await render(fakeChromium(p.exe), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0042' });
  assert.deepEqual(r.refused, []);
  assert.deepEqual(readdirSync(p.screens).filter((n) => n.endsWith('.png')).sort(), [
    'list-empty.1280x800.dark.png',
    'list-empty.1280x800.light.png',
    'list-empty.390x844.dark.png',
    'list-empty.390x844.light.png',
  ]);
  const manifest = parseManifest(readFileSync(join(p.screens, 'MANIFEST.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest?.files ?? {}), ['screens/0042/list-empty.html', 'system/components.css', 'system/tokens.css']);
  assert.equal(manifest?.files['system/tokens.css'], sha256(':root{--a:1}'));
});

// R2.3
test('a screen that asks for anything outside the design folder is refused by name, without an image', async (t) => {
  const p = project(t);
  p.write({
    'docs/design/screens/0042/ok.html': '<p>ok</p>',
    'docs/design/screens/0042/font.html': '<link rel="stylesheet" href="https://fonts.example.com/a.css">',
    'docs/design/screens/0042/hosts.html': '<img src="file:///etc/hosts">',
    'docs/design/screens/0042/up.html': '<link rel="stylesheet" href="../../../outside.css">',
  });
  writeFileSync(join(p.screens, 'font.1280x800.light.png'), 'an old image');
  const r = await render(fakeChromium(p.exe), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0042' });
  assert.deepEqual(
    r.refused.map((x) => [x.file, x.asked]),
    [
      ['font.html', ['https://fonts.example.com/a.css']],
      ['hosts.html', ['file:///etc/hosts']],
      ['up.html', ['/outside.css (not a file of the system or of this folder)']],
    ],
  );
  assert.deepEqual(readdirSync(p.screens).filter((n) => n.endsWith('.png')).map((n) => n.split('.')[0]).filter((n, i, a) => a.indexOf(n) === i), ['ok'], 'the old image of a refused file goes too');
  assert.ok(!existsSync(join(p.screens, 'MANIFEST.json')), 'no manifest while a file is refused');
  assert.match(r.lines.join('\n'), /^refused docs\/design\/screens\/0042\/font\.html: it asked for https:\/\/fonts\.example\.com\/a\.css; a page loads only files of docs\/design\/system\/ and of its own folder/m);
});

// R2.5, and images of a file that is gone
test('a name with a dot is refused; the images of a file that is gone go', async (t) => {
  const p = project(t);
  p.write({ 'docs/design/screens/0042/list.empty.html': '<p/>' });
  await assert.rejects(render(fakeChromium(p.exe), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0042' }), (e: unknown) => e instanceof Refused && /a screen's name has only lower-case letters, digits and -/.test(e.message));
  p.write({ 'docs/design/screens/0042/list-empty.html': '<p/>' });
  writeFileSync(join(p.screens, 'list.empty.html'), '');
  writeFileSync(join(p.screens, 'gone.1280x800.light.png'), 'old');
  const { rmSync } = await import('node:fs');
  rmSync(join(p.screens, 'list.empty.html'));
  const r = await render(fakeChromium(p.exe), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0042' });
  assert.ok(!existsSync(join(p.screens, 'gone.1280x800.light.png')));
  assert.match(r.lines.join('\n'), /removed 1 image\(s\) of files that are gone or refused/);
});

test('the system: preview.html into system/preview/, its manifest by path below the design folder', async (t) => {
  const p = project(t);
  p.write({ 'docs/design/system/preview.html': '<link rel="stylesheet" href="components.css">' });
  await render(fakeChromium(p.exe), p.top, 'docs/design', { viewports: [{ width: 1280, height: 800 }], themes: ['light'] }, { kind: 'system' });
  assert.deepEqual(readdirSync(join(p.top, 'docs/design/system/preview')), ['preview.1280x800.light.png']);
  const manifest = parseManifest(readFileSync(join(p.top, 'docs/design/system/MANIFEST.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest?.files ?? {}), ['system/components.css', 'system/preview.html', 'system/tokens.css']);
  assert.equal(ORIGIN, 'http://design.egon');
});

// R2.2
test("no Playwright in the project, or no Chromium for it: refused, with how to install them", async (t) => {
  const p = project(t);
  writeFileSync(join(p.top, 'package.json'), '{"name":"x"}');
  assert.throws(() => projectChromium(p.top), (e: unknown) => e instanceof UsageError && /the project has no Playwright/.test(e.message) && /npm install --save-dev playwright && npx playwright install chromium/.test(JSON.stringify(e.turn)));
  p.write({ 'docs/design/screens/0042/a.html': '<p/>' });
  await assert.rejects(render(fakeChromium(join(p.top, 'no-chromium')), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0042' }), (e: unknown) => e instanceof UsageError && /the project's Playwright cannot start its Chromium: Error: browserType\.launch: Executable doesn't exist/.test(e.message));
});

// review, 2026-12-12
test('a link to a folder outside, a file of another screen and a broken escape are refused too', async (t) => {
  const p = project(t);
  const { symlinkSync } = await import('node:fs');
  const outside = join(p.top, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.css'), 'body{}');
  p.write({
    'docs/design/screens/0042/linked.html': '<link rel="stylesheet" href="assets/secret.css">',
    'docs/design/screens/0042/other.html': '<link rel="stylesheet" href="../0041/a.css">',
    'docs/design/screens/0042/escape.html': '<link rel="stylesheet" href="bad%E0.css">',
    'docs/design/screens/0041/a.css': 'p{}',
  });
  symlinkSync(outside, join(p.screens, 'assets'));
  const r = await render(fakeChromium(p.exe), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0042' });
  assert.deepEqual(
    r.refused.map((x) => [x.file, x.asked[0]]),
    [
      ['escape.html', '/screens/0042/bad%E0.css (no path egon can read)'],
      ['linked.html', '/screens/0042/assets/secret.css (not a file of the system or of this folder)'],
      ['other.html', '/screens/0041/a.css (not a file of the system or of this folder)'],
    ],
  );
});

// security review, 2026-12-12
test('render writes nowhere outside: a linked folder is refused, a linked manifest is replaced, not followed', async (t) => {
  const p = project(t);
  const { symlinkSync, lstatSync: lstat } = await import('node:fs');
  const victim = join(p.top, 'victim.txt');
  writeFileSync(victim, 'keep me');
  p.write({ 'docs/design/screens/0042/a.html': '<p/>' });
  symlinkSync(victim, join(p.screens, 'MANIFEST.json'));
  await render(fakeChromium(p.exe), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0042' });
  assert.equal(readFileSync(victim, 'utf8'), 'keep me');
  assert.equal(lstat(join(p.screens, 'MANIFEST.json')).isSymbolicLink(), false);
  const elsewhere = join(p.top, 'elsewhere');
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, 'b.html'), '<p/>');
  symlinkSync(elsewhere, join(p.top, 'docs/design/screens/0043'));
  await assert.rejects(render(fakeChromium(p.exe), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0043' }), (e: unknown) => e instanceof Refused && /docs\/design\/screens\/0043 is a link/.test(e.message));
  assert.deepEqual(readdirSync(elsewhere), ['b.html']);
});

// code review, 2026-12-12
test('the manifest names a served file by its normalised path, not as the page asked for it', async (t) => {
  const p = project(t);
  p.write({ 'docs/design/screens/0042/a.html': '<link rel="stylesheet" href="../../system//components.css">' });
  await render(fakeChromium(p.exe), p.top, 'docs/design', TWO_BY_TWO, { kind: 'screens', id: '0042' });
  const manifest = parseManifest(readFileSync(join(p.screens, 'MANIFEST.json'), 'utf8'));
  assert.deepEqual(Object.keys(manifest?.files ?? {}), ['screens/0042/a.html', 'system/components.css', 'system/tokens.css']);
});
