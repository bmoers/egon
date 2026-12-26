// Throwaway repositories: a bare `origin` and a clone with one commit on `main`.
import type { TestContext } from 'node:test';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Git } from '../../core/wrap/git.ts';
import { gitEnv, tempDir } from './ctx.ts';

export interface TestRepo {
  readonly root: string;
  readonly origin: string;
  readonly work: string;
  readonly env: Record<string, string>;
  readonly git: Git;
  /** Writes files (path → content) into the clone. */
  write(files: Record<string, string>): void;
  /** Stages everything and commits in the clone; returns the new sha. */
  commit(message: string): Promise<string>;
  /** Pushes `main` to origin. */
  push(): Promise<void>;
}

export interface RepoOptions {
  /** Where the clone lies below the root (default `work`); `host/o-r/repo` for autonomous operation. */
  readonly at?: string;
}

export async function makeRepo(t: TestContext, options: RepoOptions = {}): Promise<TestRepo> {
  const root = tempDir(t);
  const env = gitEnv(root);
  const git = new Git('git', env);
  const origin = join(root, 'origin.git');
  const work = join(root, options.at ?? 'work');
  await git.out(['init', '--bare', '--quiet', origin], { cwd: root });
  await git.out(['clone', '--quiet', origin, work], { cwd: root });

  const repo: TestRepo = {
    root,
    origin,
    work,
    env,
    git,
    write(files) {
      for (const [path, content] of Object.entries(files)) {
        const full = join(work, path);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
      }
    },
    async commit(message) {
      await git.out(['add', '--all'], { cwd: work });
      await git.out(['commit', '--quiet', '--allow-empty', '-m', message], { cwd: work });
      return git.out(['rev-parse', 'HEAD'], { cwd: work });
    },
    async push() {
      await git.out(['push', '--quiet', 'origin', 'main'], { cwd: work });
    },
  };

  repo.write({ 'README.md': '# test\n' });
  await repo.commit('chore: initial commit');
  await repo.push();
  return repo;
}

/** Takes origin away, so every fetch and push fails, until the returned function brings it back. */
export function originAway(repo: Pick<TestRepo, 'origin'>): () => void {
  const away = `${repo.origin}.away`;
  renameSync(repo.origin, away);
  return () => renameSync(away, repo.origin);
}
