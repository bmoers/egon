// The tools of an autonomous Mac (ADR-010 §2.10): where the nightly job of templates/egon-tools.mjs
// lies and reports, what its report says, what of it is news for the person, and what the run
// has told already. The report is data written by Homebrew's owner: read strictly, and only
// tool names and versions of it ever leave the machine (ADR-008). Beside the reports lies what
// each project's run says to the job: that it is busy with an FR.
import { closeSync, constants, ftruncateSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { hostProject } from './agent.ts';
import type { Messages } from './i18n.ts';
import { operationOf } from './local.ts';
import type { Repo } from './repo.ts';
import { stateDirOf, stateModes, writeAtomic } from './state.ts';

/** The label of the job, one per Mac. */
export const TOOLS_LABEL = 'works.egon.tools';
/** When it runs, local time. */
export const TOOLS_AT = { hour: 3, minute: 30 } as const;
/** How long a failed check of a new claude or git stands before the run tries it again (§2.10). */
export const CHECK_RETRY_MS = 30 * 60 * 1000;

export const TOOL_NAMES = ['claude', 'git', 'node', 'bun'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];
/** Tools a report of the job before egon-tools 2 does not carry: absent is no version (FR 0022). */
const LATER_TOOLS: readonly ToolName[] = ['bun'];
/** The tools whose new major waits for a person (§2.10): node, and bun (FR 0022). */
export const MAJOR_TOOLS = ['node', 'bun'] as const;
export type MajorTool = (typeof MAJOR_TOOLS)[number];
/** A new major, which waits for a person. */
export interface ToolMajor {
  readonly version: string;
  readonly running: string;
}

export interface ToolsLayout {
  /** `/var/egon/_tools`: root's; the `_` keeps it apart from the projects. */
  readonly dir: string;
  /** The job's script, root's. */
  readonly script: string;
  /** Where the job writes, Homebrew's owner's. */
  readonly state: string;
  readonly status: string;
  readonly log: string;
  /** Where each project's run says that it is busy: root's, with one file per project in it. */
  readonly busy: string;
}

export function toolsLayout(hostRoot: string): ToolsLayout {
  const dir = join(hostRoot, '_tools');
  const state = join(dir, 'state');
  return { dir, script: join(dir, 'egon-tools.mjs'), state, status: join(state, 'status.json'), log: join(state, 'update.log'), busy: join(dir, 'busy') };
}

/** The file of a project's claim, its core user's: `/var/egon/_tools/busy/<project>` (§2.10). */
export function busyFile(hostRoot: string, project: string): string {
  return join(toolsLayout(hostRoot).busy, project);
}

/**
 * What the run of an autonomous project says while it is busy with an FR (ADR-010 §2.10): one JSON
 * object, its process ID as `pid` and when it was set as `since`; an empty file is no claim. The
 * process ID lets a reader that is another user tell a live claim from one a killed run left.
 */
export interface BusyClaim {
  readonly set: (now: Date) => void;
  readonly clear: () => void;
  /** Clears it only where it is this process's: on a signal, which may reach a run without the lock. */
  readonly clearOwn: () => void;
}

/** The claim of this repository's run; undefined for an attended one, which claims nothing. */
export function busyClaim(repo: Pick<Repo, 'main'>, hostRoot: string): BusyClaim | undefined {
  const project = operationOf(repo) === 'autonomous' ? hostProject(repo.main, hostRoot) : undefined;
  if (project === undefined) return undefined;
  const path = busyFile(hostRoot, project);
  const own = (): boolean => {
    try {
      return (JSON.parse(readFileSync(path, 'utf8')) as { pid?: unknown } | null)?.pid === process.pid;
    } catch {
      return false;
    }
  };
  return {
    set: (now) => writeInPlace(path, `${JSON.stringify({ pid: process.pid, since: now.toISOString() })}\n`),
    clear: () => writeInPlace(path, ''),
    clearOwn: () => {
      if (own()) writeInPlace(path, '');
    },
  };
}

/**
 * Writes the file as it lies there: the folder is root's, so the run can neither make nor rename a
 * file in it. The text goes over the old one before the rest is cut off, so a claim set again is
 * never empty in between. A Mac whose install made no file yet, or a file that cannot be written,
 * is no reason for the run to stop: it then claims nothing.
 */
function writeInPlace(path: string, text: string): void {
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_NOFOLLOW);
    try {
      const bytes = Buffer.from(text);
      if (bytes.length > 0) writeSync(fd, bytes, 0, bytes.length, 0);
      ftruncateSync(fd, bytes.length);
    } finally {
      closeSync(fd);
    }
  } catch {
    // As above: nothing depends on the claim for the run itself.
  }
}

