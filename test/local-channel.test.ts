import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { basename, join } from 'node:path';
import { ConsoleChannel, type AskedQuestion } from '../core/channels.ts';
import { runCatalogs } from '../core/commands/run.ts';
import { MESSAGES } from '../core/i18n.ts';
import { LocalChannel, SECURITY_HEADERS, STATIC_FILES, type LocalChannelOptions } from '../core/local-channel.ts';
import { parseLocal } from '../core/local.ts';
import { LookAgain } from '../core/look.ts';
import { locateRepo } from '../core/repo.ts';
import { setHalt, setWatch } from '../core/runstate.ts';
import { initialFrState, readFrState, saveProfileSnapshot, writeFrState, type FrState } from '../core/state.ts';
import { fakeRunner, result, tempDir, testCtx, type Call } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { makeWorld, REVIEW_CLEAN } from './helpers/run-world.ts';

interface Answer {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
  readonly bytes: Buffer;
}

/** A request; `path` goes out as given, without the normalising of URL. */
function call(url: string, options: { method?: string; host?: string; origin?: string; cookie?: string; body?: string; path?: string } = {}): Promise<Answer> {
  const u = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: u.port,
        path: options.path ?? u.pathname,
        method: options.method ?? 'GET',
        headers: {
          host: options.host ?? u.host,
          ...(options.origin ? { origin: options.origin } : {}),
          ...(options.cookie ? { cookie: options.cookie } : {}),
          ...(options.body !== undefined ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), bytes: Buffer.concat(chunks) }));
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

/** Trades the token for the cookie, as the browser does when run opens the page. */
async function login(keyUrl: string): Promise<{ cookie: string; setCookie: string }> {
  const r = await call(keyUrl);
  assert.equal(r.status, 303);
  assert.equal(r.headers['location'], '/');
  const setCookie = String((r.headers['set-cookie'] as string[] | undefined)?.[0] ?? '');
  return { cookie: setCookie.split(';')[0] ?? '', setCookie };
}

const QUESTION: AskedQuestion = {
  id: 'a1b2c3d4',
  refs: {},
  fr: '0003',
  stage: 'build',
  text: 'Default length? <script>alert(1)</script>',
  context: 'T3 & "the default"',
  options: ['40', '80'],
  askedAt: '2026-12-01T09:00:00.000Z',
  deadline: '2026-12-02T09:00:00.000Z',
};

async function channel(t: TestContext, options: Partial<LocalChannelOptions> = {}, env: Record<string, string> = {}) {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  // The channel's own env: PATH and TERM_PROGRAM decide the way of notifications.
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris', ...env } });
  const { runner, calls } = fakeRunner(async () => result(''));
  const local = new LocalChannel(ctx, r, { notify: 'osascript', runner, ...options });
  const keyUrl = await local.start();
  t.after(() => local.close());
  const origin = new URL(keyUrl).origin;
  const token = keyUrl.split('/t/')[1] ?? '';
  return { local, ctx, r, keyUrl, origin, page: `${origin}/`, token, calls };
}

const noToken = (calls: readonly Call[], token: string) =>
  calls.every((c) => !c.command.includes(token) && !c.args.join(' ').includes(token));

test('the key: the token is traded once for a cookie, then the page without it; nothing without the cookie', async (t) => {
  const c = await channel(t);
  assert.match(c.keyUrl, /^http:\/\/127\.0\.0\.1:[0-9]+\/t\/[A-Za-z0-9_-]{32}$/);
  const without = await call(c.page);
  assert.equal(without.status, 403);
  assert.match(without.body, /Open the link from your terminal/);
  assert.ok(!without.body.includes(c.token), 'the hint page never shows the token');
  assert.equal((await call(`${c.origin}/t/wrong`)).status, 403);
  assert.equal((await call(`${c.origin}/count`)).status, 403);

  const { cookie, setCookie } = await login(c.keyUrl);
  const port = new URL(c.keyUrl).port;
  assert.match(setCookie, new RegExp(`^egon_${port}=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800$`));
  assert.ok(!setCookie.includes(c.token), 'the cookie is not the token');

  const page = await call(c.page, { cookie });
  assert.equal(page.status, 200);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(page.headers[name.toLowerCase()], value);
  assert.match(page.body, /<script src="\/app\.js" defer><\/script>/);
  assert.doesNotMatch(page.body, /<script>|style=|https?:\/\/(?!127)/);
  assert.ok(!page.body.includes(c.token));
  assert.equal((await call(c.page, { cookie: `${cookie}x` })).status, 403);
  assert.equal((await call(c.page, { cookie, host: 'evil.test' })).status, 421);
  assert.equal((await call(`${c.origin}/egon.css`)).status, 200);
  const count = JSON.parse((await call(`${c.origin}/count`, { cookie })).body);
  assert.deepEqual({ ...count, state: undefined }, { open: 0, title: `egon · ${basename(c.r.main)}`, events: 0, state: undefined });
  assert.match(count.state, /^[0-9a-f]{16}$/, 'a version of the run state for app.js');
});

