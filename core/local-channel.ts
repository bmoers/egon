// The channel `local` (ADR-008 §2.2): a small page the core serves while `run` runs, on
// 127.0.0.1 only, on a free port per run, with a Host check; and notifications on this Mac.
//
// The key (Boris, 01.12.2026): a random token per run, in a URL that appears only on the
// terminal of `run` and in the one `open location` that run sends to osascript on stdin. The
// page trades it for a cookie (HttpOnly, SameSite=Strict, named after the port, because
// cookies are not kept apart by port) and leads to `/`. Every page then needs the cookie, an
// answer also the Origin check. The token is never in the run state, a log, an event, a
// notification or any process argument (`ps` shows those).
//
// The page follows the design system (docs/design): its stylesheet, fonts, icons and favicons
// lie in the plugin under assets/dashboard/ and are read once at the start, from a fixed list;
// no path from a URL ever reaches the file system. They go out without the cookie, so the hint
// page has its style too; nothing in them is secret. The markup is in dashboard.ts.
//
// Notifications: terminal-notifier when installed (its absolute path found at the start),
// else OSC 9 in a terminal that shows it (ghostty, iTerm, WezTerm), else osascript; the bell
// always. A notification holds text from the core's catalog and an FR ID, never text from a
// session; terminal-notifier opens the page without the token.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { readBaseVerify } from './base-verify.ts';
import { labelOf, type AskedQuestion, type Channel, type ChannelAnswer, type Notice, type NoticeEvent } from './channels.ts';
import type { Ctx } from './context.ts';
import { dashboardPage, foldRepeats, frFileUrl, hintPage, notFoundPage, openQuestions, type PageFr, type PageNotice, type PageQuestion, type PageSession } from './dashboard.ts';
import { Failure } from './errors.ts';
import { originRepoName } from './github/client.ts';
import { MESSAGES, type Messages } from './i18n.ts';
import type { NotifyMethod } from './local.ts';
import type { LookAgain } from './look.ts';
import type { Repo } from './repo.ts';
import { frStates } from './run.ts';
import { parseProfile } from './profile.ts';
import { readActivity, readElsewhere, readHalt, readNoticeEvents, readWatch } from './runstate.ts';
import { lastSteps, runningSession } from './session-log.ts';
import { shownRoot } from './work.ts';
import { readFrState, readProfileSnapshot, type FrState } from './state.ts';
import { run as defaultRun, type RunResult, type Runner } from './wrap/proc.ts';

/** Every answer of the page carries these (ADR-008 §2.2; Boris, 01.12.2026). */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': "default-src 'self'; form-action 'self'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * The only files the page serves without the cookie: published path, file under
 * assets/dashboard/, Content-Type (docs/design/shipping.md).
 */
