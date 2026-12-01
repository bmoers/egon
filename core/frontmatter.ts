// YAML frontmatter between two `---` lines at the start of a Markdown file.
import { UsageError } from './errors.ts';

export interface SplitFile {
  /** The YAML between the fences, without them. */
  readonly frontmatter: string;
  /** Everything after the closing fence line. */
  readonly body: string;
  /** 1-based line number of the first body line in the file. */
  readonly bodyLine: number;
}

export function splitFrontmatter(text: string, source: string): SplitFile {
  if (text.includes('\r')) throw new UsageError(`${source}: line endings must be LF, not CRLF`);
  if (!text.startsWith('---\n')) {
    throw new UsageError(`${source}: must start with a --- line opening the frontmatter`);
  }
  const lines = text.split('\n');
  const close = lines.indexOf('---', 1);
  if (close === -1) throw new UsageError(`${source}: the frontmatter has no closing --- line`);
  return {
    frontmatter: lines.slice(1, close).join('\n'),
    body: lines.slice(close + 1).join('\n'),
    bodyLine: close + 2,
  };
}
