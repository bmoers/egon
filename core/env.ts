// The environment of everything the core starts that is not the core: profile commands and
// Claude sessions (ADR-002 §2.5, Boris, 01.12.2026). It is built anew, never copied and
// trimmed: a short base, the names the profile lists in `env_pass`, and the core's own values
// that keep GitHub, git hosts, cloud and registry logins of the machine out of reach. Sessions get the
// Claude values on top. The core itself keeps its full environment.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import type { Ctx } from './context.ts';
import { step, UsageError } from './errors.ts';
import type { CompactWindow } from './profile.ts';
import type { Repo } from './repo.ts';
import { stateModes, type StateModes } from './state.ts';

/** Taken from the core's environment as they are. `LC_*` as well. */
export const BASE_VARS = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'TERM', 'TMPDIR'] as const;

/**
 * ssh for git without the user's ssh config, agent or keys: with `UseKeychain`, macOS ssh gets
 * a key's passphrase from the Keychain without any agent (test/live/probes.ts, probe 7).
 */
export const GIT_SSH_COMMAND = 'ssh -F /dev/null -o BatchMode=yes -o IdentityAgent=none -o IdentitiesOnly=yes -o IdentityFile=/dev/null';

/** Directories the core owns for the tools' state; empty before every start. */
export interface IsolatedPlaces {
  /** GH_CONFIG_DIR: `gh` finds no login. */
  readonly ghConfigDir: string;
  /** CLOUDSDK_CONFIG: `gcloud` finds no account. */
  readonly cloudsdkConfigDir: string;
  /**
   * DOCKER_CONFIG: a config.json that names the core's credential helper. Without one, docker
   * detects the machine's helper (desktop, osxkeychain) on PATH and finds its logins.
   */
  readonly dockerConfigDir: string;
  /** AZURE_CONFIG_DIR: `az` finds no account. */
  readonly azureConfigDir: string;
  /** Goes first on PATH: holds docker-credential-egon-none. */
  readonly binDir: string;
}

/** The docker credential helper of the core: it knows no registry, so pulls go anonymous. */
export const DOCKER_HELPER = 'egon-none';
const DOCKER_HELPER_SCRIPT = `#!/bin/sh
# Credential helper of egon: knows no registry, so docker goes on anonymously.
case "$1" in
  get) cat >/dev/null; echo "credentials not found in native keychain"; exit 1 ;;
  list) echo "{}" ;;
  *) cat >/dev/null; echo "egon stores no registry credentials" >&2; exit 1 ;;
esac
`;

/** Author and committer of commits; the global git config is out of reach. */
export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

export interface Isolation {
  readonly places: IsolatedPlaces;
  readonly author: GitIdentity;
  /** The person's ignore patterns (core.excludesFile), the one git setting carried over. */
  readonly excludesFile?: string;
}

/** Values the core sets; `env_pass` may not name them. */
function fixedValues(iso: Isolation): Record<string, string> {
  return {
    GH_CONFIG_DIR: iso.places.ghConfigDir,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND,
    KUBECONFIG: '/dev/null',
    CLOUDSDK_CONFIG: iso.places.cloudsdkConfigDir,
    AWS_CONFIG_FILE: '/dev/null',
    AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
    DOCKER_CONFIG: iso.places.dockerConfigDir,
    AZURE_CONFIG_DIR: iso.places.azureConfigDir,
    // No registry token from ~/.npmrc; private packages get a read-only way of their own.
    NPM_CONFIG_USERCONFIG: '/dev/null',
    GIT_AUTHOR_NAME: iso.author.name,
    GIT_AUTHOR_EMAIL: iso.author.email,
    GIT_COMMITTER_NAME: iso.author.name,
    GIT_COMMITTER_EMAIL: iso.author.email,
    // macOS leaves .DS_Store files in worktrees; the person's ignore file keeps them out of
    // `git add -A` and of what counts as a change. It decides nothing about push or fetch.
    ...(iso.excludesFile ? { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: iso.excludesFile } : {}),
  };
}

const CLAUDE_VALUES = ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY', 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'];

/** Why a name is reserved, and whether the profile may allow it (`env_allow`, ADR-002 §2.5). */
export interface Reservation {
  readonly reason: string;
  /** A cloud or registry name: the person may allow it by name. Never one of GitHub, git and SSH, Claude, or the core's own. */
  readonly allowable: boolean;
}

/**
 * Names that bring a credential or a config with one back, or that the core sets: tokens,
 * agents, askpass, git config through the env, Claude's ways to log in, cloud and registry
 * logins. Tools read some names in either case (npm: npm_config_userconfig), so they are
 * compared in one. `DOCKER_HOST` and `DOCKER_CONTEXT` choose the Docker the core chose for the
 * stage local (ADR-004 §2.2).
 */