export const STATIC_FILES: Readonly<Record<string, { readonly file: string; readonly type: string }>> = {
  '/egon.css': { file: 'egon.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/icons.svg': { file: 'icons.svg', type: 'image/svg+xml' },
  '/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
  '/favicon-notify.svg': { file: 'favicon-notify.svg', type: 'image/svg+xml' },
  '/favicon-32.png': { file: 'favicon-32.png', type: 'image/png' },
  '/favicon-notify-32.png': { file: 'favicon-notify-32.png', type: 'image/png' },
  '/fonts/TiltNeon-Regular.woff2': { file: 'fonts/TiltNeon-Regular.woff2', type: 'font/woff2' },
  '/fonts/IBMPlexSans-400.woff2': { file: 'fonts/IBMPlexSans-400.woff2', type: 'font/woff2' },
  '/fonts/IBMPlexSans-500.woff2': { file: 'fonts/IBMPlexSans-500.woff2', type: 'font/woff2' },
  '/fonts/IBMPlexSans-600.woff2': { file: 'fonts/IBMPlexSans-600.woff2', type: 'font/woff2' },
  '/fonts/IBMPlexMono-400.woff2': { file: 'fonts/IBMPlexMono-400.woff2', type: 'font/woff2' },
  '/fonts/IBMPlexMono-500.woff2': { file: 'fonts/IBMPlexMono-500.woff2', type: 'font/woff2' },
};

interface StaticFile {
  readonly type: string;
  readonly body: Buffer;
}

/** Reads the fixed list once; a missing file stops the start, not the first request. */
function loadStatic(dir: string): { files: Map<string, StaticFile>; mark: string } {
  const read = (file: string): Buffer => {
    try {
      return readFileSync(join(dir, file));
    } catch (error) {
      throw new Failure(`the local page cannot read ${join(dir, file)}: ${(error as Error).message}`);
    }
  };
  const files = new Map<string, StaticFile>(Object.entries(STATIC_FILES).map(([path, f]) => [path, { type: f.type, body: read(f.file) }]));
  return { files, mark: read('mark.svg').toString('utf8').trim() };
}

/** Terminals that show OSC 9 as a notification. */
const OSC9_TERMINALS = ['ghostty', 'iTerm.app', 'WezTerm'];
const MAX_BODY = 16 * 1024;
const MAX_ANSWER = 4000;
/** The cookie outlives a restart of the browser; it is good only against this run's secret. */
const COOKIE_SECONDS = 7 * 24 * 3600;




/** Finds an executable on PATH and returns its absolute path. */
export function findOnPath(name: string, path: string): string | undefined {
  for (const dir of path.split(':')) {
    if (dir === '') continue;
    const candidate = join(dir, name);
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch {
      // An unreadable PATH entry is no candidate.
    }
  }
  return undefined;
}

export interface Notifier {
  /** For doctor and notify-test: which way, and where. */
  readonly description: string;
  send(text: string): Promise<void>;
}

/** Registers an app with LaunchServices; macOS asks for a permission only for an app it knows. */
export const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

/** A notifier that ended badly, with the first line it said; undefined when it worked. */
function notifyFailure(name: string, r: RunResult): Failure | undefined {
  if (r.code === 0 && !r.timedOut) return undefined;
  const said = (r.stderr.trim() || r.stdout.trim()).split('\n')[0];
  return new Failure(`${name} failed: ${r.timedOut ? 'timed out' : said || `exit ${r.code}`}`);
}

/**
 * The way notifications go, chosen once at the start (auto: terminal-notifier, OSC 9, osascript).
 * send() throws when the notifier fails. With auto, a failing terminal-notifier hands over to
 * osascript for the rest of the run: macOS may refuse an ad hoc signed terminal-notifier
 * ("Notifications are not allowed for this application", live on macOS 15.7, 2026-12-02).
 */
export function resolveNotifier(
  ctx: Ctx,
  method: NotifyMethod,
  page: { readonly group: string; readonly url: () => string },
  runner: Runner = defaultRun,
): Notifier {
  const env = ctx.config.env;
  const osascript = async (text: string): Promise<void> => {
    const r = await runner('osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', 'egon', text], { timeoutMs: 10_000 });
    const failure = notifyFailure('osascript', r);
    if (failure) throw failure;
  };
  const tn = method === 'auto' || method === 'terminal-notifier' ? findOnPath('terminal-notifier', env['PATH'] ?? '') : undefined;
  const chosen: NotifyMethod =
    method !== 'auto' ? method : tn ? 'terminal-notifier' : OSC9_TERMINALS.includes(env['TERM_PROGRAM'] ?? '') ? 'terminal' : 'osascript';
  if (chosen === 'terminal-notifier') {
    if (!tn) return { description: 'terminal-notifier: not installed, so no notifications', send: async () => undefined };
    const direct: Notifier = {
      description: `terminal-notifier (${tn})`,
      send: async (text) => {
        // Fixed arguments, no shell; the page without the token.
        const r = await runner(tn, ['-title', 'egon', '-message', text, '-group', page.group, '-open', page.url()], { timeoutMs: 10_000 });
        const failure = notifyFailure('terminal-notifier', r);
        if (failure) throw failure;
      },
    };
    if (method !== 'auto') return direct;
    let fallback: string | undefined;
    return {
      get description() {
        return fallback === undefined ? direct.description : `osascript (${fallback})`;
      },
      send: async (text) => {
        if (fallback === undefined) {
          try {
            await direct.send(text);
            return;
          } catch (error) {
            fallback = (error as Error).message;
          }
        }
        await osascript(text);
      },
    };
  }
  if (chosen === 'terminal') {
    return { description: `OSC 9 (${env['TERM_PROGRAM'] ?? 'terminal'})`, send: async (text) => ctx.out.raw(`\u001b]9;${text.replace(/[\u0000-\u001f\u007f]/g, ' ')}\u0007`) };
  }
  if (chosen === 'osascript') return { description: 'osascript', send: osascript };
  return { description: 'off', send: async () => undefined };
}