test('a question: escaped on the page, counted in the title, answered once with cookie and Origin', async (t) => {
  const c = await channel(t);
  const { cookie } = await login(c.keyUrl);
  await c.local.ask(QUESTION);
  const page = (await call(c.page, { cookie })).body;
  assert.match(page, /<title>\(1\) egon · [^<]+<\/title>/);
  assert.match(page, /<link rel="icon" href="\/favicon-notify\.svg"/);
  // No run state with a title (an older one, or none): the ID alone, nothing made up.
  assert.ok(page.includes('<span class="question__ref"><span class="id">FR 0003</span></span>'));
  assert.match(page, /Default length\? &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(page, /T3 &amp; &quot;the default&quot;/);

  const formKey = /name="key" value="([^"]+)"/.exec(page)?.[1] ?? '';
  assert.ok(formKey.length > 20 && !formKey.includes(c.token));
  const form = (text: string, asked = QUESTION.askedAt, key = formKey) => `fr=0003&asked=${encodeURIComponent(asked)}&key=${key}&text=${encodeURIComponent(text)}`;
  const post = (body: string, extra: { origin?: string; cookie?: string } = {}) => call(`${c.origin}/answer`, { method: 'POST', body, ...extra });
  // Another page on 127.0.0.1 is the same site: it has the cookie and Origin null, not the key.
  assert.equal((await post(form('80', QUESTION.askedAt, ''), { cookie, origin: 'null' })).status, 403, 'no form key');
  assert.equal((await post(form('80', QUESTION.askedAt, 'guess'), { cookie, origin: 'null' })).status, 403, 'wrong form key');
  assert.equal((await post(form('80'), { origin: 'null' })).status, 403, 'no cookie');
  assert.equal((await post(form('80'), { cookie })).status, 403, 'no Origin');
  assert.equal((await post(form('80'), { cookie, origin: 'http://evil.test' })).status, 403);
  assert.equal((await post(form('80', 'other'), { cookie, origin: 'null' })).status, 409);
  assert.equal((await post(form('  '), { cookie, origin: c.origin })).status, 400);
  assert.equal(await c.local.poll(QUESTION), undefined);
  // What a browser sends under no-referrer.
  assert.equal((await post(`fr=0003&asked=2026-12-01T09%3A00%3A00.000Z&key=${formKey}&option=80&text=`, { cookie, origin: 'null' })).status, 303);
  assert.deepEqual(await c.local.poll(QUESTION), { text: '80', sender: 'boris', at: '2026-12-01T09:00:00.000Z' });
  assert.equal((await post(form('40'), { cookie, origin: 'null' })).status, 409, 'answered once');

  // The terminal gets the link with the key again at every question; the bell rings.
  assert.ok(c.ctx.captured.stdout.some((l) => l === `local page: ${c.keyUrl}`));
  assert.ok(c.ctx.captured.raw.includes('\u0007'));
});

test('run opens the page through osascript on stdin; the token is in no process argument', async (t) => {
  const c = await channel(t);
  await c.local.openPage();
  const open = c.calls[0];
  assert.equal(open?.command, 'osascript');
  assert.deepEqual(open?.args, ['-']);
  assert.equal(open?.options.input, `open location "${c.keyUrl}"\n`);
  await c.local.ask(QUESTION);
  await c.local.notify({ event: 'stopped', fr: '0004', line: 'stop condition 6 with session text', next: 'n' });
  await c.local.notify({ event: 'info', line: 'nothing to take', next: 'n' });
  assert.deepEqual(c.calls.slice(1).map((x) => x.args.slice(-2)), [
    ['egon', 'a question about FR 0003 is open'],
    ['egon', 'FR 0004: stopped'],
  ]);
  assert.ok(noToken(c.calls, c.token));
});

test('notifications auto: terminal-notifier when installed, with fixed arguments and the page without the token', async (t) => {
  const bin = tempDir(t);
  writeFileSync(join(bin, 'terminal-notifier'), '#!/bin/sh\n');
  chmodSync(join(bin, 'terminal-notifier'), 0o755);
  const c = await channel(t, { notify: 'auto' }, { PATH: bin });
  assert.equal(c.local.notifier, `terminal-notifier (${join(bin, 'terminal-notifier')})`);
  await c.local.ask(QUESTION);
  const sent = c.calls.at(-1);
  assert.equal(sent?.command, join(bin, 'terminal-notifier'));
  assert.deepEqual(sent?.args, ['-title', 'egon', '-message', 'a question about FR 0003 is open', '-group', `egon-${basename(c.r.main)}`, '-open', c.page]);
  assert.ok(noToken(c.calls, c.token));
});

test('notifications auto: OSC 9 in ghostty, iTerm and WezTerm, else osascript; off rings the bell only; a start with its title', async (t) => {
  const empty = tempDir(t);
  const osc = await channel(t, { notify: 'auto' }, { PATH: empty, TERM_PROGRAM: 'ghostty' });
  assert.equal(osc.local.notifier, 'OSC 9 (ghostty)');
  await osc.local.ask(QUESTION);
  assert.deepEqual(osc.ctx.captured.raw, ['\u0007', '\u001b]9;a question about FR 0003 is open\u0007']);
  assert.equal(osc.calls.length, 0);

  // The start of an FR, with its title (Boris, 2026-12-10).
  await osc.local.notify({ event: 'started', fr: '0013', title: 'The pages describe the specs', line: 'work begins: The pages describe the specs', next: 'follow it with egon watch 0013' });
  assert.deepEqual(osc.ctx.captured.raw.slice(2), ['\u0007', '\u001b]9;FR 0013 started: The pages describe the specs\u0007']);

  const plain = await channel(t, { notify: 'auto' }, { PATH: empty, TERM_PROGRAM: 'Apple_Terminal' });
  assert.equal(plain.local.notifier, 'osascript');

  const off = await channel(t, { notify: 'off' });
  await off.local.ask(QUESTION);
  assert.deepEqual(off.ctx.captured.raw, ['\u0007']);
  assert.equal(off.calls.length, 0);
});

