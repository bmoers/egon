// What a session does, readable: from its stream-json log (session-<kind>-<id>.jsonl), which the
// core writes while the session runs. For `egon watch` and the local page. Read-only; the text
// comes from a model and from tools, so control characters are stripped before it reaches a
// terminal or a page (no escape sequence from a session ever runs in the person's terminal).
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import type { FrState, SessionRecord } from './state.ts';
import { fromRoot, toolWords } from './step-words.ts';

/** One line of a step, but for what the session says itself. */
const MAX = 160;
/** Before a tool call in the terminal. */
const ARROW = '→ ';
/** What the session says itself: a paragraph (FR 0055 R2). */
const MAX_SAID = 600;

/** One line of text for a terminal or a page: no control characters, one line, at most `max`. */
export function oneLine(text: string, max = MAX): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Escape sequences (CSI, OSC) go as a whole, so nothing of them is left to read. */
const withoutEscapes = (text: string) => text.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]/g, '');

/** A text of the session as one paragraph, a long one cut between two words. */
function paragraph(text: string): string {
  const flat = oneLine(withoutEscapes(text), Number.POSITIVE_INFINITY);
  if (flat.length <= MAX_SAID) return flat;
  // One character more than fits, so a word that just fits is kept.
  const cut = flat.slice(0, MAX_SAID);
  const space = cut.lastIndexOf(' ');
  return `${cut.slice(0, space === -1 ? MAX_SAID - 1 : space)}…`;
}

/** The input of a tool call as it is, short: the command, the file, the pattern, the skill. */
function toolInput(name: string, input: Record<string, unknown>): string {
  const pick = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : undefined);
  const value =
    pick('command') ?? pick('file_path') ?? pick('path') ?? pick('pattern') ?? pick('skill') ?? pick('url') ?? pick('description') ?? Object.keys(input).join(', ');
  return oneLine(`${name}: ${value}`);
}

/** One step of a session: what it says itself, a tool call, a tool's error, its start or end. */
export interface Step {
  readonly kind: 'said' | 'call' | 'error' | 'session';
  readonly text: string;
}

export interface StepOptions {
  /** The folder the session works in: a path inside it is shown from there. */
  readonly root?: string | undefined;
  /** `egon watch --raw`: a tool call as the tool's name and its input. */
  readonly raw?: boolean;
}

/** A tool call in words (core/step-words.ts); as its name and input for a tool without any, or raw. */
function callText(name: string, input: Record<string, unknown>, o: StepOptions): string {
  if (o.raw) return toolInput(name, input);
  // A description of nothing but escape sequences is as empty as none.
  const clean = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, typeof v === 'string' ? withoutEscapes(v) : v]));
  const words = toolWords(name, clean) ?? toolInput(name, clean);
  // The arrow before it belongs to the line.
  return oneLine(o.root ? fromRoot(words, o.root) : words, MAX - ARROW.length);
}

/** A step as `egon watch` prints it. */
export function stepLine(step: Step): string {
  return `${step.kind === 'call' ? ARROW : step.kind === 'error' ? '  ✗ ' : ''}${step.text}`;
}

interface Content {
  readonly type?: string;
  readonly text?: string;
  readonly name?: string;
  readonly input?: Record<string, unknown>;
  readonly is_error?: boolean;
}

/** The steps of one event of the log; none for events nobody needs to see. */
export function describeEvent(raw: string, options: StepOptions = {}): Step[] {
  let e: Record<string, unknown>;
  try {
    e = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (e['type'] === 'system' && e['subtype'] === 'init') {
    return [{ kind: 'session', text: oneLine(`started: ${String(e['model'] ?? '?')}, Claude Code ${String(e['claude_code_version'] ?? '?')}`) }];
  }
  if (e['type'] === 'result') {
    const seconds = typeof e['duration_ms'] === 'number' ? ` after ${Math.round((e['duration_ms'] as number) / 1000)} s` : '';
    return [{ kind: 'session', text: oneLine(`ended${seconds}: ${e['is_error'] === true ? 'error' : String(e['subtype'] ?? 'done')}`) }];
  }
  const content = ((e['message'] as { content?: unknown } | undefined)?.content ?? []) as Content[];
  if (!Array.isArray(content)) return [];
  const steps: Step[] = [];
  for (const c of content) {
    if (e['type'] === 'assistant' && c.type === 'text' && c.text?.trim()) steps.push({ kind: 'said', text: paragraph(c.text) });
    if (e['type'] === 'assistant' && c.type === 'tool_use' && c.name) steps.push({ kind: 'call', text: callText(c.name, c.input ?? {}, options) });
    if (e['type'] === 'user' && c.type === 'tool_result' && c.is_error === true) steps.push({ kind: 'error', text: 'the tool reported an error' });
  }
  return steps;
}

/** The session of an FR that is running now: started, not ended. */
export function runningSession(state: FrState): SessionRecord | undefined {
  return [...state.sessions].reverse().find((s) => s.startedAt !== '' && s.endedAt === undefined);
}

/** The lines of the end of a log, at most `tail` bytes; a line cut at the start is left out. */
function tailLines(path: string, tail: number): string[] {
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - tail);
    const buffer = Buffer.alloc(size - start);
    fd = openSync(path, 'r');
    readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n');
    return start > 0 ? lines.slice(1) : lines;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The last steps of a session for the page (FR 0008): the last `count` steps `describeEvent`
 * gives, oldest first, from the end of the log only. The arrow and the cross `egon watch` prints
 * do not reach the page: the design system's fonts have no such characters (docs/design/README.md).
 */
export function lastSteps(path: string, options: { readonly root?: string | undefined; readonly count?: number } = {}): string[] {
  return tailLines(path, 64 * 1024)
    .flatMap((l) => describeEvent(l, { root: options.root }))
    .slice(-(options.count ?? 8))
    .map((s) => s.text);
}
