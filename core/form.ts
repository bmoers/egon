// The one form of what egon prints for a person at a terminal (spec terminal/form): a block is a
// title and its details, a mark says how a thing stands, a heading starts a part, and a command
// that makes or removes things shows each step as it ends. A terminal adds colour and the
// indicator of the running step and nothing else: without one the same lines come, each whole.
//
// The indicator is drawn with a carriage return and ESC[K only, on the line the cursor is on
// (Boris, 2026-12-21): a cursor moved to another line would leave rests of characters where a
// line wraps or the window changes its size.
import type { Ctx } from './context.ts';
import { wrap } from './text.ts';

/** A title has at most this many characters: it is read at a glance. */
export const TITLE_MAX = 48;
/** The width of a report: the terminal's, at most this. */
const MAX_WIDTH = 100;
const ERASE = '\r\x1b[K';
const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const FRAME_MS = 120;
/** A step that runs long says so this often, in seconds. */
const RUNNING_S = 30;

/** A thing a report names: its block. */
export interface Thing {
  /** At most TITLE_MAX characters. */
  readonly title: string;
  /** Where it is, for a file or a folder: alone on the first line below the title. */
  readonly path?: string;
  /** What it is or does. */
  readonly about?: string;
  /** Commands and paths with spaces in `about`: never broken at the width. */
  readonly verbatim?: readonly string[];
}

/** A thing a command makes or removes (`make`), or keeps; `apply` runs for both. */
export interface Step extends Thing {
  readonly state: 'keep' | 'make' | 'refuse';
  readonly apply?: () => Promise<void>;
}

/** Thrown by a step's `apply`: this thing stays, for the reason in the message, and the list goes on. */
export class Stays extends Error {}

/** Done, or as it should be; waits for a person; failed or refused. */
export type Mark = 'ok' | 'wait' | 'fail';
const MARKS: Readonly<Record<Mark, readonly [string, string]>> = { ok: ['✓', '32'], wait: ['!', '33'], fail: ['✗', '31'] };

export interface Look {
  readonly width: number;
  readonly color: boolean;
}

/** How this command's stdout wants its report: the terminal's width, and colour unless NO_COLOR. */
export function look(ctx: Pick<Ctx, 'out' | 'config'>): Look {
  const { columns } = ctx.out;
  return { width: Math.min(columns || MAX_WIDTH, MAX_WIDTH), color: columns !== undefined && ctx.config.env['NO_COLOR'] === undefined };
}

const paint = (code: string, text: string, l: Look) => (l.color ? `\x1b[${code}m${text}\x1b[0m` : text);
const sign = (mark: Mark, l: Look) => paint(MARKS[mark][1], MARKS[mark][0], l);

export const heading = (text: string, l: Look) => paint('1', text, l);

/** wrap(), with the texts of `verbatim` kept in one piece. */
function wrapped(text: string, indent: string, width: number, verbatim: readonly string[], first = indent): string[] {
  // A character of Unicode's private use stands for a space inside them while the words wrap.
  let whole = text;
  for (const v of [...verbatim].sort((a, b) => b.length - a.length)) if (v.includes(' ')) whole = whole.replaceAll(v, v.replaceAll(' ', '\ue000'));
  return wrap(whole, indent, width, first).map((line) => line.replaceAll('\ue000', ' '));
}

/** A line under a heading, `  text`; what does not fit goes on below it, further in. */
export function plain(text: string, l: Look, verbatim: readonly string[] = []): string[] {
  return wrapped(text, '    ', l.width, verbatim, '  ');
}

/** A line under a heading with its mark, `  ✓ text`. */
export function marked(mark: Mark, text: string, l: Look, verbatim: readonly string[] = []): string[] {
  const [first = '', ...rest] = wrapped(text, '    ', l.width, verbatim, '  * ');
  // The mark goes in after wrapping: its colour has no width on the screen.
  return [first.replace('*', () => sign(mark, l)), ...rest];
}

/** The last line of a command that did all it was asked to: `✓ text`. */
export const done = (text: string, l: Look) => `${sign('ok', l)} ${text}`;

/**
 * What a command without steps has to say: `✓ text`, and below it its details, each starting on a
 * line of its own. `text` is short and holds what a person copies (a path, a command): never broken.
 */
export function outcome(mark: Mark, text: string, l: Look, below: readonly string[] = [], verbatim: readonly string[] = []): string[] {
  return [`${sign(mark, l)} ${text}`, ...below.flatMap((d) => wrapped(d, '  ', l.width, verbatim))];
}

function details(thing: Thing, indent: string, l: Look): string[] {
  return [...(thing.path === undefined ? [] : [`${indent}${thing.path}`]), ...(thing.about === undefined ? [] : wrapped(thing.about, indent, l.width, thing.verbatim ?? []))];
}