test('run with language de: the page in English, the desktop notification in German (FR 0005)', async (t) => {
  const r = await locateRepo(testCtx({ cwd: (await makeRepo(t)).work }));
  const catalogs = await runCatalogs(testCtx({ cwd: r.main }), r, parseLocal('---\nlanguage: de\n---\n'));
  assert.equal(catalogs.page, MESSAGES.en);
  assert.equal(catalogs.person, MESSAGES.de);
  const c = await channel(t, { m: catalogs.page, notifyM: catalogs.person });
  const { cookie } = await login(c.keyUrl);
  await c.local.ask(QUESTION);
  const page = (await call(c.page, { cookie })).body;
  assert.match(page, /<html lang="en">/);
  assert.match(page, />Open questions<\/h2>/);
  assert.match(page, />Waiting for input<\/span>/);
  assert.deepEqual(c.calls.at(-1)?.args.slice(-2), ['egon', 'Frage zu FR 0003 offen'], 'the notification in German');
  await c.local.notify({ event: 'merged', fr: '0003', line: MESSAGES.en.merged('0003', 'abc1234'), next: MESSAGES.en.queueGoesOn });
  assert.match((await call(c.page, { cookie })).body, /FR 0003 is merged/, 'the notice on the page in English');
  assert.equal(c.calls.at(-1)?.args.at(-1), MESSAGES.de.event('merged', '0003'), 'its notification in German');
  // The terminal channel of the run prints with English labels.
  const ctx = testCtx({ cwd: r.main });
  await new ConsoleChannel(ctx, catalogs.page).notify({ event: 'merged', fr: '0003', line: 'x', next: MESSAGES.en.queueGoesOn });
  assert.match(ctx.captured.stdout.join('\n'), /^\[merged\] FR 0003: x\n  next: the run continues with the queue$/m);
});

test('Look again now ends the watching run\'s pause; it is guarded like an answer (FR 0007)', async (t) => {
  const look = new LookAgain();
  const c = await channel(t, { look });
  setWatch(c.r, { since: '2026-12-02T08:58:00.000Z', next: '2026-12-02T09:00:00.000Z', end: 'waiting_approval', message: 'merge: manual' });
  const { cookie } = await login(c.keyUrl);
  const page = (await call(c.page, { cookie })).body;
  assert.equal(page.match(/<form method="post" action="\/look">/g)?.length, 1, 'in the watch banner');
  const formKey = /name="key" value="([^"]+)"/.exec(page)?.[1] ?? '';
  const paused = look.pause(120_000, (_ms, signal) => new Promise((resolve) => signal?.addEventListener('abort', () => resolve(), { once: true })));
  const post = (extra: { origin?: string; cookie?: string; body?: string }) => call(`${c.origin}/look`, { method: 'POST', origin: 'null', cookie, body: `key=${formKey}`, ...extra });
  assert.equal((await post({ cookie: '' })).status, 403, 'no cookie');
  assert.equal((await post({ origin: 'http://evil.test' })).status, 403, 'another origin');
  assert.equal((await post({ body: 'key=wrong' })).status, 403, 'a wrong form key');
  assert.equal(look.pausing, true, 'refused: the pause goes on');
  const ok = await post({});
  assert.equal(ok.status, 303);
  assert.equal(ok.headers['location'], '/');
  await paused;
  assert.equal(look.pausing, false);
});

test('without watching: no Look again now, and POST /look answers 409 (FR 0007)', async (t) => {
  const c = await channel(t);
  setWatch(c.r, { since: '2026-12-02T08:58:00.000Z', next: '2026-12-02T09:00:00.000Z', end: 'idle', message: 'nothing to take' });
  await c.local.ask(QUESTION);
  const { cookie } = await login(c.keyUrl);
  const page = (await call(c.page, { cookie })).body;
  assert.ok(!page.includes('action="/look"'));
  const formKey = /name="key" value="([^"]+)"/.exec(page)?.[1] ?? '';
  assert.equal((await call(`${c.origin}/look`, { method: 'POST', origin: 'null', cookie, body: `key=${formKey}` })).status, 409);
});

test('FR 0055 R4.5: the card shows a description, not its command, and paths from the clone', async (t) => {
  const c = await channel(t);
  const { cookie } = await login(c.keyUrl);
  const log = join(c.r.stateDir, 'session.jsonl');
  const tool = (name: string, input: unknown) => ({ type: 'tool_use', name, input });
  const content = [tool('Edit', { file_path: join(c.r.main, '.egon', 'work', '0001', 'src/a.ts') }), tool('Bash', { command: 'npm test', description: 'Run the tests of the parser' })];
  mkdirSync(c.r.stateDir, { recursive: true });
  writeFileSync(log, `${JSON.stringify({ type: 'assistant', message: { content } })}\n`);
  const state = initialFrState({ id: '0001', base: 'main', baseSha: 'abc', worktree: '/w', startedAt: '2026-12-01T08:00:00Z' });
  writeFrState(c.r, { ...state, sessions: [{ kind: 'build', id: 'a', round: 0, startedAt: '2026-12-01T08:00:01Z', log }] } as FrState);
  const page = (await call(c.page, { cookie })).body;
  assert.match(page, /<pre class="pre"[^>]*>Edit src\/a\.ts\nRun the tests of the parser<\/pre>/);
  assert.ok(!page.includes('npm test'));
});

