// Writing an FR file exactly: through git's index, so the committed bytes are the core's,
// whatever checkout filters or editors would do; then into the working tree.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Ctx } from '../context.ts';

/** Moves `from` to `to` (creating the folder; git keeps no empty folders). */
export async function moveFile(ctx: Ctx, worktree: string, from: string, to: string): Promise<void> {
  mkdirSync(join(worktree, dirname(to)), { recursive: true });
  await ctx.git.out(['mv', '--', from, to], { cwd: worktree });
}

/** Stages `content` as `path` and writes it to the working tree. */
export async function stageExact(ctx: Ctx, worktree: string, path: string, content: Buffer): Promise<void> {
  // The bytes as they are: an image is no UTF-8 text (sandbox #93, 2026-12-12: every byte that
  // is not UTF-8 came out as U+FFFD, and the PNGs on main were broken).
  const blob = await ctx.git.out(['hash-object', '-w', '--stdin'], { cwd: worktree, input: content });
  await ctx.git.out(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { cwd: worktree });
  await ctx.git.out(['checkout', '--', path], { cwd: worktree });
}

/** The base file, one blank line, then `text` (which starts with the section heading). */
export function appendSection(base: Buffer, text: string): Buffer {
  const separator = base.length === 0 || base[base.length - 1] === 0x0a ? '\n' : '\n\n';
  return Buffer.concat([base, Buffer.from(separator + text, 'utf8')]);
}

/** Every line quoted, so nothing a person or session wrote can start a heading or a fence. */
export function quote(text: string): string {
  return text
    .trim()
    .split('\n')
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n');
}