export type ToolsStep = 'update' | 'outdated' | 'upgrade';

export interface ToolsStatus {
  readonly at: string;
  /** Homebrew's owner, as whom the job ran: the person takes a new major as that user. */
  readonly owner: string;
  readonly tools: Readonly<Record<ToolName, { readonly before: string | null; readonly after: string | null }>>;
  readonly failed: readonly { readonly tool: ToolName | 'brew'; readonly step: ToolsStep }[];
  /** Pinned by a person with brew pin: left as it is. */
  readonly held: readonly ToolName[];
  /** A new major of node or bun, which waits for a person. */
  readonly major: Partial<Readonly<Record<MajorTool, ToolMajor>>>;
  /** The night upgraded nothing: these projects were busy at the job's last look (FR 0048). */
  readonly waited?: { readonly minutes: number; readonly projects: readonly string[]; readonly tools: readonly ToolName[] };
}

/** A night that upgraded nothing, in this project's terms: it names no other project. */
export interface WaitedNews {
  /** What the night left as it was. */
  readonly tools: readonly ToolName[];
  readonly minutes: number;
  /** Whether this project was among the busy ones, and how many others were. */
  readonly own: boolean;
  readonly others: number;
}

/** What the run tells its person of the tools (a Notice's `tools`). */
export interface ToolsNews {
  readonly updated: readonly { readonly tool: ToolName; readonly from: string; readonly to: string }[];
  readonly failed: ToolsStatus['failed'];
  /** New majors not told yet. */
  readonly majors?: readonly ({ readonly tool: MajorTool } & ToolMajor)[];
  /** The night upgraded nothing because a project stayed busy. */
  readonly waited?: WaitedNews;
  /** A new claude, or with `tool` a new git, that failed egon's check. */
  readonly check?: { readonly version: string; readonly tool?: 'git' };
  /** This Mac is set up below the level this egon needs (§2.11). */
  readonly host?: HostBehind;
  /** egon's Docker VM after its night (§2.12): the steps that failed for this project, the share of its disk free when low. */
  readonly vm?: { readonly failed: readonly string[]; readonly freePercent?: number };
}

/** A Mac set up by `egon host install` below the level the release running needs (§2.11). */
export interface HostBehind {
  readonly level: number;
  readonly need: number;
}

const VERSION = /^[0-9]{1,5}(\.[0-9]{1,6}){0,3}(_[0-9]{1,4})?$/;
const OWNER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
/** A project's name as `egon host install` gives it (ADR-010 §2.1). */
const PROJECT = /^[a-z0-9][a-z0-9-]{0,19}$/;
const STEPS: readonly string[] = ['update', 'outdated', 'upgrade'];

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const version = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v);

/** A list with something in it, nothing twice, and every entry a text that passes. */
const listOf = (v: unknown, passes: (text: string) => boolean): v is string[] =>
  Array.isArray(v) && v.length > 0 && new Set(v).size === v.length && v.every((e) => typeof e === 'string' && passes(e));

