// Who runs what is not the core's own (ADR-010 §2.1, §2.5): sessions and profile commands, the
// agent. In attended operation that is the core's own user; in autonomous operation the
// project's agent user, through sudo, with clones of its own under /var/egon/<project>/work.
// Inside a session the process already is the agent, so nothing goes through sudo there.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Ctx } from './context.ts';
import { Failure, step, UsageError } from './errors.ts';
import { agentKeepNames, agentKeepProblem } from './env.ts';
import { loadLocal, LOCAL_PATH, type LocalSettings } from './local.ts';
import type { Repo } from './repo.ts';
import { sessionConfigDir } from './sessions.ts';
import { describeEnd, type AsUser, type RunResult } from './wrap/proc.ts';

export interface Agent {
  /** The agent's own user (autonomous); undefined: the process's own user runs it. */
  readonly user?: string;
  /** The folder of the agent's clones (work.ts). */
  readonly workDir: string;
  /** The agent's home (autonomous): HOME, TMPDIR below it, its Claude configuration. */
  readonly home?: string;
  /** CLAUDE_CONFIG_DIR of the sessions (ADR-002 §2.5); empty inside a session. */
  readonly claudeConfigDir: string;
  readonly sudo: string;
  /**
   * The wrapper that runs the agent's commands in its own launchd domain (autonomous, ADR-010
   * §2.13), where `egon host install` made it; without it they run in the core's domain, where
   * no browser starts.
   */
  readonly exec?: string;
  /** The project's Docker daemon in egon's VM (autonomous, ADR-010 §2.12), as DOCKER_HOST. */
  readonly dockerHost?: string;
}

/** The folders and users of one autonomous project, as `egon host install` makes them. */
export interface HostLayout {
  readonly project: string;
  /** `<hostRoot>/<project>`: root and the project's group, mode 0750. */
  readonly root: string;
  /** The core's repository. */
  readonly repo: string;
  /** The agent's clones. */
  readonly work: string;
  readonly secrets: string;
  readonly logs: string;
  readonly coreHome: string;
  readonly agentHome: string;
  readonly coreUser: string;
  readonly agentUser: string;
  /** The socket of the project's Docker daemon in egon's VM (ADR-010 §2.12), where it has one. */
  readonly dockerSocket: string;
}

/** The folder of egon's Docker VM on the Mac, one for all projects (ADR-010 §2.12). */
export function vmRoot(hostRoot: string): string {
  return join(hostRoot, '_vm');
}

/** Derived from the repository, lower case, at most 20 characters (ADR-010 §2.1). */
const PROJECT = /^[a-z0-9][a-z0-9-]{0,19}$/;