/** A channel started on a repository whose events.jsonl holds `lines` (FR 0003). */
async function channelAfter(t: TestContext, lines: readonly string[]) {
  const repo = await makeRepo(t);
  const r = await locateRepo(testCtx({ cwd: repo.work, env: repo.env }));
  mkdirSync(r.stateDir, { recursive: true });
  writeFileSync(join(r.stateDir, 'events.jsonl'), `${lines.join('\n')}\n`);
  const { runner } = fakeRunner(async () => result(''));
  const local = new LocalChannel(testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris' } }), r, { notify: 'off', runner });
  const keyUrl = await local.start();
  t.after(() => local.close());
  const { cookie } = await login(keyUrl);
  const origin = new URL(keyUrl).origin;
  return { local, page: async () => (await call(`${origin}/`, { cookie })).body, count: async () => JSON.parse((await call(`${origin}/count`, { cookie })).body) as { events: number } };
}

const ev = (at: string, event: string, extra: Record<string, string> = {}) => JSON.stringify({ at, event, ...extra });
const noticesOf = (html: string) => html.match(/<li class="notice /g)?.length ?? 0;

test('the notices of earlier runs: with their time, line, next step and link, the newer on top; other events left out (FR 0003)', async (t) => {
  const c = await channelAfter(t, [
    ev('2026-12-01T08:00:00.000Z', 'notice:stopped', { fr: '0002', detail: 'stop condition 6', next: 'move it back', link: 'https://github.com/o/r/pull/4' }),
    ev('2026-12-01T09:00:00.000Z', 'notice:stopped', { fr: '0003', detail: 'stop condition 7' }),
    ev('2026-12-01T09:30:00.000Z', 'blocked', { fr: '0003' }),
  ]);
  const page = await c.page();
  assert.equal(noticesOf(page), 2);
  assert.ok(page.indexOf('stop condition 7') < page.indexOf('stop condition 6'), 'the newer on top');
  assert.equal(page.match(/class="next__label"/g)?.length, 1, 'only the one with a next step shows one');
  // The label is a row of its own above the text, not beside it: no `.next` around the two.
  assert.match(page, /<div class="notice__body">\n.*\n<span class="next__label">Next step<\/span>\n<span>move it back<\/span>\n/);
  assert.match(page, /Pull request #4/);
  assert.match(page, /<time datetime="2026-12-01T08:00:00\.000Z">/);
  // New notices of this run go on top of them.
  await c.local.notify({ event: 'merged', fr: '0001', line: 'now', next: '' });
  const after = await c.page();
  assert.ok(after.indexOf('now') < after.indexOf('stop condition 7'));
});

test('earlier notices: at most 50 on the page, newest on top; a broken line skipped; escaped; /count counts none (FR 0003)', async (t) => {
  const lines = Array.from({ length: 60 }, (_, i) => ev(`2026-12-01T08:${String(i).padStart(2, '0')}:00.000Z`, 'notice:info', { detail: `notice ${i} <b>` }));
  lines.splice(30, 0, '{kaputt');
  const c = await channelAfter(t, lines);
  const page = await c.page();
  assert.equal(noticesOf(page), 50);
  assert.ok(page.indexOf('notice 59') < page.indexOf('notice 58'), 'newest on top');
  assert.ok(!page.includes('notice 9 '), 'the oldest ten are not there');
  assert.ok(page.includes('notice 59 &lt;b&gt;') && !page.includes('<b>'), 'escaped');
  assert.equal((await c.count()).events, 0, 'loaded notices are no new events');
});

test('in German: page, title and notification from the catalog', async (t) => {
  const c = await channel(t, { m: MESSAGES.de });
  const { cookie } = await login(c.keyUrl);
  await c.local.ask(QUESTION);
  const page = (await call(c.page, { cookie })).body;
  assert.match(page, /<html lang="de">/);
  assert.match(page, />Offene Fragen<\/h2>/);
  assert.match(page, /<button class="btn btn--primary" type="submit">Antwort senden<\/button>/);
  assert.match(page, />Wartet auf Eingabe<\/span>/);
  assert.match(page, /<span>Antworten bis <time datetime="2026-12-02T09:00:00\.000Z">[^<]+<\/time> \(in 24 Std\.\)<\/span><\/span>/);
  assert.deepEqual(c.calls.at(-1)?.args.slice(-2), ['egon', 'Frage zu FR 0003 offen']);
  assert.match((await call(c.page)).body, /Den Link aus dem Terminal öffnen/);
});

test('channels.local and language in egon.local.md', () => {
  assert.deepEqual(parseLocal('---\nchannels:\n  local: {}\n---\n').localChannel, { notify: 'auto' });
  assert.deepEqual(parseLocal('---\nchannels:\n  local:\n    port: 4310\n    notify: terminal-notifier\n---\n').localChannel, { port: 4310, notify: 'terminal-notifier' });
  assert.equal(parseLocal('---\n---\n').localChannel, undefined);
  assert.throws(() => parseLocal('---\nchannels:\n  local:\n    notify: growl\n---\n'), /channels.local.notify/);
  assert.throws(() => parseLocal('---\nchannels:\n  local:\n    port: 80\n---\n'), /between 1024 and 65535/);
  assert.equal(parseLocal('---\nlanguage: de-CH\n---\n').language, 'de-CH');
  assert.throws(() => parseLocal('---\nlanguage: Deutsch\n---\n'), /language must be a language code/);
});

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

test('a run with the local page: the answer comes from the page; the token is in no file of the run state', async (t) => {
  const w = await makeWorld(t);
  const { runner, calls } = fakeRunner(async () => result(''));
  const local = new LocalChannel(w.ctx, w.r, { notify: 'osascript', runner });
  const keyUrl = await local.start();
  t.after(() => local.close());
  const token = keyUrl.split('/t/')[1] ?? '';
  await local.openPage();
  const { cookie } = await login(keyUrl);
  w.channels = [w.channel, local];
  // The person answers on the page as soon as the question shows there.
  const ask = local.ask.bind(local);
  local.ask = async (q) => {
    await ask(q);
    const page = (await call(`${new URL(keyUrl).origin}/`, { cookie })).body;
    const formKey = /name="key" value="([^"]+)"/.exec(page)?.[1] ?? '';
    const body = `fr=${q.fr}&asked=${encodeURIComponent(q.askedAt)}&key=${formKey}&text=80`;
    assert.equal((await call(`${new URL(keyUrl).origin}/answer`, { method: 'POST', origin: 'null', cookie, body })).status, 303);
  };
  w.script = async (s) => {
    if (s.kind === 'build') return { status: 'question', question: { text: 'Default length?', context: 'T3', options: [] } };
    if (s.kind === 'resume') {
      await w.build(s.cwd);
      return { status: 'done', summary: 'a' };
    }
    return REVIEW_CLEAN;
  };
  assert.equal((await w.run()).end, 'idle');
  assert.equal(readFrState(w.r, '0001')?.questions[0]?.answer?.channel, 'local');
  for (const file of filesUnder(w.r.stateDir)) {
    assert.ok(!readFileSync(file).toString('latin1').includes(token), `token in ${file}`);
  }
  assert.ok(calls.length > 1);
  assert.ok(noToken(calls.slice(1), token), 'token in a notification');
  assert.ok(noToken([calls[0] as Call], token), 'token in the arguments of open location');
});

const ASSETS = join(import.meta.dirname, '..', 'assets', 'dashboard');

test('the fixed list goes out without the cookie, with its Content-Type and the bytes of assets/dashboard', async (t) => {
  const c = await channel(t);
  const types = new Set<string>();
  for (const [path, f] of Object.entries(STATIC_FILES)) {
    const r = await call(`${c.origin}${path}`);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers['content-type'], f.type, path);
    assert.ok(r.bytes.equals(readFileSync(join(ASSETS, f.file))), `${path} is the file`);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(r.headers[name.toLowerCase()], value, `${path}: ${name}`);
    assert.equal(r.headers['set-cookie'], undefined);
    types.add(f.type);
  }
  assert.deepEqual([...types].sort(), ['font/woff2', 'image/png', 'image/svg+xml', 'text/css; charset=utf-8', 'text/javascript; charset=utf-8']);
  // The Host check comes first, for these files too.
  assert.equal((await call(`${c.origin}/egon.css`, { host: 'evil.test' })).status, 421);
  // Only GET: a POST to a file of the list needs the cookie like everything else.
  assert.equal((await call(`${c.origin}/egon.css`, { method: 'POST', body: '' })).status, 403);
});

