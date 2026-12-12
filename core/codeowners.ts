// CODEOWNERS for a base without protection (ADR-006 §2.1): the core reads it from the base and
// decides itself which paths a person merges, where GitHub would ask a code owner. GitHub's
// rules (docs.github.com, "About code owners", read 2026-12-12): the file is in `.github/`, the
// root or `docs/`, searched in that order; patterns follow most gitignore rules, but `!`, `[ ]`
// and an escaped `\#` do not work, and such a line is skipped; matching is case sensitive; the
// last matching line decides, and a line without owners leaves its paths without one.
import type { Ctx } from './context.ts';
import { isAgentConfig } from './touches.ts';

/** GitHub's places, in the order it searches them; the first found counts. */
export const CODEOWNERS_PLACES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const;

export interface CodeownersRule {
  readonly pattern: string;
  readonly owners: readonly string[];
  readonly matches: (path: string) => boolean;
}

export interface Codeowners {
  /** The file read, or undefined when the base has none. */
  readonly file?: string;
  readonly rules: readonly CodeownersRule[];
}

/** The rules of a CODEOWNERS file, lines GitHub skips left out. */
export function parseCodeowners(text: string): CodeownersRule[] {
  const rules: CodeownersRule[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    // An escaped `#` does not work on GitHub: the line is skipped, not read as a pattern.
    if (line.startsWith('\\#')) continue;
    // A comment starts with `#` at the start or after whitespace. A space escaped with `\` is
    // part of the pattern, as in gitignore, whose rules CODEOWNERS follows.
    const [escaped, ...owners] = line.replace(/(^|\s)#.*$/, '').trim().split(/(?<!\\)\s+/);
    if (!escaped || /[![]/.test(escaped)) continue;
    const pattern = escaped.replace(/\\ /g, ' ');
    rules.push({ pattern, owners, matches: matcher(pattern) });
  }
  return rules;
}

/** The owners of a path: those of the last matching line, none when no line matches. */
export function ownersOf(rules: readonly CodeownersRule[], path: string): readonly string[] {
  let owners: readonly string[] = [];
  for (const rule of rules) if (rule.matches(path)) owners = rule.owners;
  return owners;
}

/** CODEOWNERS as it is on `ref`, from the first of GitHub's places that has one. */
export async function readCodeowners(ctx: Ctx, cwd: string, ref: string): Promise<Codeowners> {
  for (const file of CODEOWNERS_PLACES) {
    const r = await ctx.git.run(['cat-file', 'blob', `${ref}:${file}`], { cwd });
    if (r.code === 0) return { file, rules: parseCodeowners(r.stdout) };
  }
  return { rules: [] };
}

/**
 * Agent configuration that waits for a person on a base without protection (ADR-006 §2.1): what
 * `isAgentConfig` names (`.claude/`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`, in any folder), and
 * the CI at the root: `.github/workflows/`, the only place GitHub runs workflows from, and
 * `.github/actions/`, where a workflow's local actions lie (Boris, 2026-12-12). Not part of
 * `isAgentConfig`, which stops a session: an FR may change the CI; a person merges it.
 */
export function waitsForPerson(path: string): boolean {
  return isAgentConfig(path) || path.startsWith('.github/workflows/') || path.startsWith('.github/actions/');
}

/**
 * A pattern as GitHub reads it: a leading `/` or a `/` inside anchors it at the root, else it
 * matches at any depth; a trailing `/` matches a folder and everything below it; `*` and `?` do
 * not cross `/`, `**` does. A pattern whose last part has no wildcard also matches everything
 * below the folder it names (`/apps/github`, and `logs` after `**` in any folder); one ending
 * in a wildcard matches only what it names (`docs/*` matches `docs/a.md`, not `docs/b/c.md`),
 * as GitHub's examples say.
 */
function matcher(pattern: string): (path: string) => boolean {
  const folder = pattern.endsWith('/');
  let glob = folder ? pattern.slice(0, -1) : pattern;
  const anchored = glob.includes('/');
  if (glob.startsWith('/')) glob = glob.slice(1);
  // `s`: `.` also crosses a line terminator in a folder's name, as GitHub's matching does; without
  // it, a folder named with one would hide its files from `**` and an unanchored pattern.
  const re = new RegExp(anchored ? `^${regexOf(glob)}$` : `^(?:.*/)?${regexOf(glob)}$`, 's');
  const below = folder || !/[*?]/.test(glob.split('/').pop() ?? '');
  return (path) => {
    const candidates = folder ? [] : [path];
    if (below) for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) candidates.push(path.slice(0, i));
    return candidates.some((c) => re.test(c));
  };
}

function regexOf(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] ?? '';
    if (c === '*' && glob[i + 1] === '*') {
      // `**/` at the start or after a `/`: any folders, none included.
      if ((i === 0 || glob[i - 1] === '/') && glob[i + 2] === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return out;
}