export function hostLayout(hostRoot: string, project: string): HostLayout {
  if (!PROJECT.test(project)) throw new Failure(`not a project name: ${JSON.stringify(project)}`);
  const root = join(hostRoot, project);
  return {
    project,
    root,
    repo: join(root, 'repo'),
    work: join(root, 'work'),
    secrets: join(root, 'secrets'),
    logs: join(root, 'logs'),
    coreHome: join(root, 'home', 'core'),
    agentHome: join(root, 'home', 'agent'),
    coreUser: `_egon_${project}`,
    agentUser: `_egon_${project}_agent`,
    dockerSocket: join(vmRoot(hostRoot), 'sock', project, 'docker.sock'),
  };
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The project whose repository `main` is (`<hostRoot>/<project>/repo`); undefined elsewhere. */
export function hostProject(main: string, hostRoot: string): string | undefined {
  const parts = relative(real(hostRoot), real(main)).split('/');
  const project = parts[0] ?? '';
  return parts.length === 2 && parts[1] === 'repo' && PROJECT.test(project) ? project : undefined;
}

/** The agent of this repository on this machine. */
export function agentOf(ctx: Ctx, repo: Repo, local: LocalSettings = loadLocal(repo).settings): Agent {
  const sudo = ctx.config.bins.sudo;
  // Inside a session the process is the agent already, in its own clone.
  if (ctx.config.work !== '') return { workDir: dirname(ctx.config.work), claudeConfigDir: '', sudo };
  if (local.operation === 'attended') {
    return { workDir: join(repo.main, '.egon', 'work'), claudeConfigDir: sessionConfigDir(repo), sudo };
  }
  const project = hostProject(repo.main, ctx.config.hostRoot);
  if (!project) {
    throw new UsageError(`operation: autonomous needs the repository at ${ctx.config.hostRoot}/<project>/repo; this one is at ${repo.main}`, {
      steps: [
        step(`Set this checkout back to attended, in ${LOCAL_PATH}:`, 'operation: attended'),
        step('To run the repository autonomously, set up its project; it lists what it would make first:', 'egon host install'),
      ],
    });
  }
  const host = hostLayout(ctx.config.hostRoot, project);
  const exec = agentExecPath(ctx.config.hostRoot, project);
  return {
    user: host.agentUser,
    workDir: host.work,
    home: host.agentHome,
    claudeConfigDir: join(host.agentHome, 'claude'),
    sudo,
    ...(existsSync(exec) ? { exec } : {}),
    dockerHost: `unix://${host.dockerSocket}`,
  };
}

/** The agent's wrapper of a project (ADR-010 §2.13): root's, beside the shortcut the daemon starts. */
export function agentExecPath(hostRoot: string, project: string): string {
  return join(hostRoot, project, 'bin', 'agent-exec');
}

/** RunOptions for a process of the agent's: through sudo when it has a user of its own. */
export function asAgent(agent: Agent): { asUser?: AsUser } {
  return agent.user ? { asUser: { user: agent.user, sudo: agent.sudo, ...(agent.exec ? { exec: agent.exec } : {}) } } : {};
}

/**
 * The environment of a process of the agent's: HOME and TMPDIR its own, because macOS's sudo
 * keeps the caller's HOME; sudo sets USER, LOGNAME and SHELL (ADR-010 §2.5). buildx keeps its
 * state in $DOCKER_CONFIG/buildx, which is the core's and only readable for the agent: its own
 * BUILDX_CONFIG in its home (live on the Mac mini, 2026-12-12: `compose up --build` failed with
 * "mkdir …/buildx: permission denied"). Unchanged when the process's own user runs it.
 */
export function agentEnv(agent: Agent, env: Readonly<Record<string, string>>): Record<string, string> {
  if (!agent.user || !agent.home) return { ...env };
  const { USER: _user, LOGNAME: _logname, SHELL: _shell, ...rest } = env;
  return { ...rest, HOME: agent.home, TMPDIR: join(agent.home, 'tmp'), BUILDX_CONFIG: join(agent.home, 'buildx') };
}

/** git as the agent, in one of its clones (Git.runAs). */
export function agentGit(ctx: Ctx, agent: Agent, cwd: string, args: readonly string[]): Promise<RunResult> {
  return ctx.git.runAs(args, { cwd, ...(agent.home ? { env: { HOME: agent.home } } : {}), ...asAgent(agent) });
}

/** agentGit that fails on a non-zero exit and returns stdout without the final newline. */
export async function agentGitOut(ctx: Ctx, agent: Agent, cwd: string, args: readonly string[]): Promise<string> {
  const r = await agentGit(ctx, agent, cwd, args);
  if (r.code !== 0) throw new Failure(`git ${args.join(' ')} in ${cwd}: ${describeEnd(r)}: ${r.stderr.trim()}`);
  return r.stdout.endsWith('\n') ? r.stdout.slice(0, -1) : r.stdout;
}

/**
 * A fixed command of the core's as the agent; values go in the environment, never in the script.
 * `sudoOnly`: through the first rule (`sudo -u`), never the wrapper, for what needs no domain
 * (ADR-010 §2.13): the sweep keeps working where the wrapper does not.
 */
function asAgentShell(ctx: Ctx, agent: Agent, script: string, env: Readonly<Record<string, string>> = {}, sudoOnly = false): Promise<RunResult> {
  const as = sudoOnly ? asAgent({ ...agent, exec: undefined }) : asAgent(agent);
  return ctx.runShell(script, { cwd: '/', env: { PATH: '/usr/bin:/bin', ...env }, timeoutMs: 60_000, ...as });
}

/**
 * Copies a file into a clone of the agent's, as the agent (FR 0021): from a file it may read (the
 * person's own, attended; one of the project's group, autonomous) to a path below `clone`, with
 * mode 0600. A link on the way below the clone is refused, and a link at the target is removed,
 * never followed: the core never writes through a link a session left.
 */
export async function copyToAgent(ctx: Ctx, agent: Agent, from: string, clone: string, to: string): Promise<void> {
  belowWorkDir(agent, to);
  const rel = relative(clone, to);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Failure(`${to} is not in ${clone}`);
  // Each folder on the way is looked at before the next is made: `mkdir -p` would follow a link
  // the session left and make folders past it (code review of FR 0021).
  const script = [
    'set -euf',
    'cd -P -- "$EGON_CLONE"',
    'dir=.',
    'parent=$(/usr/bin/dirname -- "$EGON_REL")',
    'if [ "$parent" != . ]; then',
    '  IFS=/',
    '  for part in $parent; do',
    '    dir=$dir/$part',
    '    if [ -L "$dir" ]; then echo "a link on the way to $EGON_REL" >&2; exit 3; fi',
    '    [ -d "$dir" ] || /bin/mkdir -- "$dir"',
    '  done',
    '  unset IFS',
    'fi',
    '/bin/rm -f -- "$EGON_REL"',
    'umask 077',
    'exec /bin/cp -- "$EGON_FROM" "$EGON_REL"',
  ].join('\n');
  const r = await asAgentShell(ctx, agent, script, { EGON_FROM: from, EGON_CLONE: clone, EGON_REL: rel });
  if (r.code !== 0) throw new Failure(`copying ${from} into ${to}: ${describeEnd(r)}: ${r.stderr.trim()}`);
}

/** The launchd domain the agent's commands run in (ADR-010 §2.13): `Background` through its wrapper, `System` without. */
export async function agentDomain(ctx: Ctx, agent: Agent): Promise<string> {
  const r = await asAgentShell(ctx, agent, 'exec /bin/launchctl managername');
  if (r.code !== 0) throw new Failure(`launchctl managername as ${agent.user ?? 'the agent'}: ${describeEnd(r)}: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

/** The names the agent's wrapper keeps, from its line `keep='…'`; undefined without one. */
export function agentExecKeep(text: string): string[] | undefined {
  const m = /^keep='([A-Z0-9_* ]*)'$/m.exec(text);
  return m ? (m[1] ?? '').split(' ').filter((n) => n !== '') : undefined;
}

/** Whether an entry of the wrapper's list keeps `name`: itself, or a wildcard `X_*` before it, as its `case` matches. */
export function keptBy(keep: readonly string[], name: string): boolean {
  return keep.some((k) => k === name || (k.endsWith('*') && !name.endsWith('*') && name.startsWith(k.slice(0, -1))));
}

/**
 * Why the agent's wrapper cannot take this release's and this profile's commands (ADR-010
 * §2.13), or undefined when it can or there is none: a profile name root must not see (`name`:
 * the profile is the fix), or a name the wrapper does not keep (`keep`: install is), which it
 * would refuse with every command. The wrapper's `keep` is what install wrote into sudo's
 * `env_keep` too; with it, `keep` is the list read.
 */
export function agentExecGap(
  agent: Agent,
  envPass: readonly string[],
  uatSecrets: readonly string[],
): { readonly kind: 'name' | 'keep'; readonly line: string; readonly keep?: readonly string[] } | undefined {
  if (!agent.exec) return undefined;
  const bad = [...envPass, ...uatSecrets].flatMap((n) => {
    const why = agentKeepProblem(n);
    return why ? [`${n} ${why}`] : [];
  });
  if (bad.length > 0) return { kind: 'name', line: bad.join('; ') };
  let keep: string[];
  try {
    keep = agentExecKeep(readFileSync(agent.exec, 'utf8')) ?? [];
  } catch (error) {
    return { kind: 'keep', line: `${agent.exec} cannot be read: ${(error as Error).message}` };
  }
  const missing = agentKeepNames(envPass, uatSecrets).filter((n) => !keptBy(keep, n));
  return missing.length > 0
    ? { kind: 'keep', line: `the agent's wrapper ${agent.exec} keeps no ${missing.join(', ')}, which this egon and the profile pass to ${agent.user ?? 'the agent'}`, keep }
    : undefined;
}

/** The wrapper's list, for doctor's line; empty when it cannot be read. */
export function agentExecKeepOf(agent: Agent): readonly string[] {
  try {
    return agent.exec ? (agentExecKeep(readFileSync(agent.exec, 'utf8')) ?? []) : [];
  } catch {
    return [];
  }
}

/** `test <flag> <path>` as the agent: exit 0 when it can; how doctor proves what the agent may. */
export function agentProbe(ctx: Ctx, agent: Agent, flag: '-r' | '-w', path: string): Promise<RunResult> {
  return asAgentShell(ctx, agent, `exec /bin/test ${flag} "$EGON_PATH"`, { EGON_PATH: path });
}

/**
 * Ends every process of the agent's (ADR-010 §2.5): after each session and profile command,
 * and before a run starts. Only for a user of its own: for the core's user, `kill -1` would end
 * the person's own processes, so without one it never runs.
 */
export async function sweep(ctx: Ctx, agent: Agent): Promise<void> {
  if (!agent.user) return;
  // kill ends itself too: exit 137 in a shell, or sudo ends by the same signal.
  const r = await asAgentShell(ctx, agent, 'exec /bin/kill -KILL -1', {}, true);
  if (r.signal !== 'SIGKILL' && r.code !== 137 && r.code !== 0) throw new Failure(`ending the processes of ${agent.user}: ${describeEnd(r)}: ${r.stderr.trim()}`);
}

/** What the agent needs before sessions start: its clones' folder, its Claude configuration, its TMPDIR. */
export async function prepareAgent(ctx: Ctx, agent: Agent): Promise<void> {
  if (!agent.user || !agent.home) {
    mkdirSync(agent.workDir, { recursive: true });
    mkdirSync(agent.claudeConfigDir, { recursive: true });
    return;
  }
  await sweep(ctx, agent);
  // The work folder is `egon host install`'s; the agent makes what lies in its own home.
  const r = await asAgentShell(ctx, agent, '/bin/test -d "$EGON_WORKDIR" -a -w "$EGON_WORKDIR" && /bin/mkdir -p -m 700 -- "$EGON_CLAUDE" "$EGON_TMP"', {
    EGON_WORKDIR: agent.workDir,
    EGON_CLAUDE: agent.claudeConfigDir,
    EGON_TMP: join(agent.home, 'tmp'),
  });
  if (r.code !== 0) {
    throw new Failure(`${agent.user} cannot write ${agent.workDir} or make its folders in ${agent.home} (${describeEnd(r)}): ${r.stderr.trim()}; ADR-010 §2.2 and §2.5 name what it needs`);
  }
}

/** `path` lies below the agent's work folder, at any depth; otherwise no folder of the agent's. */
function belowWorkDir(agent: Agent, path: string): void {
  const inside = relative(resolve(agent.workDir), resolve(path));
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside)) throw new Failure(`${path} is not a folder of the agent's below ${agent.workDir}`);
}