export function reservation(name: string): Reservation | undefined {
  const fixed = Object.keys(
    fixedValues({ places: { ghConfigDir: '', cloudsdkConfigDir: '', dockerConfigDir: '', azureConfigDir: '', binDir: '' }, author: { name: '', email: '' } }),
  );
  name = name.toUpperCase();
  const never = (reason: string): Reservation => ({ reason, allowable: false });
  if (fixed.includes(name) || CLAUDE_VALUES.includes(name) || /^EGON_/.test(name) || name === 'DOCKER_HOST' || name === 'DOCKER_CONTEXT') return never('is set by the core');
  if (/^GIT_CONFIG_/.test(name) || /^GIT_(ASKPASS|SSH|SSH_VARIANT|PROXY_COMMAND)$/.test(name)) return never('would bring git config or credentials back');
  if (/^(SSH_AUTH_SOCK|SSH_ASKPASS|GH_|GITHUB_|GH_ENTERPRISE_|GITHUB_ENTERPRISE_)/.test(name)) return never('would bring a GitHub or SSH credential back');
  if (/^(ANTHROPIC_|CLAUDE_)/.test(name)) return never('would change how Claude Code logs in');
  if (/^(AWS_|CLOUDSDK_|GOOGLE_APPLICATION_CREDENTIALS$|KUBECONFIG$|AZURE_)/.test(name)) return { reason: 'would bring a cloud credential back', allowable: true };
  // Bun takes a registry token from BUN_CONFIG_TOKEN, and setup-bun's registries from
  // BUN_AUTH_TOKEN (FR 0022; bun.com/docs and oven-sh/setup-bun, read 2026-12-13).
  if (/^(NPM_CONFIG_|NPM_TOKEN$|NODE_AUTH_TOKEN$|BUN_CONFIG_|BUN_AUTH_TOKEN$|DOCKER_|NETRC$)/.test(name)) return { reason: 'would bring a registry credential back', allowable: true };
  return undefined;
}

/**
 * Names a shell, the loader or a library of the system reads in root's processes. Through the
 * agent's wrapper (ADR-010 §2.13) the kept values reach root's bash, launchctl and sudo before
 * the drop to the agent, and those are not restricted like a set-user-ID program, so none of
 * these is ever kept for it: the shell's, the loader's, libc's locale and catalog paths,
 * CoreFoundation's home, the Objective-C runtime's, and sudo's own.
 */
const STARTUP_READERS = /^(SHELLOPTS|BASHOPTS|PS4|BASH_ENV|ENV|BASH_FUNC_.*|IFS|CDPATH|GLOBIGNORE|POSIXLY_CORRECT|TZ|DYLD_.*|LD_.*|PATH_LOCALE|NLSPATH|CFFIXED_USER_HOME|OBJC_.*|SUDO_.*)$/;

/**
 * Why a profile's name (`env_pass`, `uat_secrets`) cannot be kept for the agent's wrapper, or
 * undefined when it can (ADR-010 §2.13): upper case, digits and `_` only, which leaves out the
 * mixed-case names Apple's libraries read (`Malloc*`, `NS*`, `CF*`), and none a shell or the
 * loader reads.
 */
export function agentKeepProblem(name: string): string | undefined {
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(name)) return 'is not a name of capital letters, digits and single _, which an autonomous agent needs (ADR-010 §2.13)';
  if (STARTUP_READERS.test(name)) return 'is read by a shell, the loader or a library of the system in root\'s processes, and never reaches an autonomous agent (ADR-010 §2.13)';
  return undefined;
}

/**
 * Every name the core puts into an agent's environment, as sudo's `env_keep` for the wrapper
 * (ADR-010 §2.13): the base but the names sudo sets, the core's fixed values, git's own (runAs:
 * LC_ALL, its config by index), the Claude values, the stage's Docker, `EGON_*` and `LC_*` as
 * sudo's wildcards, `BASH_MAX_TIMEOUT_MS` of the stage local (cycle.ts), and the profile's
 * `env_pass` and `uat_secrets` that `agentKeepProblem` lets through. Sorted and without doubles,
 * so install writes the same text for the same profile.
 */
