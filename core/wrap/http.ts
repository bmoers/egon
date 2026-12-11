// The only HTTP calls the core makes itself, with Node's fetch: the three calls of the GitHub
// App that need its JWT (GET /app, the installation of a repository, an installation token),
// the Bot API of Telegram (ADR-008), only on api.telegram.org, and whether a test instance
// answers (ADR-004 §2.2).
// GitHub wants the JWT as `Authorization: Bearer`; `gh api` would send `token`, and a header
// on its command line would show in `ps`. Everything else goes through gh. The JWT and the
// tokens stay in memory: never in an argument, a log or a file. The bot token is part of
// every Bot API URL, so every text that leaves `telegram` is blacked out first.
import { Failure } from '../errors.ts';

export interface HttpResponse {
  readonly status: number;
  readonly data: unknown;
}

export type Fetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; redirect?: 'manual'; signal?: AbortSignal },
) => Promise<{ status: number; text(): Promise<string> }>;

const API = 'https://api.github.com';
const TELEGRAM = 'https://api.telegram.org';

/** What looks like a bot token (`<bot id>:<secret>`), for texts that might carry one. */
const BOT_TOKEN = /\b[0-9]{5,}:[A-Za-z0-9_-]{20,}\b/g;

/** A text without the token, nor anything shaped like a bot token. */
export function redact(text: string, secret: string): string {
  const plain = secret === '' ? text : text.split(secret).join('<token>');
  return plain.replace(BOT_TOKEN, '<token>');
}

export class Http {
  readonly #fetch: Fetch;

  constructor(fetchImpl: Fetch = (url, init) => fetch(url, init)) {
    this.#fetch = fetchImpl;
  }

  /** A call to the GitHub API with a bearer credential; `path` without the host. */
  async github(method: string, path: string, bearer: string, body?: unknown): Promise<HttpResponse> {
    let response;
    try {
      response = await this.#fetch(`${API}/${path.replace(/^\//, '')}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${bearer}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'egon',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new Failure(`GitHub ${method} ${path}: ${(error as Error).message}`);
    }
    const text = await response.text();
    let data: unknown = text;
    try {
      data = text === '' ? undefined : JSON.parse(text);
    } catch {
      // Not JSON: kept as text for the message.
    }
    return { status: response.status, data };
  }

  /**
   * One call of the Telegram Bot API: POST with JSON. Answers any HTTP status; a network error
   * is a Failure. Neither carries the token: it is blacked out of every text first.
   */
  async telegram(token: string, method: string, body: unknown, timeoutMs = 30_000): Promise<HttpResponse> {
    if (!/^[A-Za-z]+$/.test(method)) throw new Failure(`telegram: not a Bot API method: ${method}`);
    let response;
    let text: string;
    try {
      response = await this.#fetch(`${TELEGRAM}/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'egon' },
        body: JSON.stringify(body ?? {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (error) {
      const cause = (error as Error & { cause?: unknown }).cause;
      const detail = [(error as Error).message, cause instanceof Error ? cause.message : cause === undefined ? '' : String(cause)].filter((s) => s !== '').join(': ');
      throw new Failure(`telegram ${method}: ${redact(detail, token)}`);
    }
    let data: unknown = redact(text, token);
    try {
      data = JSON.parse(text);
    } catch {
      // Not JSON: kept as the blacked-out text.
    }
    return { status: response.status, data };
  }

  /**
   * Whether a test instance answers (ADR-004 §2.2): the HTTP status of one GET, redirects not
   * followed, or undefined when nothing answers within the time. Only http and https; the body
   * is never read.
   */
  async probe(url: string, timeoutMs = 2_000): Promise<number | undefined> {
    if (!/^https?:\/\//.test(url)) throw new Failure(`probe: not an http or https URL: ${url}`);
    try {
      const response = await this.#fetch(url, { method: 'GET', headers: { 'User-Agent': 'egon' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      return response.status;
    } catch {
      // Refused, reset, timed out: not there yet.
      return undefined;
    }
  }
}
