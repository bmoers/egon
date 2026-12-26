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

/** Quoted text, an escaped character and a comment, each to be set aside; an open quote runs to the end. */
const SET_ASIDE = /'([^']*)(?:'|$)|"((?:[^"\\]+|\\[\s\S])*)(?:"|\\?$)|\\([\s\S])|(?<![^\s;&|])#[^\n]*/g;

/**
 * The simple commands of a command line, each as its words. Quoted text stays one word, so a
 * name in it is never taken for a command. Nothing from the first here-document on is read.
 */
function commands(line: string): string[][] {
  const aside: string[] = [];
  const masked = line.replaceAll('\u0001', ' ').replace(SET_ASIDE, (_, single?: string, double?: string, escaped?: string) => {
    const value = single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? escaped;
    if (value === undefined || escaped === '\n') return '';
    aside.push(value);
    return `\u0001${aside.length - 1}\u0001`;
  });
  return masked
    .replace(/\d*[<>]&\d?|&>/g, ' ')
    .split(/[;&|\n]+/)
    .map((part) => part.split(/\s+/).filter((w) => w !== ''))
    .map((words) => words.slice(words.findIndex((w) => !/^\w+=/.test(w))))
    .map((words) => words.map((w) => w.replace(/\u0001(\d+)\u0001/g, (_, i: string) => aside[Number(i)] ?? '')));
}

/** The first line of the message `-m` gives; undefined without one, or when it is in a variable. */
function subject(args: readonly string[], heredoc: string): string | undefined {
  for (const [i, arg] of args.entries()) {
    const flag = /^(?:--message(?:=|$)|-[aeinpqsvz]*m)([\s\S]*)$/.exec(arg);
    if (!flag) continue;
    const message = flag[1] || (args[i + 1] ?? '');
    // -m "$(cat <<'EOF' …)", as sessions write a message of several lines.
    const text = /^\$\(\s*cat\s*$/.test(message) ? (/^<<[^<\n][^\n]*\n([\s\S]*)$/.exec(heredoc)?.[1] ?? '') : message;
    const first = text.trim().split('\n')[0] ?? '';
    return first === '' || first.startsWith('$') ? undefined : first;
  }
  return undefined;
}

/** The words for one simple command; undefined when it is none egon knows. */
function known(words: readonly string[], heredoc: string): string | undefined {
  const [program = '', sub = '', third = ''] = words;
  if (basename(program) === 'egon') {
    const [list, name] = sub === 'exec' ? [EXEC, third] : [EGON, sub];
    return Object.hasOwn(list, name) ? list[name] : undefined;
  }
  if (program !== 'git') return undefined;
  let at = 1;
  while (words[at]?.startsWith('-')) at += words[at] === '-C' || words[at] === '-c' ? 2 : 1;
  if (words[at] !== 'commit') return undefined;
  const about = subject(words.slice(at + 1), heredoc);
  return about === undefined ? 'Commit the changes' : `Commit: ${about}`;
}

function commandWords(command: string): string {
  const cut = command.indexOf('<<');
  const heredoc = cut === -1 ? '' : command.slice(cut);
  const parts = commands(cut === -1 ? command : command.slice(0, cut)).flatMap((words) => known(words, heredoc) ?? []);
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
