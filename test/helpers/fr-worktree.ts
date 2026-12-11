// A repository with a profile and one FR in ready/, and the FR's worktree on fr/<id> as the
// core lays it out (.egon/worktrees/<id>), optionally with run state.
import type { TestContext } from 'node:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Ctx } from '../../core/context.ts';
import { openFr, type FrContext } from '../../core/frctx.ts';
import { locateRepo, type Repo } from '../../core/repo.ts';
import { initialFrState, saveProfileSnapshot, writeFrState, type AgentConfigBaseline } from '../../core/state.ts';
import { prepareWork } from '../../core/work.ts';
import type { Fetch } from '../../core/wrap/http.ts';
import { testCtx } from './ctx.ts';
import { frText, profileText } from './fr.ts';
import { makeRepo, type TestRepo } from './repo.ts';

export const FR_PATH = 'docs/features/ready/0001-a-small-feature.md';
export const DONE_PATH = 'docs/features/done/0001-a-small-feature.md';

export interface FrWorktree {
  readonly repo: TestRepo;
  readonly r: Repo;
  readonly ctx: Ctx & { captured: { stdout: string[]; stderr: string[] } };
  readonly worktree: string;
  /** Writes files into the worktree. */
  write(files: Record<string, string>): void;
  /** Stages everything in the worktree and commits; returns the sha. */
  commit(message: string): Promise<string>;
  open(): Promise<FrContext>;
  /**
   * A Ctx as a session has it (ADR-010 §2.4): in the FR's clone, which the core prepares first,
   * with EGON_SESSION, EGON_STATE and EGON_WORK. Returns it with the clone's path. `http`: the
   * fetch the session's HTTP calls get (a test instance on 127.0.0.1).
   */
  session(env?: Record<string, string>, http?: Fetch): Promise<{ ctx: ReturnType<typeof testCtx>; work: string }>;
}

export interface FrWorktreeOptions {
  readonly profile?: string;
  readonly fr?: string;
  /** Further files on the base, path → text (the specs of ADR-011, say). */
  readonly files?: Record<string, string>;
  /** Write run state (with a profile snapshot), as `run` does after reserving. */
  readonly state?: boolean;
  readonly baseline?: AgentConfigBaseline;
  readonly env?: Record<string, string>;
}

export async function makeFrWorktree(t: TestContext, options: FrWorktreeOptions = {}): Promise<FrWorktree> {
  const repo = await makeRepo(t);
  const profile = options.profile ?? profileText('commands:\n  verify: test -f src/a.ts');
  repo.write({ '.claude/egon.md': profile, [FR_PATH]: options.fr ?? frText(), ...options.files });
  await repo.commit('docs: profile and FR 0001');
  await repo.push();
  appendFileSync(join(repo.work, '.git', 'info', 'exclude'), '.egon/\n');

  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, ...options.env } });
  const r = await locateRepo(ctx);
  const worktree = join(r.worktreesDir, '0001');
  await repo.git.out(['fetch', '--quiet', 'origin'], { cwd: repo.work });
  await repo.git.out(['worktree', 'add', '--quiet', '-b', 'fr/0001', worktree, 'origin/main'], { cwd: repo.work });

  if (options.state) {
    const baseSha = await repo.git.out(['rev-parse', 'origin/main'], { cwd: repo.work });
    saveProfileSnapshot(r, '0001', Buffer.from(profile));
    writeFrState(
      r,
      initialFrState({
        id: '0001',
        base: 'main',
        baseSha,
        worktree,
        startedAt: '2026-12-01T09:00:00.000Z',
        ...(options.baseline ? { agentConfigBaseline: options.baseline } : {}),
      }),
    );
  }

  return {
    repo,
    r,
    ctx,
    worktree,
    write(files) {
      for (const [path, content] of Object.entries(files)) {
        const full = join(worktree, path);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
      }
    },
    async commit(message) {
      await repo.git.out(['add', '--all'], { cwd: worktree });
      await repo.git.out(['commit', '--quiet', '--allow-empty', '-m', message], { cwd: worktree });
      return repo.git.out(['rev-parse', 'HEAD'], { cwd: worktree });
    },
    open: () => openFr(ctx, '0001', r),
    async session(env = {}, http) {
      const frc = await openFr(ctx, '0001', r);
      await prepareWork(ctx, frc);
      const session = testCtx({
        cwd: frc.work,
        env: { ...repo.env, ...options.env, EGON_SESSION: 'build', EGON_FR: '0001', EGON_STATE: r.stateDir, EGON_WORK: frc.work, EGON_BASE: 'main', ...env },
        ...(http ? { http } : {}),
      });
      return { ctx: session, work: frc.work };
    },
  };
}