interface Open {
  readonly question: AskedQuestion;
  answer?: ChannelAnswer;
  /** The channel that took the answer, when it was not this page. */
  closed?: string;
}

/** Notices on the page, this run's and earlier ones, newest first. */
const MAX_NOTICES = 50;

export interface LocalChannelOptions {
  readonly port?: number;
  readonly notify?: NotifyMethod;
  /** The page and the lines on the terminal: English when run starts it (ADR-008, FR 0005). */
  readonly m?: Messages;
  /** Desktop notifications, which reach the person away from the terminal: their language. */
  readonly notifyM?: Messages;
  /** Only while the run watches: "Look again now" ends its pause (FR 0007). */
  readonly look?: LookAgain;
  /** For notifications and `open location`; tests replace it. */
  readonly runner?: Runner;
}

export class LocalChannel implements Channel {
  readonly name = 'local';
  readonly #ctx: Ctx;
  readonly #repo: Repo;
  readonly #options: LocalChannelOptions;
  readonly #m: Messages;
  readonly #notifyM: Messages;
  readonly #runner: Runner;
  readonly #token = randomBytes(24).toString('base64url');
  readonly #secret = randomBytes(32).toString('base64url');
  /**
   * In every form, checked on every answer. The cookie alone is no guard: SameSite treats all
   * ports of 127.0.0.1 as one site, so another local page could post with it and Origin null.
   * Only who can read the page (cookie and same origin) knows this value.
   */
  readonly #formKey = randomBytes(24).toString('base64url');
  readonly #open = new Map<string, Open>();
  #notices: PageNotice[] = [];
  /** The notices of earlier runs, newest first, read once at the start (FR 0003). */
  #earlier: PageNotice[] = [];
  /** Notices received in this run; the script reloads when it changes. */
  #events = 0;
  #server: Server | undefined;
  #port = 0;
  #notifier: Notifier | undefined;
  #notifyFailedSaid = false;
  #static = new Map<string, StaticFile>();
  #mark = '';
  #repoName = '';
  #repoUrl: string | undefined;
  #version = '?';
  #startedAt = '';

  constructor(ctx: Ctx, repo: Repo, options: LocalChannelOptions = {}) {
    this.#ctx = ctx;
    this.#repo = repo;
    this.#options = options;
    this.#m = options.m ?? MESSAGES.en;
    this.#notifyM = options.notifyM ?? this.#m;
    this.#runner = options.runner ?? defaultRun;
  }