test('anything off the list: the hint without the cookie, the 404 page with it; no path reaches the file system', async (t) => {
  const c = await channel(t);
  const { cookie } = await login(c.keyUrl);
  const paths = [
    '/style.css',
    '/mark.svg',
    '/egon.css/',
    '/EGON.CSS',
    '/fonts/',
    '/fonts/OFL-TiltNeon.txt',
    '/fonts/IBMPlexSans-700.woff2',
    '/assets/dashboard/egon.css',
    '/fonts/..%2f..%2f..%2fpackage.json',
    '/%2e%2e/%2e%2e/package.json',
    '/..%5c..%5cpackage.json',
    '/fonts%2fIBMPlexSans-400.woff2',
  ];
  for (const path of paths) {
    const without = await call(c.page, { path });
    assert.equal(without.status, 403, path);
    assert.match(without.body, /Open the link from your terminal/, path);
    const withCookie = await call(c.page, { path, cookie });
    assert.equal(withCookie.status, 404, path);
    assert.equal(withCookie.headers['content-type'], 'text/html; charset=utf-8');
    assert.match(withCookie.body, /<p class="hint__code">404<\/p>/, path);
    assert.match(withCookie.body, /<a class="btn btn--primary" href="\/">Back to the dashboard<\/a>/);
    assert.doesNotMatch(withCookie.body, /"name": "egon"/, `${path} reads no file`);
  }
});

/** egon's own addition after bundle.css (FR 0004): long lines wrap instead of scrolling sideways. */
const WRAP = '.context>pre,.pre{white-space:pre-wrap;overflow-wrap:anywhere}\n';

