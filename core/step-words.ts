// The words for a tool call of a session (FR 0055), for `egon watch` and the local page: what a
// step is for, for a person who does not read shell commands. The words come from what the call
// carries: its description, else a small fixed list of commands egon knows, else the command.
//
// Nothing decides on these words. The list is no parser of shell scripts: it takes a part of a
// command only where it is one for certain, and leaves the rest alone.
import { basename } from 'node:path';

type Input = Record<string, unknown>;

const EGON: Readonly<Record<string, string>> = {
  brief: "Read egon's brief (brief)",
  scope: 'Check that the FR allows every changed file (scope)',
  weakening: 'Look for tests and checks made weaker (weakening)',
  validate: 'Check the form of the feature requests (validate)',
};
const EXEC: Readonly<Record<string, string>> = {
  setup: 'Install what the project needs (setup)',
  verify: 'Run all checks of the project (verify)',
  uat: 'Test the running application (uat)',
};

/**
 * What is no plain word, in the order it stands: '…', $'…', "…", an escaped character, a comment,
 * a here-string and a here-document. A "…" ends early, without its closing quote, where a
 * substitution or an expansion with quotes of its own begins in it.
 */
const SPECIAL =
  /(?<ansi>\$)?'(?<single>(?<=\$')(?:[^'\\]|\\[\s\S])*|[^']*)(?:'|$)|"(?<double>(?:[^"\\$`]+|\\[\s\S]|\$(?!\(|\{[^}"]*"))*)(?<closed>"?)|\\(?<escaped>[\s\S])|(?<![^\s;&|(])#[^\n]*|<<<|(?<heredoc><<)/g;

/** The body of `$(cat <<'EOF' …`, as sessions write a commit message of several lines. */
const CAT_HEREDOC = /^\$\(\s*cat\s*<<[^<\n][^\n]*\n([\s\S]*)$/;

/**
 * The simple commands of a command line, each as its words. Quoted text stays one word, so a
 * name in it is never taken for a command. Where telling text from commands would take a shell,
 * from the first here-document or quoted substitution on, nothing is read.
 */
function commands(raw: string): string[][] {
  const line = raw.replaceAll('\u0001', ' ');
  const aside: string[] = [];
  let masked = '';
  let at = 0;
  for (const m of line.matchAll(SPECIAL)) {
    masked += line.slice(at, m.index);
    at = m.index + m[0].length;
    const { ansi, single, double, closed, escaped, heredoc } = m.groups ?? {};
    const open = double !== undefined && closed === '';
    let value = single ?? escaped;
    if (ansi) value = single?.replace(/\\n/g, '\n').replace(/\\(['"\\])/g, '$1');
    if (double !== undefined) {
      value = double.replace(/\\(["\\$`])/g, '$1');
      // Its first line is known when it ends before the substitution; `$` stands for unknown.
      if (open && !value.trimStart().includes('\n')) value = (value.trim() === '' ? CAT_HEREDOC.exec(line.slice(at))?.[1] : undefined) ?? '$';
    }
    if (value === undefined || escaped === '\n') masked += m[0] === '<<<' ? ' ' : '';
    else masked += `\u0001${aside.push(value) - 1}\u0001`;
    if (open || heredoc) at = line.length;
    if (at === line.length) break;
  }
  masked += line.slice(at);
  return masked
    .replace(/\d*[<>]&\d?|&>/g, ' ')
    .split(/[;&|\n]+/)
    .map((part) => part.split(/\s+/).filter((w) => w !== ''))
    .map((words) => words.slice(words.findIndex((w) => !/^\w+=/.test(w))))
    .map((words) => words.map((w) => w.replace(/\u0001(\d+)\u0001/g, (_, i: string) => aside[Number(i)] ?? '')));
}

/** The first line of the message `-m` gives; undefined without one, or when it is in a variable. */
function subject(args: readonly string[]): string | undefined {
  for (const [i, arg] of args.entries()) {
    const flag = /^(?:--message(?:=|$)|-[aeinpqsvz]*m)([\s\S]*)$/.exec(arg);
    if (!flag) continue;
    const message = flag[1] || (args[i + 1] ?? '');
    const first = message.trim().split('\n')[0] ?? '';
    return first === '' || first.startsWith('$') ? undefined : first;
  }
  return undefined;
}

/** The words for one simple command; undefined when it is none egon knows. */
function known(words: readonly string[]): string | undefined {
  const [program = '', sub = '', third = ''] = words;
  if (basename(program) === 'egon') {
    const [list, name] = sub === 'exec' ? [EXEC, third] : [EGON, sub];
    return Object.hasOwn(list, name) ? list[name] : undefined;
  }
  if (program !== 'git') return undefined;
  let at = 1;
  while (words[at]?.startsWith('-')) at += words[at] === '-C' || words[at] === '-c' ? 2 : 1;
  if (words[at] !== 'commit') return undefined;
  const about = subject(words.slice(at + 1));
  return about === undefined ? 'Commit the changes' : `Commit: ${about}`;
}

function commandWords(command: string): string {
  const parts = commands(command).flatMap((words) => known(words) ?? []);
  if (parts.length === 0) return `Run: ${command}`;
  return parts.map((p, i) => (i === 0 ? p : `${p.charAt(0).toLowerCase()}${p.slice(1)}`)).join(', then ');
}

/** What a tool call is for; undefined for a tool egon has no words for. */
export function toolWords(name: string, input: Input): string | undefined {
  const given = (key: string): string | undefined => {
    const value = input[key];
    return typeof value === 'string' && value.trim() !== '' ? value : undefined;
  };
  const about = (words: string, value: string | undefined) => (value === undefined ? undefined : `${words} ${value}`);
  const path = given('file_path') ?? given('notebook_path');
  const where = given('path') === undefined ? '' : ` in ${given('path')}`;
  switch (name) {
    case 'Bash': {
      const command = given('command');
      return given('description') ?? (command === undefined ? undefined : commandWords(command));
    }
    case 'Read':
      return about('Read', path);
    case 'Write':
      return about('Write', path);
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
      return about('Edit', path);
    case 'Grep':
      return about('Search for', given('pattern') && `${given('pattern')}${where}`);
    case 'Glob':
      return about('Look for files named', given('pattern') && `${given('pattern')}${where}`);
    case 'Skill':
      return about('Use the skill', given('skill'));
    case 'Agent':
    case 'Task':
      return about('Start a subagent:', given('description'));
    default:
      return undefined;
  }
}

/** `text` with every path inside `root` shown from there, and `root` itself as `.`. */
export function fromRoot(text: string, root: string): string {
  // /var and /tmp are links into /private on macOS; a session names a path either way.
  const plain = root.replace(/^\/private(?=\/(?:var|tmp)\/)/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`(?<![\\w./-])(?:/private)?${plain}(?:(/(?=[^\\s'"/;|&)]))|/?(?![\\w.@-]))`, 'g'), (_, inside?: string) => (inside ? '' : '.'));
}