  /** Starts the page; returns the URL with the token, for the terminal only. */
  async start(): Promise<string> {
    const loaded = loadStatic(join(this.#ctx.config.pluginRoot, 'assets', 'dashboard'));
    this.#static = loaded.files;
    this.#mark = loaded.mark;
    this.#startedAt = this.#ctx.now().toISOString();
    // Why the last run ended, after a restart: its notices from events.jsonl. They are no new
    // events of this run, so the page's script does not reload for them.
    // Repeats are folded before the page's 50 are counted, so they push no other notice out.
    const recorded = readNoticeEvents(this.#repo, Number.POSITIVE_INFINITY)
      .reverse()
      .map((entry): PageNotice => ({
        at: entry.at,
        notice: {
          event: entry.event.slice('notice:'.length) as NoticeEvent,
          ...(entry.fr ? { fr: entry.fr } : {}),
          line: entry.detail ?? '',
          next: entry.next ?? '',
          ...(entry.link ? { link: entry.link } : {}),
          ...(entry.since ? { since: entry.since } : {}),
          ...(entry.needs ? { needs: entry.needs } : {}),
        },
      }));
    this.#earlier = foldRepeats(recorded).slice(0, MAX_NOTICES);
    try {
      this.#version = (JSON.parse(readFileSync(join(this.#ctx.config.pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')) as { version?: string }).version ?? '?';
    } catch {
      // Only the footer shows it.
    }
    try {
      const name = await originRepoName(this.#ctx, this.#repo);
      this.#repoName = `${name.owner}/${name.name}`;
      this.#repoUrl = `https://github.com/${name.owner}/${name.name}`;
    } catch {
      // No origin on GitHub: the name of the checkout, and no links to commits.
      this.#repoName = basename(this.#repo.main);
    }
    const server = createServer((req, res) => {
      this.#handle(req, res).catch(() => this.#send(res, 500, 'text/plain; charset=utf-8', 'error'));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#options.port ?? 0, '127.0.0.1', () => resolve());
    });
    this.#server = server;
    this.#port = (server.address() as AddressInfo).port;
    const group = `egon-${basename(this.#repo.main).replace(/[^A-Za-z0-9._-]/g, '-')}`;
    this.#notifier = resolveNotifier(this.#ctx, this.#options.notify ?? 'auto', { group, url: () => this.pageUrl() }, this.#runner);
    return this.keyUrl();
  }

  /** The page without the key: what a notification may open. */
  pageUrl(): string {
    return `http://127.0.0.1:${this.#port}/`;
  }

  /** The URL that trades the token for the cookie; only for the terminal and `open location`. */
  keyUrl(): string {
    return `http://127.0.0.1:${this.#port}/t/${this.#token}`;
  }

  get notifier(): string {
    return this.#notifier?.description ?? 'not started';
  }

  /** Opens the page in the browser; the URL goes to osascript on stdin, never as an argument. */
  async openPage(): Promise<void> {
    await this.#runner('osascript', ['-'], { input: `open location "${this.keyUrl()}"\n`, timeoutMs: 10_000 });
  }

  async close(): Promise<void> {
    const server = this.#server;
    if (!server) return;
    this.#server = undefined;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async notify(notice: Notice): Promise<void> {
    this.#events += 1;
    this.#notices = foldRepeats([{ notice, at: this.#ctx.now().toISOString() }, ...this.#notices]).slice(0, MAX_NOTICES);
    if (notice.event === 'started' && notice.fr) {
      await this.#signal(this.#notifyM.startedEvent(notice.fr, notice.title ?? ''));
    } else if (['stopped', 'failed', 'waiting', 'halted', 'waiting_approval', 'merged'].includes(notice.event)) {
      await this.#signal(this.#notifyM.event(labelOf(notice.event, notice.needs), notice.fr));
    }
  }

  async ask(q: AskedQuestion): Promise<void> {
    this.#open.set(key(q), { question: q });
    // Again on the terminal, with the key: the tab of the start may be gone.
    this.#ctx.out.print(`${this.#m.localPage}: ${this.keyUrl()}`);
    await this.#signal(this.#notifyM.questionOpen(q.fr));
  }

  async poll(q: AskedQuestion): Promise<ChannelAnswer | undefined> {
    // A new run asks no more (sentAt), but the page must still show the question.
    if (!this.#open.has(key(q))) this.#open.set(key(q), { question: q });
    return this.#open.get(key(q))?.answer;
  }

  async answered(q: AskedQuestion, by: string): Promise<void> {
    const open = this.#open.get(key(q));
    if (open) open.closed = by;
  }

  /** The bell, then the notifier; a failure goes to the caller, which reports it (notify-test). */
  async notifyTest(): Promise<void> {
    this.#ctx.out.raw('\u0007');
    await this.#notifier?.send(this.#notifyM.testNotification);
  }

  /**
   * Text for a person, from the catalog, an FR ID and, for a start, the FR's title (one line, no
   * control characters): the bell always, then the notifier. Never text from a session.
   */
  async #signal(text: string): Promise<void> {
    this.#ctx.out.raw('\u0007');
    try {
      await this.#notifier?.send(text);
    } catch (error) {
      // A notification that does not show is no reason to stop; page and terminal have it.
      // Said once, so a person knows to look at the page.
      if (!this.#notifyFailedSaid) this.#ctx.out.print(this.#m.notifyFailed((error as Error).message));
      this.#notifyFailedSaid = true;
    }
  }

  get #cookieName(): string {
    return `egon_${this.#port}`;
  }

  #hasCookie(req: IncomingMessage): boolean {
    const cookies = (req.headers.cookie ?? '').split(';').map((c) => c.trim());
    return cookies.includes(`${this.#cookieName}=${this.#secret}`);
  }

  #send(res: ServerResponse, status: number, type: string, body: string | Buffer, extra: Record<string, string> = {}): void {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, ...extra });
    res.end(body);
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host ?? '';
    if (host !== `127.0.0.1:${this.#port}` && host !== `localhost:${this.#port}`) {
      return this.#send(res, 421, 'text/plain; charset=utf-8', 'wrong host');
    }
    const path = new URL(req.url ?? '/', `http://${host}`).pathname;

    // Public, from the fixed list only: style, fonts, icons and code, nothing of the run.
    const file = req.method === 'GET' ? this.#static.get(path) : undefined;
    if (file) return this.#send(res, 200, file.type, file.body);

    // The key: trade the token for the cookie, then to the page without it.
    if (req.method === 'GET' && path.startsWith('/t/')) {
      if (path !== `/t/${this.#token}`) return this.#send(res, 403, 'text/html; charset=utf-8', hintPage(this.#m, this.#host, this.#mark));
      return this.#send(res, 303, 'text/plain; charset=utf-8', '', {
        'Set-Cookie': `${this.#cookieName}=${this.#secret}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${COOKIE_SECONDS}`,
        Location: '/',
      });
    }

    if (!this.#hasCookie(req)) return this.#send(res, 403, 'text/html; charset=utf-8', hintPage(this.#m, this.#host, this.#mark));

    if (req.method === 'GET' && path === '/') return this.#send(res, 200, 'text/html; charset=utf-8', this.#page());
    if (req.method === 'GET' && path === '/count') {
      const open = this.#openQuestions().length;
      return this.#send(res, 200, 'application/json', JSON.stringify({ open, title: this.#m.page.title(open, this.#repoName), events: this.#events, state: this.#stateVersion() }));
    }
    if (req.method === 'POST' && path === '/look') {
      const form = await this.#form(req, res);
      if (!form) return;
      // It ends the pause only; approving and merging stay on GitHub (ADR-008).
      if (!this.#options.look) return this.#send(res, 409, 'text/plain; charset=utf-8', 'the run is not watching');
      this.#options.look.request(this.#ctx.now().getTime());
      return this.#send(res, 303, 'text/plain; charset=utf-8', '', { Location: '/' });
    }
    if (req.method === 'POST' && path === '/answer') {
      const form = await this.#form(req, res);
      if (!form) return;
      const open = this.#open.get(`${form.get('fr') ?? ''}@${form.get('asked') ?? ''}`);
      const text = (form.get('text') ?? '').trim() || (form.get('option') ?? '').trim();
      if (!open || open.answer || open.closed) return this.#send(res, 409, 'text/plain; charset=utf-8', 'this question is not open');
      if (text === '' || text.length > MAX_ANSWER) return this.#send(res, 400, 'text/plain; charset=utf-8', `an answer must have 1 to ${MAX_ANSWER} characters`);
      open.answer = { text, sender: this.#ctx.config.env['USER'] ?? 'local', at: this.#ctx.now().toISOString() };
      return this.#send(res, 303, 'text/plain; charset=utf-8', '', { Location: '/' });
    }
    return this.#send(res, 404, 'text/html; charset=utf-8', notFoundPage(this.#m, this.#mark));
  }

  /**
   * The guards of every form: the page's own origin and the form key (the cookie is checked
   * before any route). Under `Referrer-Policy: no-referrer` a browser sends `Origin: null` with a
   * form, so null and the page's own origin count; any other origin, or none, does not. Sends
   * the refusal itself and returns undefined.
   */
  async #form(req: IncomingMessage, res: ServerResponse): Promise<URLSearchParams | undefined> {
    const origin = req.headers.origin;
    if (origin !== 'null' && origin !== `http://127.0.0.1:${this.#port}` && origin !== `http://localhost:${this.#port}`) {
      this.#send(res, 403, 'text/plain; charset=utf-8', 'wrong origin');
      return undefined;
    }
    const body = await readBody(req);
    if (body === undefined) {
      this.#send(res, 413, 'text/plain; charset=utf-8', 'too large');
      return undefined;
    }
    const form = new URLSearchParams(body);
    if (!sameText(form.get('key') ?? '', this.#formKey)) {
      this.#send(res, 403, 'text/plain; charset=utf-8', 'wrong form key');
      return undefined;
    }
    return form;
  }

  get #host(): string {
    return `127.0.0.1:${this.#port}`;
  }

  #questions(): PageQuestion[] {
    return [...this.#open.values()].map((o) => {
      const state = this.#state(o.question.fr);
      const frUrl = state ? frFileUrl(this.#repoUrl, state) : undefined;
      return {
        question: o.question,
        ...(state?.title ? { title: state.title } : {}),
        ...(frUrl ? { frUrl } : {}),
        ...(o.answer ? { answer: o.answer } : {}),
        ...(o.closed ? { answeredIn: o.closed } : {}),
      };
    });
  }

  /** The run state of an FR; none when it cannot be read (an older or a broken one). */
  #state(id: string): FrState | undefined {
    try {
      return readFrState(this.#repo, id);
    } catch {
      return undefined;
    }
  }

  /**
   * Changes whenever something the page shows changes: stage, status, fix round, sessions and
   * their last action, the halt, the watch, the run's activity, verify on the base. app.js reloads on a change, so a
   * move from build to review shows without a notice (live, 2026-12-02: the page stood still).
   */
  #stateVersion(): string {
    const frs = frStates(this.#repo).map((s) => {
      const running = runningSession(s);
      return [s.id, s.stage, s.status, s.fixRound, s.sessions.length, s.pr?.number, running?.id, running?.log ? this.#steps(s.id, running.log).join('\n') : undefined];
    });
    const base = readBaseVerify(this.#repo);
    const text = JSON.stringify([frs, readHalt(this.#repo)?.at, readWatch(this.#repo)?.next, readActivity(this.#repo), base?.sha, base?.ok, readElsewhere(this.#repo)?.frs]);
    return createHash('sha256').update(text).digest('hex').slice(0, 16);
  }

  /** The last steps of an FR's session, its paths from the clone it works in. */
  #steps(id: string, log: string): string[] {
    return lastSteps(log, { root: shownRoot(this.#ctx, this.#repo, id) });
  }

  /** The running session of an FR for its card: model and effort from the frozen profile. */
  #session(state: FrState): PageSession | undefined {
    const running = runningSession(state);
    if (!running) return undefined;
    let model: string | undefined;
    let effort: string | undefined;
    try {
      const bytes = readProfileSnapshot(this.#repo, state.id);
      if (bytes) {
        const sessions = parseProfile(bytes.toString('utf8')).sessions;
        const kind = running.kind === 'pick' ? 'pick' : running.kind;
        model = running.loaded?.model ?? sessions[kind].model;
        effort = sessions[kind].effort;
      }
    } catch {
      // Without the frozen profile the card shows the session without model and effort.
    }
    const steps = running.log ? this.#steps(state.id, running.log) : [];
    return { kind: running.kind, startedAt: running.startedAt, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(steps.length > 0 ? { steps } : {}) };
  }

  /** Open: not answered, and the deadline not passed (then the core stops the FR). */
  #openQuestions(): PageQuestion[] {
    return openQuestions(this.#questions(), this.#ctx.now());
  }

  #page(): string {
    const frs: PageFr[] = frStates(this.#repo)
      .filter((s) => s.status !== 'complete')
      .map((state) => {
        const fixRounds = this.#fixRounds(state.id);
        const frUrl = frFileUrl(this.#repoUrl, state);
        const session = this.#session(state);
        return { state, ...(fixRounds === undefined ? {} : { fixRounds }), ...(frUrl ? { frUrl } : {}), ...(session ? { session } : {}) };
      });
    const halt = readHalt(this.#repo);
    // Only while this run holds the lock; the page lives no longer anyway.
    const watch = readWatch(this.#repo);
    const activity = readActivity(this.#repo);
    const base = readBaseVerify(this.#repo);
    const elsewhere = readElsewhere(this.#repo);
    return dashboardPage(
      {
        repo: this.#repoName,
        ...(this.#repoUrl ? { repoUrl: this.#repoUrl } : {}),
        ...(halt ? { halt } : {}),
        ...(watch ? { watch } : {}),
        ...(activity ? { activity } : {}),
        ...(base ? { base } : {}),
        questions: this.#questions(),
        frs,
        ...(elsewhere ? { elsewhere } : {}),
        notices: [...this.#notices, ...this.#earlier].slice(0, MAX_NOTICES),
        formKey: this.#formKey,
        look: this.#options.look !== undefined,
        version: this.#version,
        host: this.#host,
        startedAt: this.#startedAt,
        now: this.#ctx.now(),
        mark: this.#mark,
      },
      this.#m,
    );
  }

  /** limits.fix_rounds of the profile the FR started with; none when it cannot be read. */
  #fixRounds(id: string): number | undefined {
    try {
      const bytes = readProfileSnapshot(this.#repo, id);
      return bytes ? parseProfile(bytes.toString('utf8')).limits.fixRounds : undefined;
    } catch {
      return undefined;
    }
  }
}

/** Compares in constant time. */
function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function key(q: Pick<AskedQuestion, 'fr' | 'askedAt'>): string {
  return `${q.fr}@${q.askedAt}`;
}

async function readBody(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}