/** A report egon knows, every field checked; anything else is no report. */
export function parseToolsStatus(raw: unknown): ToolsStatus | undefined {
  if (!record(raw) || raw['format'] !== 1) return undefined;
  const at = raw['at'];
  const owner = raw['owner'];
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at)) || typeof owner !== 'string' || !OWNER.test(owner)) return undefined;
  const tools = raw['tools'];
  if (!record(tools)) return undefined;
  const parsed: Partial<Record<ToolName, { before: string | null; after: string | null }>> = {};
  for (const name of TOOL_NAMES) {
    const t = tools[name];
    if (t === undefined && LATER_TOOLS.includes(name)) {
      parsed[name] = { before: null, after: null };
      continue;
    }
    if (!record(t)) return undefined;
    const pair = [t['before'], t['after']];
    if (!pair.every((v) => v === null || version(v))) return undefined;
    parsed[name] = { before: (t['before'] as string | null) ?? null, after: (t['after'] as string | null) ?? null };
  }
  const major = raw['major'];
  const names: readonly string[] = TOOL_NAMES;
  const isFailure = (f: unknown) => record(f) && (f['tool'] === 'brew' || names.includes(String(f['tool']))) && STEPS.includes(String(f['step']));
  // `later` holds the failures and holds of tools a reader before egon-tools 2 does not know, so
  // that it still reads the rest (FR 0022). A tool this reader does not know there is skipped.
  const later = raw['later'] ?? { failed: [], held: [] };
  if (!record(later) || !Array.isArray(later['failed']) || !Array.isArray(later['held'])) return undefined;
  const laterFailed = later['failed'].filter((f) => !record(f) || names.includes(String(f['tool'])));
  const laterHeld = later['held'].filter((h) => names.includes(String(h)));
  const failed = Array.isArray(raw['failed']) ? [...raw['failed'], ...laterFailed] : undefined;
  const held = Array.isArray(raw['held']) ? [...raw['held'], ...laterHeld] : undefined;
  if (!failed || !held || !record(major)) return undefined;
  if (!failed.every(isFailure)) return undefined;
  if (!held.every((h) => names.includes(String(h)))) return undefined;
  const majors: Partial<Record<MajorTool, ToolMajor>> = {};
  for (const tool of MAJOR_TOOLS) {
    const m = major[tool];
    if (m === undefined) continue;
    if (!(record(m) && version(m['version']) && version(m['running']))) return undefined;
    majors[tool] = { version: m['version'] as string, running: m['running'] as string };
  }
  const waited = raw['waited'];
  if (waited !== undefined) {
    if (!record(waited) || !Number.isSafeInteger(waited['minutes']) || (waited['minutes'] as number) < 0) return undefined;
    if (!listOf(waited['projects'], (p) => PROJECT.test(p)) || !listOf(waited['tools'], (t) => names.includes(t))) return undefined;
  }
  return {
    at,
    owner,
    tools: parsed as ToolsStatus['tools'],
    failed: failed.map((f) => ({ tool: f['tool'], step: f['step'] }) as ToolsStatus['failed'][number]),
    held: held as ToolName[],
    major: majors,
    ...(waited === undefined ? {} : { waited: { minutes: waited['minutes'], projects: waited['projects'], tools: waited['tools'] } as NonNullable<ToolsStatus['waited']> }),
  };
}

