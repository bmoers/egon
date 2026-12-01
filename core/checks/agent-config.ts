// Before every session (ADR-004 §2.3): the branch has not changed the agent's configuration,
// untracked and ignored files included. Tracked paths are compared with the merge base.
// Untracked and ignored ones with a baseline taken after `setup`, because installed packages
// may bring their own AGENTS.md or CLAUDE.md; what changes after the baseline counts.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import type { AgentConfigBaseline } from '../state.ts';
import { isAgentConfig } from '../touches.ts';
import { changedPaths } from './range.ts';

/** sha256 of a file's content (of the link target's name for a symlink); undefined if absent. */
export function hashFile(path: string): string | undefined {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  const hash = createHash('sha256');
  if (stat.isSymbolicLink()) hash.update(`symlink:${readlinkSync(path)}`);
  else hash.update(readFileSync(path));
  return hash.digest('hex');
}

/** Untracked and ignored files of the worktree that are agent configuration, with hashes. */
export async function agentConfigBaseline(ctx: Ctx, worktree: string): Promise<AgentConfigBaseline> {
  // Without --exclude-standard, --others lists ignored files too.
  const out = await ctx.git.out(['ls-files', '-z', '--others'], { cwd: worktree });
  const baseline: Record<string, string> = {};
  for (const path of out.split('\0')) {
    if (path === '' || !isAgentConfig(path)) continue;
    const hash = hashFile(join(worktree, path));
    if (hash) baseline[path] = hash;
  }
  return baseline;
}

/** Agent configuration the branch changed; empty when there is none. */
export async function agentConfigChanges(
  ctx: Ctx,
  worktree: string,
  mergeBaseSha: string,
  /** Absent when no run took one (a check by hand): then tracked paths only. */
  baseline: AgentConfigBaseline | undefined,
): Promise<string[]> {
  const found = new Set<string>();
  // Committed and uncommitted changes of tracked files against the merge base.
  for (const change of await changedPaths(ctx, worktree, mergeBaseSha)) {
    if (isAgentConfig(change.path)) found.add(`${change.path} (tracked, ${change.status})`);
  }
  if (!baseline) return [...found].sort();
  const now = await agentConfigBaseline(ctx, worktree);
  for (const [path, hash] of Object.entries(now)) {
    if (baseline[path] === undefined) found.add(`${path} (untracked, added)`);
    else if (baseline[path] !== hash) found.add(`${path} (untracked, changed)`);
  }
  for (const path of Object.keys(baseline)) {
    if (now[path] === undefined) found.add(`${path} (untracked, removed)`);
  }
  return [...found].sort();
}