/**
 * The first link on the way from the work folder down to `path`, `path` included; undefined
 * when there is none, also where the way ends before `path` (nothing there, or a file). For the
 * core's own user, attended: a session may lay a link in its clone that the core would follow
 * (review, 2026-12-12). Through sudo the agent's own rights hold, and links lead nowhere new.
 */
function linkOnTheWay(agent: Agent, path: string): string | undefined {
  let at = resolve(agent.workDir);
  for (const part of relative(at, resolve(path)).split(sep).filter((p) => p !== '')) {
    at = join(at, part);
    let entry;
    try {
      entry = lstatSync(at);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
      throw error;
    }
    if (entry.isSymbolicLink()) return at;
  }
  return undefined;
}

/**
 * Makes `path` an empty folder, as the agent: what lay there goes, a link at `path` included
 * (never its target), and a link above it is refused. For a folder only the agent writes, such
 * as EGON_SHOTS in its clone (ADR-004 §2.8).
 */
export async function emptyAgentFolder(ctx: Ctx, agent: Agent, path: string): Promise<void> {
  belowWorkDir(agent, path);
  if (!agent.user) {
    const link = linkOnTheWay(agent, dirname(path));
    if (link) throw new Failure(`${link} is a link: ${path} is in the clone's own folders or nowhere; a person needs to look at it`);
    rmSync(path, { recursive: true, force: true });
    mkdirSync(path, { recursive: true });
    return;
  }
  const r = await asAgentShell(ctx, agent, '/bin/rm -rf -- "$EGON_PATH" && exec /bin/mkdir -p -- "$EGON_PATH"', { EGON_PATH: path });
  if (r.code !== 0) throw new Failure(`making ${path} empty as ${agent.user}: ${describeEnd(r)}: ${r.stderr.trim()}`);
}