const counter = (i: number, n: number) => `[${String(i).padStart(String(n).length)}/${n}] `;

/** The steps of a plan, before anything is made: `[1/5] title` with their details, no mark. */
export function planned(things: readonly Thing[], l: Look): string[] {
  return things.flatMap((thing, i) => {
    const lead = counter(i + 1, things.length);
    return [`${lead}${thing.title}`, ...details(thing, ' '.repeat(lead.length), l)];
  });
}

/** What is refused, under its heading: `  ✗ title` with why below it. */
export function refused(things: readonly Thing[], l: Look): string[] {
  return [heading('Refused', l), ...things.flatMap((thing) => [`  ${sign('fail', l)} ${thing.title}`, ...details(thing, '    ', l)])];
}

/** The first line of a plan and of a run. */
export function header(command: string, project: string | undefined, count: { readonly make: number; readonly keep: number } | { readonly remove: number; readonly keep?: number }): string {
  return [command, ...(project === undefined ? [] : [project]), 'remove' in count ? `${count.remove} to remove` : `${count.make} to make`].join(' · ') + (count.keep === undefined ? '' : `, ${count.keep} kept`);
}

/** Parts of a report as one text, an empty line between them; an empty part is left out. */
export function parts(...all: (readonly string[])[]): string {
  return all.filter((p) => p.length > 0).map((p) => p.join('\n')).join('\n\n');
}

/** `42 s`, `1 min`, `1 min 12 s`. */
export function duration(seconds: number): string {
  const [min, s] = [Math.floor(seconds / 60), seconds % 60];
  return [...(min > 0 ? [`${min} min`] : []), ...(s > 0 || min === 0 ? [`${s} s`] : [])].join(' ');
}

/**
 * Applies the steps in their order and shows each one that makes something as it ends; what is
 * kept is applied without a word. An empty line follows the last block, also when a step fails:
 * it gets its ✗, no later one runs, and its error goes on to the caller. A step that throws
 * `Stays` gets its ✗ with why below it, and the later ones run.
 */
export async function runSteps(ctx: Pick<Ctx, 'out' | 'config'>, steps: readonly Step[]): Promise<void> {
  const n = steps.filter((s) => s.state === 'make').length;
  let i = 0;
  try {
    for (const step of steps) {
      if (step.state === 'make') await runStep(ctx, step, counter(++i, n));
      else await step.apply?.();
    }
  } finally {
    if (i > 0) ctx.out.print('');
  }
}

async function runStep(ctx: Pick<Ctx, 'out' | 'config'>, step: Step, lead: string): Promise<void> {
  const { out } = ctx;
  const terminal = out.columns !== undefined;
  const l = look(ctx);
  const began = Date.now();
  const elapsed = () => Math.max(0, Math.floor((Date.now() - began) / 1000));
  const title = `${lead}${step.title}`;
  const inside = ' '.repeat(lead.length);
  /** The line the indicator is on: the title's, then the newest `running, …`. */
  let line = title;
  let said = 0;
  let frame = 0;

  /** A line that stays, in place of the one with the indicator. */
  const settle = (text: string) => out.print(terminal ? `${ERASE}${text}` : text);
  const draw = () => {
    // One column stays free: in the last one some terminals wrap before the carriage return.
    const room = Math.max((out.columns || MAX_WIDTH) - 3, 1);
    out.raw(`${ERASE}${line.length > room ? `${line.slice(0, room - 1)}…` : line} ${FRAMES[frame++ % FRAMES.length]}`);
  };
  /** The lines `running, …` that are due: also those a busy process had no time for. */
  const advance = () => {
    while ((said + 1) * RUNNING_S <= elapsed()) {
      if (terminal || said === 0) settle(line);
      said += 1;
      line = `${inside}running, ${duration(said * RUNNING_S)}`;
      if (!terminal) out.print(line);
    }
  };
  const end = (mark: Mark, shown: Thing = step) => {
    const took = elapsed();
    advance();
    if (said === 0) {
      settle(`${lead}${sign(mark, l)} ${step.title}${took >= 1 ? ` (${duration(took)})` : ''}`);
    } else {
      if (terminal) settle(line);
      out.print(`${inside}${sign(mark, l)} ${mark === 'ok' ? 'done' : 'failed'}, ${duration(took)}`);
    }
    const below = details(shown, said === 0 ? `${inside}  ` : inside, l);
    if (below.length > 0) out.print(below.join('\n'));
  };

  if (terminal) draw();
  const timer = setInterval(() => {
    advance();
    if (terminal) draw();
  }, terminal ? FRAME_MS : 1_000);
  try {
    await step.apply?.();
  } catch (error) {
    clearInterval(timer);
    if (error instanceof Stays) return end('fail', { title: step.title, about: error.message });
    end('fail');
    throw error;
  }
  clearInterval(timer);
  end('ok');
}
