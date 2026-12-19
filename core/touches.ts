// Paths in `touches` (ADR-003 §2.3) and the agent's configuration
// (ADR-003 §2.3, ADR-004 §2.3).

/**
 * Why an entry of `touches` is invalid, or undefined when it is valid. Relative to the
 * repository root; `/` at the end covers a directory with its content, anything else exactly
 * one file; case-sensitive. Invalid: empty, leading `/`, `..`, backslash, `*`, `?`, `[`.
 * Also refused, because no changed path could ever match them: `.` and empty segments, and
 * whitespace at either end.
 */
export function touchesEntryProblem(entry: string): string | undefined {
  if (entry === '') return 'is empty';
  if (entry !== entry.trim()) return 'has whitespace at its start or end';
  if (entry.startsWith('/')) return 'starts with /';
  if (entry.includes('\\')) return 'contains a backslash';
  if (/[*?[]/.test(entry)) return 'contains a wildcard (*, ? or [)';
  const segments = (entry.endsWith('/') ? entry.slice(0, -1) : entry).split('/');
  if (segments.includes('..')) return 'contains ..';
  if (segments.includes('.')) return 'contains a . segment';
  if (segments.includes('')) return 'contains an empty segment (//)';
  return undefined;
}

/** True when a `touches` entry covers a repository path. */
export function covers(entry: string, path: string): boolean {
  return entry.endsWith('/') ? path.startsWith(entry) : path === entry;
}

/**
 * Where the `touches` of two FRs overlap (ADR-013 §2.6): every entry of one that an entry of the
 * other covers, each once, sorted. The same file, a file in the other's folder, the same folder
 * and a folder in the other's folder all count; a name that only starts like a folder
 * (`src/bill.ts` beside `src/billing/`) does not.
 */
export function overlap(a: readonly string[], b: readonly string[]): string[] {
  const covered = new Set<string>();
  for (const [mine, theirs] of [[a, b], [b, a]] as const) {
    for (const entry of mine) if (theirs.some((other) => covers(other, entry))) covered.add(entry);
  }
  return [...covered].sort();
}

const AGENT_CONFIG_FILES = new Set(['claude.md', 'agents.md', '.mcp.json']);

/**
 * Where a repository's CI lies, at its root: the workflows GitHub runs, and the local actions
 * they use (ADR-006 §2.1). On a base without protection, a PR that touches them waits for a
 * person (FR 0019), and an FR whose `touches` reach them is not taken (FR 0020).
 */
export const CI_FOLDERS = ['.github/workflows/', '.github/actions/'] as const;

/** True when a `touches` entry lets an FR change the CI: it lies in it, or is a folder above it. */
export function touchesCi(entry: string): boolean {
  return CI_FOLDERS.some((folder) => entry.startsWith(folder) || (entry.endsWith('/') && folder.startsWith(entry)));
}

/**
 * A control character or a line separator in a path: no FR needs one, a person does not see it
 * as it is, and it can hide a file from a pattern (FR 0019). The gate refuses such a path.
 */
export function hasOddCharacter(path: string): boolean {
  return /[\u0000-\u001f\u007f\u0085\u2028\u2029]/.test(path);
}

/** The path for a person to read: each odd character as `\uXXXX`, the rest as it is. */
export function visiblePath(path: string): string {
  return path.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

/**
 * True when a path belongs to the agent's configuration: any `.claude` directory, or a file
 * named CLAUDE.md, AGENTS.md or .mcp.json, at any depth. Case-insensitive, because macOS
 * file systems are, and Claude Code loads `claude.md` when it opens `CLAUDE.md` there.
 */
export function isAgentConfig(path: string): boolean {
  const segments = path.replace(/\/$/, '').toLowerCase().split('/');
  const last = segments[segments.length - 1] ?? '';
  return segments.includes('.claude') || AGENT_CONFIG_FILES.has(last);
}