export function agentKeepNames(envPass: readonly string[], uatSecrets: readonly string[]): string[] {
  const fixed = Object.keys(
    fixedValues({ places: { ghConfigDir: '', cloudsdkConfigDir: '', dockerConfigDir: '', azureConfigDir: '', binDir: '' }, author: { name: '', email: '' } }),
  ).filter((n) => !/^GIT_CONFIG_(COUNT|KEY_0|VALUE_0)$/.test(n));
  const own = [
    ...BASE_VARS.filter((n) => n !== 'USER' && n !== 'LOGNAME' && n !== 'SHELL'),
    ...fixed,
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_KEY_*',
    'GIT_CONFIG_VALUE_*',
    ...CLAUDE_VALUES,
    'DOCKER_HOST',
    'BUILDX_CONFIG',
    'BASH_MAX_TIMEOUT_MS',
    'EGON_*',
    'LC_*',
  ];
  const profile = [...envPass, ...uatSecrets].filter((n) => agentKeepProblem(n) === undefined);
  return [...new Set([...own, ...profile])].sort();
}

/**
 * Why `env_pass` or a local env file may not carry a name, or undefined when it may: reserved,
 * and not allowed by name in `env_allow` (ADR-002 §2.5).
 */
export function reservedName(name: string, allow: readonly string[] = []): string | undefined {
  const r = reservation(name);
  if (!r) return undefined;
  if (r.allowable && allow.some((a) => a.toUpperCase() === name.toUpperCase())) return undefined;
  return r.allowable ? `${r.reason}; env_allow may allow it by name` : r.reason;
}

/** Why `env_allow` may not list a name, or undefined when it may. */
export function allowProblem(name: string): string | undefined {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return `'${name}' is not a variable name`;
  const r = reservation(name);
  if (!r) return `${name} is not reserved; it needs no allowance`;
  if (!r.allowable) return `${name} can never be allowed: it ${r.reason}`;
  return undefined;
}

/**
 * What ends a line of a local env file, for the check: `\r\n`, `\n`, a lone `\r`, and U+2028 and
 * U+2029, which a JavaScript regex with the `m` flag (dotenv's) takes as line ends too. With
 * `\n` alone, a file with CRLF passed with every name unseen (security review of FR 0021).
 */
export const ENV_LINE_BREAK = /(\r\n|[\r\n\u2028\u2029])/;

/**
 * A line of a local env file that sets a name: `NAME=value`, `export NAME=value`, and `NAME: value`,
 * which dotenv and Compose read too (code review of FR 0021). Groups: the lead with `export`, the
 * name, the separator with its blanks, the value. Only for a line split at `ENV_LINE_BREAK`.
 */
export const ENV_LINE = /^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_.-]*)(\s*[=:]\s*)(.*)$/;

/** The names a local env file sets, with their lines: only the start of a line counts, never its value. */
export function envFileNames(text: string): { readonly name: string; readonly line: number }[] {
  const names: { name: string; line: number }[] = [];
  // split with the group keeps the breaks at the odd places: the lines are the even ones.
  for (const [i, raw] of text.split(ENV_LINE_BREAK).entries()) {
    if (i % 2 === 1) continue;
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]/.exec(raw);
    if (m?.[1]) names.push({ name: m[1], line: i / 2 + 1 });
  }
  return names;
}

/** What keeps a local env file out of a clone: each reserved name it sets that is not allowed, by its line. */
export function envFileProblems(file: string, text: string, allow: readonly string[]): string[] {
  return envFileNames(text).flatMap(({ name, line }) => {
    const why = reservedName(name, allow);
    return why ? [`${file}:${line}: ${name} ${why}`] : [];
  });
}

/** The environment of a profile command (ADR-004 §2.1). */
export function commandEnv(
  config: Config,
  envPass: readonly string[],
  iso: Isolation,
  extra: Readonly<Record<string, string>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(config.env)) {
    if ((BASE_VARS as readonly string[]).includes(name) || name.startsWith('LC_') || envPass.includes(name)) env[name] = value;
  }
  // The core's values last: neither the machine nor `extra` overrides them.
  const merged = { ...env, ...extra, ...fixedValues(iso) };
  return { ...merged, PATH: `${iso.places.binDir}:${merged['PATH'] ?? ''}` };
}

/** The environment of a Claude session: a profile command's, plus the Claude values. */
export function claudeEnv(
  config: Config,
  envPass: readonly string[],
  iso: Isolation,
  claude: { readonly token: string; readonly configDir: string; readonly compactWindow: CompactWindow },
  extra: Readonly<Record<string, string>>,
): Record<string, string> {
  return {
    ...commandEnv(config, envPass, iso, extra),
    // sessions.compact_window; it wins over every other way to set it, the project's
    // .claude/settings.json included. `auto` leaves it to Claude Code, which changed it without
    // notice in 2.1.334 (profile.ts).
    ...(claude.compactWindow === 'auto' ? {} : { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(claude.compactWindow) }),
    CLAUDE_CODE_OAUTH_TOKEN: claude.token,
    // Claude Code's own directory for the project's sessions (ADR-002 §2.5).
    CLAUDE_CONFIG_DIR: claude.configDir,
    // Neither the owner's memory of the repository nor one the sessions build among themselves.
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    // A session waits for its subagents and commands instead of sending them to the background.
    // With a background task, `claude -p` stays open after its answer and ends each further turn
    // with its own result, the last one without structured_output (live, 2026-12-02).
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
  };
}

