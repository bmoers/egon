// Text for people in a terminal: words wrapped to a width, and the block "Your turn".
//
// What a person does by hand is set apart from the rest (Boris, 2026-12-05): never unclear how it
// goes on. The block says where (their own terminal and folder, the browser, Telegram), numbers
// the steps, says what each is for and what the screen will show, puts every command alone on its
// line to be copied as it is, and says what comes after. A command prints it last. Like all of
// egon's output, it is English.

/**
 * `text` as one line for a notice: control characters and runs of white space become one space
 * (a terminal's escape sequence never reaches a notifier), at most `max` characters.
 */
export function oneLine(text: string, max = 120): string {
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** The width of the block, and of the text in it; what is to be copied is never wrapped. */
export const TURN_WIDTH = 72;

/** `text` in words up to `width` columns, each line under `indent`, the first under `first`. */
export function wrap(text: string, indent: string, width: number, first: string = indent): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    const lead = lines.length === 0 ? first : indent;
    if (line !== '' && lead.length + line.length + 1 + word.length > width) {
      lines.push(`${lead}${line}`);
      line = word;
    } else line = line === '' ? word : `${line} ${word}`;
  }
  if (line !== '') lines.push(`${lines.length === 0 ? first : indent}${line}`);
  return lines;
}

/** A word for a shell command line, quoted only when it needs to be: a path to `cd` into. */
export function shellWord(word: string): string {
  return /^[A-Za-z0-9_./@%+=:,~-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

export interface TurnStep {
  /** What the step is for, and what the person will see. */
  readonly say: string;
  /** Commands, or lines for a file, to be copied as they are. */
  readonly copy?: readonly string[];
  /** What follows them: a prompt that comes, what to type in a program the command starts. */
  readonly then?: string;
}

export interface Turn {
  /** Where the steps happen: "In your own terminal, in <folder>:". */
  readonly where?: string;
  readonly steps: readonly TurnStep[];
  /** What happens after the last step. */
  readonly after?: string;
}

/** The block, as lines: a blank line, a rule with its title, the steps, a closing rule. */
export function yourTurn(turn: Turn): string[] {
  const numbered = turn.steps.length > 1;
  const text = numbered ? '     ' : '  ';
  const copy = numbered ? '       ' : '      ';
  const lines = ['', `── Your turn ${'─'.repeat(TURN_WIDTH - 13)}`, ''];
  if (turn.where) lines.push(...wrap(turn.where, '', TURN_WIDTH), '');
  turn.steps.forEach((step, i) => {
    lines.push(...wrap(step.say, text, TURN_WIDTH, numbered ? `  ${i + 1}  ` : text), '');
    if (step.copy && step.copy.length > 0) lines.push(...step.copy.map((c) => `${copy}${c}`), '');
    if (step.then) lines.push(...wrap(step.then, text, TURN_WIDTH), '');
  });
  if (turn.after) lines.push(...wrap(turn.after, '', TURN_WIDTH), '');
  lines.push('─'.repeat(TURN_WIDTH));
  return lines;
}
