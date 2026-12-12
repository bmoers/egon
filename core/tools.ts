// The tools of an autonomous Mac (ADR-010 §2.10): where the nightly job of templates/egon-tools.mjs
// lies and reports, what its report says, what of it is news for the person, and what the run
// has told already. The report is data written by Homebrew's owner: read strictly, and only
// tool names and versions of it ever leave the machine (ADR-008).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Messages } from './i18n.ts';
import type { Repo } from './repo.ts';
import { stateDirOf, stateModes, writeAtomic } from './state.ts';

/** The label of the job, one per Mac. */
export const TOOLS_LABEL = 'works.egon.tools';
/** When it runs, local time. */
export const TOOLS_AT = { hour: 3, minute: 30 } as const;
/** How long a failed check of a new claude stands before the run tries it again (§2.10). */
export const CLAUDE_RETRY_MS = 30 * 60 * 1000;

export const TOOL_NAMES = ['claude', 'git', 'node'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolsLayout {
  /** `/var/egon/_tools`: root's; the `_` keeps it apart from the projects. */
  readonly dir: string;
  /** The job's script, root's. */
  readonly script: string;
  /** Where the job writes, Homebrew's owner's. */
  readonly state: string;
  readonly status: string;
  readonly log: string;
}

export function toolsLayout(hostRoot: string): ToolsLayout {
  const dir = join(hostRoot, '_tools');
  const state = join(dir, 'state');
  return { dir, script: join(dir, 'egon-tools.mjs'), state, status: join(state, 'status.json'), log: join(state, 'update.log') };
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
  /** A new major of node, which waits for a person. */
  readonly major: { readonly node?: { readonly version: string; readonly running: string } };
}

/** What the run tells its person of the tools (a Notice's `tools`). */
export interface ToolsNews {
  readonly updated: readonly { readonly tool: ToolName; readonly from: string; readonly to: string }[];
  readonly failed: ToolsStatus['failed'];
  readonly major?: { readonly tool: 'node'; readonly version: string; readonly running: string };
  /** A new claude that failed egon's check. */
  readonly check?: { readonly version: string };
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
const STEPS: readonly string[] = ['update', 'outdated', 'upgrade'];

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const version = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v);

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
    if (!record(t)) return undefined;
    const pair = [t['before'], t['after']];
    if (!pair.every((v) => v === null || version(v))) return undefined;
    parsed[name] = { before: (t['before'] as string | null) ?? null, after: (t['after'] as string | null) ?? null };
  }
  const failed = raw['failed'];
  const held = raw['held'];
  const major = raw['major'];
  if (!Array.isArray(failed) || !Array.isArray(held) || !record(major)) return undefined;
  const names: readonly string[] = TOOL_NAMES;
  if (!failed.every((f) => record(f) && (f['tool'] === 'brew' || names.includes(String(f['tool']))) && STEPS.includes(String(f['step'])))) return undefined;
  if (!held.every((h) => names.includes(String(h)))) return undefined;
  const node = major['node'];
  if (node !== undefined && !(record(node) && version(node['version']) && version(node['running']))) return undefined;
  return {
    at,
    owner,
    tools: parsed as ToolsStatus['tools'],
    failed: failed.map((f) => ({ tool: f['tool'], step: f['step'] }) as ToolsStatus['failed'][number]),
    held: held as ToolName[],
    major: record(node) ? { node: { version: node['version'] as string, running: node['running'] as string } } : {},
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
  /** The major of node last told. */
  readonly major?: string;
  /** The last check of a new claude. */
  readonly claude?: { readonly version: string; readonly ok: boolean; readonly at: string; readonly line: string };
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

/** What a report has that the run has not told: undefined when nothing. */
export function toolsNews(status: ToolsStatus, seen: ToolsSeen): ToolsNews | undefined {
  if (seen.report === status.at) return undefined;
  const updated = TOOL_NAMES.flatMap((tool) => {
    const { before, after } = status.tools[tool];
    return before !== null && after !== null && before !== after ? [{ tool, from: before, to: after }] : [];
  });
  const node = status.major.node;
  const major = node && node.version !== seen.major ? { tool: 'node' as const, ...node } : undefined;
  if (updated.length === 0 && status.failed.length === 0 && !major) return undefined;
  return { updated, failed: status.failed, ...(major ? { major } : {}) };
}

/** `claude 2.1.332 → 2.1.339, git 2.56.0 → 2.56.1` */
export function updatedList(news: Pick<ToolsNews, 'updated'>): string {
  return news.updated.map((u) => `${u.tool} ${u.from} → ${u.to}`).join(', ');
}

/** `claude (brew upgrade)`, or `brew update` where brew itself failed. */
export function failedList(failed: ToolsStatus['failed']): string {
  return failed.map((f) => (f.tool === 'brew' ? `brew ${f.step}` : `${f.tool} (brew ${f.step})`)).join(', ');
}

/** The line of a report for the terminal and the run's log; brew's output stays in its log. */
export function toolsLine(m: Messages, news: ToolsNews, status: ToolsStatus, layout: ToolsLayout): string {
  const parts = [
    ...(news.updated.length > 0 ? [m.toolsUpdated(updatedList(news))] : []),
    ...(news.failed.length > 0 ? [m.toolsFailed(failedList(news.failed), layout.log)] : []),
    ...(news.major ? [m.toolsMajor(news.major.tool, news.major.version, news.major.running, status.owner)] : []),
  ];
  return parts.join('; ');
}

/**
 * What stands until a person acts: a new major of node, and a last night that failed. Every
 * `egon host` command and every start of the run says it first, so it is not lost (Boris,
 * 2026-12-07).
 */
export function toolsAttention(m: Messages, status: ToolsStatus | undefined, layout: ToolsLayout, behind?: HostBehind): string[] {
  const node = status?.major.node;
  return [
    ...(behind ? [m.hostBehind(behind.level, behind.need)] : []),
    ...(status && node ? [m.toolsMajor('node', node.version, node.running, status.owner)] : []),
    ...(status && status.failed.length > 0 ? [m.toolsFailedAt(status.at.slice(0, 16).replace('T', ' '), failedList(status.failed), layout.log)] : []),
  ];
}