/**
 * Creates the directories, empty, before every start: in the run state, or inside a session
 * (whose own `egon exec` starts profile commands) in its clone's git directory, because the
 * session may only read the core's run state (ADR-010 §2.4).
 */
export function prepareIsolatedPlaces(repo: Repo, work = '', home = ''): IsolatedPlaces {
  // Autonomous, the agent reads them and runs docker's helper: they are the run state's.
  const plugins = dockerPluginDirs(home);
  return work !== ''
    ? makeIsolatedPlaces(join(work, '.git', 'egon', 'isolated'), undefined, plugins)
    : makeIsolatedPlaces(join(repo.stateDir, 'isolated'), stateModes(repo), plugins);
}

/**
 * Where docker finds `compose` and `buildx` besides its own folders: in DOCKER_CONFIG, which is
 * egon's, it looks for none of the person's. Docker Desktop links its plugins into
 * ~/.docker/cli-plugins (and, set up as root, /usr/local/lib/docker/cli-plugins), Homebrew
 * into /opt/homebrew/lib/docker/cli-plugins; with Colima, `docker compose` was "unknown
 * command" without the last (live, 2026-12-11). Folders of programs, no login.
 */
export function dockerPluginDirs(home: string): string[] {
  return [...(home === '' ? [] : [join(home, '.docker', 'cli-plugins')]), '/opt/homebrew/lib/docker/cli-plugins', '/usr/local/lib/docker/cli-plugins'];
}

/** The places under `root`, made anew: empty, but for docker's config and helper. */
export function makeIsolatedPlaces(root: string, modes: StateModes = { dir: 0o700, file: 0o600, exec: 0o700 }, dockerPlugins: readonly string[] = []): IsolatedPlaces {
  const dir = (name: string) => join(root, name);
  const places = {
    ghConfigDir: dir('gh'),
    cloudsdkConfigDir: dir('gcloud'),
    dockerConfigDir: dir('docker'),
    azureConfigDir: dir('azure'),
    binDir: dir('bin'),
  };
  mkdirSync(root, { recursive: true, mode: modes.dir });
  for (const path of Object.values(places)) {
    rmSync(path, { recursive: true, force: true });
    mkdirSync(path, { recursive: true, mode: modes.dir });
  }
  const docker = { auths: {}, credsStore: DOCKER_HELPER, ...(dockerPlugins.length > 0 ? { cliPluginsExtraDirs: dockerPlugins } : {}) };
  writeFileSync(join(places.dockerConfigDir, 'config.json'), `${JSON.stringify(docker)}\n`, { mode: modes.file });
  const helper = join(places.binDir, `docker-credential-${DOCKER_HELPER}`);
  writeFileSync(helper, DOCKER_HELPER_SCRIPT);
  chmodSync(helper, modes.exec);
  return places;
}

/**
 * Author and committer: from GIT_AUTHOR_* when the core already set them (a profile command
 * started from inside a session), else user.name and user.email of the main checkout.
 */
export async function gitIdentity(ctx: Ctx, repo: Repo): Promise<GitIdentity> {
  const fromEnv = { name: ctx.config.env['GIT_AUTHOR_NAME'] ?? '', email: ctx.config.env['GIT_AUTHOR_EMAIL'] ?? '' };
  if (fromEnv.name !== '' && fromEnv.email !== '') return fromEnv;
  const name = await ctx.git.userConfig('user.name', repo.main);
  const email = await ctx.git.userConfig('user.email', repo.main);
  if (name === '' || email === '') {
    throw new UsageError('git user.name or user.email is not set for the main checkout; sessions and profile commands need them to commit', {
      where: `In your own terminal, in ${repo.main}:`,
      steps: [step('Set both:', 'git config user.name "<your name>"', 'git config user.email "<your email>"')],
      again: true,
    });
  }
  return { name, email };
}

/** Places and author for one start. */
export async function isolation(ctx: Ctx, repo: Repo): Promise<Isolation> {
  const excludesFile = await ctx.git.userConfig('core.excludesFile', repo.main, 'path');
  return { places: prepareIsolatedPlaces(repo, ctx.config.work, ctx.config.env['HOME'] ?? ''), author: await gitIdentity(ctx, repo), ...(excludesFile ? { excludesFile } : {}) };
}