/**
 * The names of the plain files in a folder of the agent's, read as the agent: no link is
 * followed, not even `path` itself, and no file is opened. Empty when there is no such folder.
 * What it returns is the agent's word: good for asking whether a file is there, nothing more.
 */
export async function agentFileNames(ctx: Ctx, agent: Agent, path: string): Promise<Set<string>> {
  belowWorkDir(agent, path);
  if (!agent.user) {
    // No folder, a file on the way or a link: no image is there.
    if (linkOnTheWay(agent, path) || !isFolder(path)) return new Set();
    return new Set(readdirSync(path, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name));
  }
  // find without -L follows no link, a link given as the starting point included.
  const r = await asAgentShell(ctx, agent, '/bin/test -d "$EGON_PATH" -a ! -L "$EGON_PATH" || exit 0\nexec /usr/bin/find "$EGON_PATH" -mindepth 1 -maxdepth 1 -type f -print0', { EGON_PATH: path });
  if (r.code !== 0) throw new Failure(`listing ${path} as ${agent.user}: ${describeEnd(r)}: ${r.stderr.trim()}`);
  return new Set(r.stdout.split('\0').filter((p) => p !== '').map((p) => basename(p)));
}

function isFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw error;
  }
}

/** Removes a folder of the agent's below its work folder, as the agent. */
export async function removeAgentFolder(ctx: Ctx, agent: Agent, path: string): Promise<void> {
  const inside = relative(resolve(agent.workDir), resolve(path));
  if (inside === '' || inside.startsWith('..') || inside.includes('/')) throw new Failure(`${path} is not a folder of the agent's in ${agent.workDir}; not removed`);
  if (!agent.user) {
    rmSync(path, { recursive: true, force: true });
    return;
  }
  const r = await asAgentShell(ctx, agent, 'exec /bin/rm -rf -- "$EGON_PATH"', { EGON_PATH: path });
  if (r.code !== 0 || existsSync(path)) throw new Failure(`removing ${path} as ${agent.user}: ${describeEnd(r)}: ${r.stderr.trim()}`);
}