test('egon.css is the font block plus docs/design/bundle.css plus the wrap rule, within the budgets of shipping.md', () => {
  const css = readFileSync(join(ASSETS, 'egon.css'), 'utf8');
  const bundle = readFileSync(join(import.meta.dirname, '..', 'docs', 'design', 'bundle.css'), 'utf8');
  assert.ok(css.endsWith(bundle + WRAP), 'bundle.css unchanged, then exactly the wrap rule at the end');
  const block = css.slice(0, css.length - bundle.length - WRAP.length);
  // The rule wraps and matches nothing but the two selectors.
  assert.match(WRAP, /white-space:pre-wrap/);
  assert.match(WRAP, /overflow-wrap:anywhere/);
  assert.equal(WRAP.slice(0, WRAP.indexOf('{')), '.context>pre,.pre');
  assert.equal(block.split('\n').filter((l) => l !== '').length, 6);
  for (const [path, f] of Object.entries(STATIC_FILES).filter(([, f]) => f.type === 'font/woff2')) {
    assert.ok(block.includes(`url(${path.slice(1)})`), `${f.file} in the font block`);
  }
  assert.ok(Buffer.byteLength(css) < 30 * 1024, 'CSS under 30 KB');
  const fonts = Object.values(STATIC_FILES).filter((f) => f.type === 'font/woff2').reduce((sum, f) => sum + statSync(join(ASSETS, f.file)).size, 0);
  assert.ok(fonts < 200 * 1024, `fonts under 200 KB (${fonts})`);
  assert.doesNotMatch(css, /data:|@import|expression\(/);
  for (const licence of ['OFL-IBMPlexMono.txt', 'OFL-IBMPlexSans.txt', 'OFL-TiltNeon.txt']) {
    assert.match(readFileSync(join(ASSETS, 'fonts', licence), 'utf8'), /SIL OPEN FONT LICENSE Version 1\.1/);
  }
});

const EVIL = '<script>alert(1)</script>';
const EVIL_ESCAPED = '&lt;script&gt;alert(1)&lt;/script&gt;';

/** An FR on Failed in review, with a PR, a halt and a red verify on the base: the run state as files. */
function failedWorld(r: Awaited<ReturnType<typeof locateRepo>>, text = EVIL): void {
  saveProfileSnapshot(r, '0004', Buffer.from(profileText('limits:\n  fix_rounds: 3')));
  writeFrState(r, {
    ...initialFrState({ id: '0004', base: 'main', baseSha: 'a'.repeat(40), worktree: '/x', startedAt: '2026-12-01T08:00:00.000Z' }),
    title: `Title ${text}`,
    stage: 'review',
    status: 'failed',
    fixRound: 1,
    pr: { number: 7, url: 'https://github.com/o/r/pull/7' },
    failure: { at: '2026-12-01T08:30:00.000Z', message: `review failed: ${text}` },
  });
  setHalt(r, { fr: '0004', reason: `post_merge failed: ${text}`, at: '2026-12-01T08:40:00.000Z' });
  writeFileSync(join(r.stateDir, 'base-verify.json'), JSON.stringify({ base: `main${text === EVIL ? text : ''}`, sha: '0123456789abcdef', ok: false, at: '2026-12-01T08:00:00.000Z', ended: 'verify: exit 1', log: 'x' }));
}

test('every component escapes: question, context, options, answer, FR failure, halt and notices', async (t) => {
  const c = await channel(t);
  const { cookie } = await login(c.keyUrl);
  failedWorld(c.r);
  await c.local.ask({ ...QUESTION, fr: '0004', text: `Q ${EVIL}`, context: `C ${EVIL}\n"quoted" & 'single'`, options: [`O ${EVIL}`, `" onmouseover="x`] });
  const second = { ...QUESTION, id: 'e5f6a7b8', fr: '0005', askedAt: '2026-12-01T08:59:00.000Z' };
  await c.local.ask(second);
  await c.local.notify({ event: 'failed', fr: '0004', line: `L ${EVIL}`, next: `N <b>bold</b>`, link: `https://github.com/o/r/pull/7"><script>x</script>` });
  await c.local.notify({ event: 'question', fr: '0005', line: 'asked', next: '' });
  const first = (await call(c.page, { cookie })).body;
  const formKey = /name="key" value="([^"]+)"/.exec(first)?.[1] ?? '';
  const answer = `fr=0005&asked=${encodeURIComponent(second.askedAt)}&key=${formKey}&text=${encodeURIComponent(`A ${EVIL}`)}`;
  assert.equal((await call(`${c.origin}/answer`, { method: 'POST', origin: 'null', cookie, body: answer })).status, 303);

  const raw = (await call(c.page, { cookie })).body;
  assert.deepEqual(raw.match(/<script[^>]*>/g), ['<script src="/app.js" defer>'], 'the only script is app.js');
  assert.doesNotMatch(raw, /<b>|onmouseover="x/);
  // Break opportunities in long words are the only markup added to text.
  const page = raw.replaceAll('<wbr>', '');
  for (const text of [`Q ${EVIL_ESCAPED}`, `C ${EVIL_ESCAPED}\n&quot;quoted&quot; &amp; &#39;single&#39;`, `value="O ${EVIL_ESCAPED}"`, `>O ${EVIL_ESCAPED}<`, 'value="&quot; onmouseover=&quot;x"']) {
    assert.ok(page.includes(text), `question: ${text}`);
  }
  assert.ok(page.includes(`<span class="outcome__answer">A ${EVIL_ESCAPED}</span>`), 'the answer');
  assert.ok(page.includes(`review failed: ${EVIL_ESCAPED}`), 'the failure');
  assert.ok(page.includes(`<h3 class="card__title" id="fr-0004-t">Title ${EVIL_ESCAPED}</h3>`), 'the FR title on its card');
  assert.ok(page.includes(`<span class="id">FR 0004</span> Title ${EVIL_ESCAPED}</span>`), 'the FR title on its question');
  assert.ok(page.includes(`verify on <code>main${EVIL_ESCAPED}</code>`), 'the base branch');
  assert.ok(page.includes(`post_merge failed: ${EVIL_ESCAPED}`), 'the halt');
  assert.ok(page.includes(`L ${EVIL_ESCAPED}`), 'the notice line');
  assert.ok(page.includes('N &lt;b&gt;bold&lt;/b&gt;'), 'the next step of a notice');
  assert.ok(page.includes('href="https://github.com/o/r/pull/7&quot;&gt;&lt;script&gt;x&lt;/script&gt;"'), 'the link of a notice');
  assert.doesNotMatch(page, /style=|data:/);
});