/** The job's last report; undefined when there is none or none egon knows. */
export function readToolsStatus(path: string): ToolsStatus | undefined {
  try {
    return parseToolsStatus(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return undefined;
  }
}

/** What the run has told of the tools, in its run state. */
export interface ToolsSeen {
  /** The report last told: its `at`. */
  readonly report?: string;
  /** The major of node last told, as runs before FR 0022 wrote it; `majors` since. */
  readonly major?: string;
  /** The new majors last told, by tool. */
  readonly majors?: Partial<Readonly<Record<MajorTool, string>>>;
  /** The last check of a new claude. */
  readonly claude?: { readonly version: string; readonly ok: boolean; readonly at: string; readonly line: string };
  /**
   * The check of a new git (FR 0045): the last version that passed, the last check that failed
   * since, and the versions said to have failed since.
   */
  readonly git?: {
    readonly passed?: string;
    readonly failed?: { readonly version: string; readonly at: string; readonly line: string };
    readonly told?: readonly string[];
  };
  /** The node the run last ended for, so that it never ends for the same one twice. */
  readonly restartFor?: string;
  /** The level the run last told this Mac to be behind, as `1<2`. */
  readonly host?: string;
  /** The night of egon's Docker VM last told: its `at`. */
  readonly vm?: string;
}

const seenPath = (repo: Repo) => join(repo.stateDir, 'tools.json');

export function readToolsSeen(repo: Repo): ToolsSeen {
  try {
    const raw: unknown = JSON.parse(readFileSync(seenPath(repo), 'utf8'));
    return record(raw) ? (raw as ToolsSeen) : {};
  } catch {
    // Nothing told yet, or unreadable: telling once more is better than never.
    return {};
  }
}

export function writeToolsSeen(repo: Repo, seen: ToolsSeen): void {
  stateDirOf(repo, repo.stateDir);
  writeAtomic(seenPath(repo), `${JSON.stringify(seen, null, 2)}\n`, stateModes(repo).file);
}

/** What a report has that the run of this project has not told: undefined when nothing. */
export function toolsNews(status: ToolsStatus, seen: ToolsSeen, project?: string): ToolsNews | undefined {
  if (seen.report === status.at) return undefined;
  const updated = TOOL_NAMES.flatMap((tool) => {
    const { before, after } = status.tools[tool];
    return before !== null && after !== null && before !== after ? [{ tool, from: before, to: after }] : [];
  });
  const majors = MAJOR_TOOLS.flatMap((tool) => {
    const m = status.major[tool];
    const told = seen.majors?.[tool] ?? (tool === 'node' ? seen.major : undefined);
    return m && m.version !== told ? [{ tool, ...m }] : [];
  });
  const others = status.waited?.projects.filter((p) => p !== project).length ?? 0;
  const waited = status.waited && { tools: status.waited.tools, minutes: status.waited.minutes, own: others < status.waited.projects.length, others };
  if (updated.length === 0 && status.failed.length === 0 && majors.length === 0 && !waited) return undefined;
  return { updated, failed: status.failed, ...(majors.length > 0 ? { majors } : {}), ...(waited ? { waited } : {}) };
}

/**
 * The majors told after a report, by tool: those told before (`major` is node's, as runs before
 * FR 0022 recorded it) and the report's own. A night that names none (a failed brew update)
 * forgets none (code review of FR 0022).
 */
export function toldMajors(seen: ToolsSeen, status?: ToolsStatus): Partial<Record<MajorTool, string>> {
  const named = status ? Object.fromEntries(MAJOR_TOOLS.flatMap((tool) => (status.major[tool] ? [[tool, status.major[tool].version]] : []))) : {};
  return { ...(seen.major ? { node: seen.major } : {}), ...seen.majors, ...named };
}

/** `claude 2.1.332 → 2.1.339, git 2.56.0 → 2.56.1` */
export function updatedList(news: Pick<ToolsNews, 'updated'>): string {
  return news.updated.map((u) => `${u.tool} ${u.from} → ${u.to}`).join(', ');
}

/** `claude (brew upgrade)`, or `brew update` where brew itself failed. */
export function failedList(failed: ToolsStatus['failed']): string {
  return failed.map((f) => (f.tool === 'brew' ? `brew ${f.step}` : `${f.tool} (brew ${f.step})`)).join(', ');
}

/** `2026-12-08 02:30`: when the job wrote its report, in UTC. */
const nightOf = (status: ToolsStatus): string => status.at.slice(0, 16).replace('T', ' ');

/** The line of a report for the terminal and the run's log; brew's output stays in its log. */
export function toolsLine(m: Messages, news: ToolsNews, status: ToolsStatus, layout: ToolsLayout): string {
  const parts = [
    ...(news.updated.length > 0 ? [m.toolsUpdated(updatedList(news))] : []),
    ...(news.failed.length > 0 ? [m.toolsFailed(failedList(news.failed), layout.log)] : []),
    ...(news.waited ? [m.toolsWaited(nightOf(status), news.waited)] : []),
    ...(news.majors ?? []).map((mj) => m.toolsMajor(mj.tool, mj.version, mj.running, status.owner)),
  ];
  return parts.join('; ');
}

/**
 * What stands until a person acts: a new major of node or bun, and a last night that failed. Every
 * `egon host` command and every start of the run says it first, so it is not lost (Boris,
 * 2026-12-07).
 */
export function toolsAttention(m: Messages, status: ToolsStatus | undefined, layout: ToolsLayout, behind?: HostBehind): string[] {
  return [
    ...(behind ? [m.hostBehind(behind.level, behind.need)] : []),
    ...(status ? MAJOR_TOOLS.flatMap((tool) => (status.major[tool] ? [m.toolsMajor(tool, status.major[tool].version, status.major[tool].running, status.owner)] : [])) : []),
    ...(status && status.failed.length > 0 ? [m.toolsFailedAt(nightOf(status), failedList(status.failed), layout.log)] : []),
  ];
}
