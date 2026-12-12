// The project's local env files (ADR-004 §2.2, FR 0021): a clone has no `.env`, which git
// ignores, so the core copies the files `local_env` names into every clone it prepares, before a
// session, `setup` and the cycle. Attended from the person's checkout, anew each time;
// autonomous from `<root>/env/`, where `egon host env` puts them. They hold development values
// sessions may read (Boris, 2026-12-12); a file git would not ignore, or one with a reserved name
// the profile does not allow, never reaches a clone.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agentGit, copyToAgent, type Agent } from './agent.ts';
import type { Ctx } from './context.ts';
import { ENV_LINE, ENV_LINE_BREAK, envFileProblems } from './env.ts';
import { Failure } from './errors.ts';
import type { Profile } from './profile.ts';
import type { Repo } from './repo.ts';

/** Where the core takes a local env file from: the person's checkout, or the core's copy autonomous. */
export function localEnvSource(repo: Repo, agent: Agent, file: string): string {
  return agent.user ? join(envDir(agent), file) : join(repo.main, file);
}

/** `<root>/env/` of an autonomous project, beside the agent's clones in `<root>/work`. */
export function envDir(agent: Pick<Agent, 'workDir'>): string {
  return join(dirname(agent.workDir), 'env');
}

/** Reads a local env file at its source and says what keeps it out of a clone, or its text. */
export function readLocalEnv(repo: Repo, agent: Agent, profile: Pick<Profile, 'envAllow'>, file: string): { text: string } | { problem: string } {
  const from = localEnvSource(repo, agent, file);
  let text: string;
  try {
    text = readFileSync(from, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') return { problem: `local_env names ${file}, and ${from} cannot be read (${code ?? (error as Error).message})` };
    return { problem: agent.user ? `local_env names ${file}, which is not in ${envDir(agent)}; egon host env puts it there` : `local_env names ${file}, which is not in ${repo.main}` };
  }
  const problems = envFileProblems(file, text, profile.envAllow);
  return problems.length > 0 ? { problem: `${problems.join('; ')} (FR 0021)` } : { text };
}

/**
 * What `egon host env` stores of a local env file (FR 0021): the text, where each line of a name
 * the profile allows whose value is an absolute path (or `~/…`) to a file points to
 * `<env>/files/<NAME>` instead, and the files to copy there. Quotes around the value are taken off.
 */
export function hostEnvPlan(text: string, allow: readonly string[], home: string, env: string, isFile: (path: string) => boolean): { text: string; keys: { name: string; from: string }[] } {
  const allowed = (name: string) => allow.some((a) => a.toUpperCase() === name.toUpperCase());
  const keys: { name: string; from: string }[] = [];
  // Each line on its own, its break kept as it was (the odd places of the split).
  const lines = text.split(ENV_LINE_BREAK).map((line, i) => {
    if (i % 2 === 1) return line;
    const m = ENV_LINE.exec(line);
    if (!m || !allowed(m[2] ?? '')) return line;
    const raw = (m[4] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
    const path = raw.startsWith('~/') && home !== '' ? join(home, raw.slice(2)) : raw;
    if (!path.startsWith('/') || !isFile(path)) return line;
    const name = m[2] ?? '';
    keys.push({ name, from: path });
    return `${m[1]}${name}${m[3]}${join(env, 'files', name)}`;
  });
  return { text: lines.join(''), keys };
}

/** The first problem of the profile's local env files at their source, for the run to refuse with. */
export function localEnvProblem(repo: Repo, agent: Agent, profile: Pick<Profile, 'envAllow' | 'localEnv'>): string | undefined {
  for (const file of profile.localEnv) {
    const read = readLocalEnv(repo, agent, profile, file);
    if ('problem' in read) return read.problem;
  }
  return undefined;
}

/**
 * The first local env file git would not ignore in the clone: a copy could land in a commit, and
 * from there in a push. Read as the agent, as its sessions' git sees the clone.
 */
export async function ignoreProblem(ctx: Ctx, agent: Agent, profile: Pick<Profile, 'localEnv'>, clone: string): Promise<string | undefined> {
  for (const file of profile.localEnv) {
    const ignored = await agentGit(ctx, agent, clone, ['check-ignore', '--quiet', '--', file]);
    if (ignored.code === 1) return `${file} is not ignored by git in ${clone}: a copy could land in a commit; add it to .gitignore through a pull request`;
    if (ignored.code !== 0) throw new Failure(`git check-ignore ${file} in ${clone}: ${ignored.stderr.trim()}`);
  }
  return undefined;
}

/** Copies every file of `local_env` into the clone, as the agent; a problem refuses the whole run step. */
export async function placeLocalEnv(ctx: Ctx, repo: Repo, agent: Agent, profile: Pick<Profile, 'envAllow' | 'localEnv'>, clone: string): Promise<void> {
  const reads = profile.localEnv.map((file) => ({ file, read: readLocalEnv(repo, agent, profile, file) }));
  for (const { read } of reads) if ('problem' in read) throw new Failure(read.problem);
  const ignore = await ignoreProblem(ctx, agent, profile, clone);
  if (ignore) throw new Failure(ignore);
  for (const { file } of reads) await copyToAgent(ctx, agent, localEnvSource(repo, agent, file), clone, join(clone, file));
}