test('the dashboard from the run state: header, halt banner, FR card with next step, answered question and notices', async (t) => {
  const c = await channel(t);
  const { cookie } = await login(c.keyUrl);
  failedWorld(c.r, 'details');
  await c.local.ask(QUESTION);
  await c.local.answered(QUESTION, 'telegram');
  await c.local.notify({ event: 'waiting_approval', fr: '0005', line: 'a review is requested from bmoers', next: 'approve the PR', link: 'https://github.com/o/r/pull/9' });
  const page = (await call(c.page, { cookie })).body;
  const has = (text: string) => assert.ok(page.includes(text), text);

  // Header: halted, verify red, no open question, the plain favicon.
  has('<span class="badge tone-blocked">');
  has('<use href="/icons.svg#i-halted"></use></svg>Halted</span>');
  has('verify on <code>main</code> <span class="sha">0123456</span> <span class="badge tone-failed">');
  has('<article class="card fr" id="fr-0004" aria-labelledby="fr-0004-t">');
  has('<h3 class="card__title" id="fr-0004-t">Title details</h3>');
  has('Failing</span>');
  has('<span class="counter"><span class="counter__n">0</span>open questions</span>');
  has('<link rel="icon" href="/favicon.svg" type="image/svg+xml">');
  assert.match(page, /<div class="banner tone-blocked" role="status">.*Halted since <time datetime="2026-12-01T08:40:00\.000Z">[0-9:]+<\/time><\/p><p>post_merge failed: details<\/p><p>Fix the base, then run egon resume<\/p>/);
  // No open question: the empty state is good news; the answered one below it.
  has('<div class="empty tone-complete">');
  has('<article class="card question question--closed tone-complete"');
  has('answered in telegram');
  // The FR card: stepper, fix round of the frozen profile, PR, failure with the next step, metrics.
  has('<li class="stepper__step is-done"><span class="stepper__dot"><svg class="icon" width="16" height="16" aria-hidden="true"><use href="/icons.svg#i-check"></use></svg></span>Build<span class="sr-only"> (done)</span></li>');
  has('<li class="stepper__step is-failed" aria-current="step">');
  has('<span>Fix round 1 of 3</span>');
  has('<a class="link--ext" href="https://github.com/o/r/pull/7" target="egon-github"><svg class="icon" width="16" height="16" aria-hidden="true"><use href="/icons.svg#i-pr"></use></svg>Pull request #7</a>');
  has('<div class="alert tone-failed" role="group" aria-label="Failed">');
  has('<p class="next"><span class="next__label">Next step</span><span>fix the cause, then egon resume 0004</span></p>');
  has('<div><dt>Duration</dt><dd>30 min 00 s</dd></div>'); // 08:00 to the failure at 08:30; Failed is a pause
  assert.doesNotMatch(page, /<dt>Tokens<\/dt>|<dt>Cost<\/dt>/, 'no sessions, no tokens or cost');
  // A notice: loud, with its kind, FR, next step and the PR.
  has('<li class="notice tone-waiting-approval notice--loud">');
  has('<span class="notice__kind">Needs approval</span> <span class="id">FR 0005</span> a review is requested from bmoers');
  has('Pull request #9</a>');
  // An address on GitHub in a next step is a link by a short name, never the address as text:
  // a phone does not scroll sideways, and the text stays beside its time.
  await c.local.notify({ event: 'waiting_approval', fr: '0005', line: 'x', next: MESSAGES.en.afterApproval('https://github.com/bmoers/egon-sandbox/pull/21', false) });
  const linked = (await call(c.page, { cookie })).body;
  assert.match(linked, /<a class="link--ext" href="https:\/\/github\.com\/bmoers\/egon-sandbox\/pull\/21" target="egon-github"><svg[^>]*><use href="\/icons\.svg#i-pr"><\/use><\/svg>Pull request #21<\/a>; after the approval/);
  assert.doesNotMatch(linked.replaceAll('<wbr>', ''), />[^<]*https:\/\/github\.com\/bmoers\/egon-sandbox\/pull\/21/, 'the address is nowhere shown as text');
  // The file of a started FR: named, not spelled out; an address elsewhere stays text, since it may come from a session.
  await c.local.notify({ event: 'started', fr: '0005', line: 'work begins', next: 'see https://example.test/a/very/long/path/that/goes/on', link: 'https://github.com/bmoers/egon-sandbox/blob/8f22ac9d37dce1386380b2e3ba04b1c482935d9d/docs/features/ready/0005-count-the-words.md' });
  const started = (await call(c.page, { cookie })).body;
  assert.match(started, /<a class="link--ext" href="https:\/\/github\.com\/bmoers\/egon-sandbox\/blob\/[^"]+0005-count-the-words\.md" target="egon-github"><svg[^>]*><use href="\/icons\.svg#i-external"><\/use><\/svg>FR 0005 on GitHub<\/a>/);
  assert.doesNotMatch(started, /href="https:\/\/example\.test\/a\/very/, 'an address that is not on GitHub is not made a link');
  assert.ok(started.replaceAll('<wbr>', '').includes('see https://example.test/a/very/long/path/that/goes/on'));
  // A run that waits is titled so, never "Failed".
  await c.local.notify({ event: 'waiting', line: 'verify is red on origin/main at abc1234; no FR starts, and egon runs verify again by itself', next: 'nothing to do yet', waiting: { for: 'base', base: 'main', tries: 1, then: 'again' } });
  assert.match((await call(c.page, { cookie })).body, /<li class="notice tone-blocked">\n<span class="notice__icon"><svg[^>]*><use href="\/icons\.svg#i-clock"><\/use><\/svg><\/span>\n<div class="notice__body">\n<span><span class="notice__kind">Waiting<\/span> verify is red on/);
  // Every badge has a label after its icon.
  for (const b of page.match(/<span class="badge [^"]+">.*?<\/span>/g) ?? []) assert.match(b, /<\/svg>[^<]+<\/span>$/, b);
});

test('a question past its deadline shows as expired, without a form, and does not count as open', async (t) => {
  const c = await channel(t);
  const { cookie } = await login(c.keyUrl);
  await c.local.ask({ ...QUESTION, deadline: '2026-12-01T08:00:00.000Z' });
  const page = (await call(c.page, { cookie })).body;
  assert.match(page, /<article class="card question question--closed tone-failed"/);
  assert.match(page, /Expired<\/span>/);
  assert.match(page, /<span class="next__label">Next step<\/span><span>Answer the question in the FR, then move it back to ready\/\.<\/span>/);
  assert.doesNotMatch(page, /<form/);
  assert.equal(JSON.parse((await call(`${c.origin}/count`, { cookie })).body).open, 0);
});

// macOS refuses a terminal-notifier that never asked for permission (live on 15.7, 2026-12-02):
// exit 3, and nothing shows. The core must neither pretend nor stop.
const REFUSED = 'Could not request notification permission: Notifications are not allowed for this application';

function refusingRunner() {
  return fakeRunner(async (call) => (call.command.endsWith('terminal-notifier') ? result('', 3, `${REFUSED}\n`) : result('')));
}

function stubNotifier(t: TestContext): string {
  const bin = tempDir(t);
  writeFileSync(join(bin, 'terminal-notifier'), '#!/bin/sh\n');
  chmodSync(join(bin, 'terminal-notifier'), 0o755);
  return bin;
}

test('notifications auto: a terminal-notifier macOS refuses hands over to osascript for the rest of the run', async (t) => {
  const { runner, calls } = refusingRunner();
  const c = await channel(t, { notify: 'auto', runner }, { PATH: stubNotifier(t) });
  await c.local.ask(QUESTION);
  assert.deepEqual(calls.map((x) => basename(x.command)), ['terminal-notifier', 'osascript']);
  assert.equal(c.local.notifier, `osascript (terminal-notifier failed: ${REFUSED})`);
  await c.local.ask({ ...QUESTION, id: 'b2c3d4e5' });
  assert.deepEqual(calls.map((x) => basename(x.command)), ['terminal-notifier', 'osascript', 'osascript']);
  assert.ok(!c.ctx.captured.stdout.some((line) => line.includes('notifications are failing')), 'osascript showed it');
  await c.local.notifyTest();
});

test('notifications set to terminal-notifier: a refusal is said once on the terminal, the run goes on, notifyTest throws', async (t) => {
  const { runner, calls } = refusingRunner();
  const c = await channel(t, { notify: 'terminal-notifier', runner }, { PATH: stubNotifier(t) });
  await c.local.ask(QUESTION);
  await c.local.ask({ ...QUESTION, id: 'b2c3d4e5' });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((x) => basename(x.command) === 'terminal-notifier'));
  const said = c.ctx.captured.stdout.filter((line) => line.includes('notifications are failing'));
  assert.deepEqual(said, [`notifications are failing (terminal-notifier failed: ${REFUSED}); the page and this terminal still show everything; egon notify-test shows how to fix it`]);
  await assert.rejects(c.local.notifyTest(), new RegExp(`terminal-notifier failed: ${REFUSED}`));
});

test('osascript that fails is reported too, with its exit code when it says nothing', async (t) => {
  const { runner } = fakeRunner(async () => result('', 1));
  const c = await channel(t, { notify: 'osascript', runner });
  await assert.rejects(c.local.notifyTest(), /osascript failed: exit 1/);
});

test('/count changes its state version when the run moves on, so the page reloads without a notice', async (t) => {
  const c = await channel(t);
  const { cookie } = await login(c.keyUrl);
  const version = async () => JSON.parse((await call(`${c.origin}/count`, { cookie })).body).state as string;
  const before = await version();
  const s = { ...initialFrState({ id: '0001', base: 'main', baseSha: 'abc', worktree: '/w', startedAt: '2026-12-02T09:00:00Z' }) };
  writeFrState(c.r, s);
  const building = await version();
  assert.notEqual(building, before);
  writeFrState(c.r, { ...s, stage: 'review' });
  assert.notEqual(await version(), building, 'build to review alone changes it');
  assert.equal(await version(), await version(), 'nothing changed: the same version');
});

// FR 0034 R5: a notice said again shows once.
const NEEDS = { event: 'waiting_approval', fr: '0004', next: 'approve it' } as const;

test('FR 0034 R5.1, R5.2: a state said again is one notice with the newest line; merged, Earlier holds it once', async (t) => {
  const c = await channel(t, { notify: 'off' });
  const { cookie } = await login(c.keyUrl);
  const page = async () => (await call(c.page, { cookie })).body;
  const since = c.ctx.now().toISOString();
  await c.local.notify({ ...NEEDS, line: 'the first' });
  await c.local.notify({ ...NEEDS, line: 'the second', since });
  await c.local.notify({ ...NEEDS, line: 'the third', since });
  const waiting = await page();
  assert.equal(noticesOf(waiting), 1);
  assert.ok(waiting.includes('the third') && !waiting.includes('the first') && !waiting.includes('the second'));
  assert.ok(!waiting.includes('Earlier'));
  await c.local.notify({ event: 'merged', fr: '0004', line: 'it is merged', next: '' });
  const merged = await page();
  assert.equal(noticesOf(merged), 2);
  assert.match(merged, /Earlier \(1\)/);
  assert.ok(merged.indexOf('it is merged') < merged.indexOf('Earlier (1)') && merged.indexOf('Earlier (1)') < merged.indexOf('the third'));
});

test('FR 0034 R5: repeats of this run push no other notice out of the 50', async (t) => {
  const c = await channel(t, { notify: 'off' });
  const { cookie } = await login(c.keyUrl);
  await c.local.notify({ event: 'merged', fr: '0001', line: 'the oldest', next: '' });
  const since = c.ctx.now().toISOString();
  await c.local.notify({ ...NEEDS, line: 'said' });
  for (let i = 0; i < 60; i += 1) await c.local.notify({ ...NEEDS, line: `again ${i}`, since });
  const body = (await call(c.page, { cookie })).body;
  assert.equal(noticesOf(body), 2);
  assert.ok(body.includes('the oldest') && body.includes('again 59'));
});

test('FR 0034 R5.3: an earlier run that repeated for days: its state once, and the ten other notices', async (t) => {
  const since = '2026-12-01T09:00:00.000Z';
  const later = (hours: number) => new Date(Date.parse(since) + hours * 3_600_000).toISOString();
  const c = await channelAfter(t, [
    ...Array.from({ length: 10 }, (_, i) => ev(`2026-12-01T08:0${i}:00.000Z`, 'notice:merged', { fr: `001${i}`, detail: `other ${i}` })),
    ev(since, 'notice:waiting_approval', { fr: '0004', detail: 'needs a merge' }),
    ...Array.from({ length: 60 }, (_, i) => ev(later(i + 1), 'notice:waiting_approval', { fr: '0004', detail: `needs a merge, again ${i}`, since })),
  ]);
  const page = await c.page();
  assert.equal(noticesOf(page), 11);
  assert.equal(page.match(/needs a merge/g)?.length, 1);
  assert.ok(page.includes('needs a merge, again 59'));
  for (let i = 0; i < 10; i += 1) assert.ok(page.includes(`other ${i}`));
});
