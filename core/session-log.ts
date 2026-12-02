// What a session does, readable: from its stream-json log (session-<kind>-<id>.jsonl), which the
// core writes while the session runs. For `egon watch` and the local page. Read-only; the text
// comes from a model and from tools, so control characters are stripped before it reaches a
// terminal or a page (no escape sequence from a session ever runs in the person's terminal).
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import type { FrState, SessionRecord } from './state.ts';

const MAX = 160;

/** One line of text for a terminal or a page: no control characters, one line, at most `max`. */
export function oneLine(text: string, max = MAX): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The input of a tool call, short: the command, the file, the pattern, the skill. */
function toolInput(name: string, input: Record<string, unknown>): string {
  const pick = (key: string) => (typeof input[key] === 'string' ? (input[key] as string) : undefined);
  const value =
    pick('command') ?? pick('file_path') ?? pick('path') ?? pick('pattern') ?? pick('skill') ?? pick('url') ?? pick('description') ?? Object.keys(input).join(', ');
  return oneLine(`${name}: ${value}`);
}

interface Content {
  readonly type?: string;
  readonly text?: string;
  readonly name?: string;
  readonly input?: Record<string, unknown>;
  readonly is_error?: boolean;
}

/** The readable lines of one event of the log; none for events nobody needs to see. */
export function describeEvent(raw: string): string[] {
  let e: Record<string, unknown>;
  try {
    e = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (e['type'] === 'system' && e['subtype'] === 'init') {
    return [oneLine(`started: ${String(e['model'] ?? '?')}, Claude Code ${String(e['claude_code_version'] ?? '?')}`)];
  }
  if (e['type'] === 'result') {
    const seconds = typeof e['duration_ms'] === 'number' ? ` after ${Math.round((e['duration_ms'] as number) / 1000)} s` : '';
    return [oneLine(`ended${seconds}: ${e['is_error'] === true ? 'error' : String(e['subtype'] ?? 'done')}`)];
  }
  const content = ((e['message'] as { content?: unknown } | undefined)?.content ?? []) as Content[];
  if (!Array.isArray(content)) return [];
  const lines: string[] = [];
  for (const c of content) {
    if (e['type'] === 'assistant' && c.type === 'text' && c.text?.trim()) lines.push(oneLine(c.text));
    if (e['type'] === 'assistant' && c.type === 'tool_use' && c.name) lines.push(`→ ${toolInput(c.name, c.input ?? {})}`);
    if (e['type'] === 'user' && c.type === 'tool_result' && c.is_error === true) lines.push('  ✗ the tool reported an error');
  }
  return lines;
}

/** The session of an FR that is running now: started, not ended. */
export function runningSession(state: FrState): SessionRecord | undefined {
  return [...state.sessions].reverse().find((s) => s.startedAt !== '' && s.endedAt === undefined);
}

/** The last tool call in a log, for the page; reads only the end of the file. */
export function lastAction(path: string, tail = 64 * 1024): string | undefined {
  let fd: number | undefined;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - tail);
    const buffer = Buffer.alloc(size - start);
    fd = openSync(path, 'r');
    readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n');
    for (const line of lines.reverse()) {
      const action = describeEvent(line).reverse().find((l) => l.startsWith('→ '));
      if (action) return action.slice(2);
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
