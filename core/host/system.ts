// What `egon host` asks of macOS (ADR-010 §2.2): the directory service (dscl), launchd, sudo's
// files, owners and the process table. Every call goes through one Runner, so tests stub the
// system and lay the folders out in a directory of their own. Run as root, by a person.
import { closeSync, existsSync, fchmodSync, openSync, readdirSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { hostLayout, type HostLayout } from '../agent.ts';
import type { Ctx } from '../context.ts';
import { Failure, UsageError } from '../errors.ts';
import { describeEnd, run as defaultRun, type RunResult, type Runner } from '../wrap/proc.ts';

/** Where the system keeps what `install` writes; tests point them into a directory of their own. */
export interface HostSystem {
  readonly runner: Runner;
  readonly launchDaemons: string;
  readonly sudoersDir: string;
  /** The people's homes (§2.7). */
  readonly usersDir: string;
  /** The PATH of the daemon and of both users: Homebrew first, never a person's home (§2.7). */
  readonly path: string;
  /** The user this process runs as; 0 for root. */
  readonly uid: () => number;
  /** Whom sudo's files must belong to: root, 0; tests their own user. */
  readonly rootUid: number;
}

export const HOMEBREW_PATH = '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin';

/**
 * How a person starts egon host in their own terminal: the shortcut egon, which runs install,
 * absent, do and secret through sudo itself, with Homebrew's node first (templates/egon-shim,
 * ADR-010 §2.7).
 */
export const EGON_HOST = 'egon host';

export function defaultSystem(): HostSystem {
  return {
    runner: defaultRun,
    launchDaemons: '/Library/LaunchDaemons',
    sudoersDir: '/etc/sudoers.d',
    usersDir: '/Users',
    path: HOMEBREW_PATH,
    uid: () => process.getuid?.() ?? -1,
    rootUid: 0,
  };
}

/** Everything of one project, with the files the system keeps for it. */
export interface Project extends HostLayout {
  /** `<owner>/<name>` on GitHub: the marker says it. */
  readonly repoName: string;
  readonly group: string;
  readonly label: string;
  readonly plist: string;
  readonly sudoers: string;
}

/** The label of a project's LaunchDaemon. */
export function daemonLabel(name: string): string {
  return `works.egon.${name}`;
}

export function project(ctx: Ctx, sys: HostSystem, name: string, repoName: string): Project {
  const host = hostLayout(ctx.config.hostRoot, name);
  const label = daemonLabel(name);
  return { ...host, repoName, group: host.coreUser, label, plist: join(sys.launchDaemons, `${label}.plist`), sudoers: join(sys.sudoersDir, `egon-${name}`) };
}

/** The directory service's marker of an account of egon's (ADR-010 §2.2). */
export function marker(repoName: string, role: 'core' | 'agent' | 'group'): string {
  return `egon:${repoName}:${role}`;
}

const MARKED = /^egon:([A-Za-z0-9-]+\/[A-Za-z0-9._-]+):(core|agent|group)$/;

export interface Marked {
  readonly name: string;
  readonly repoName: string;
  readonly role: 'core' | 'agent' | 'group';
}

/** Runs a system tool; a Failure when it does not end with 0. */
export async function sh(sys: HostSystem, command: string, args: readonly string[], options: { input?: string; env?: Record<string, string> } = {}): Promise<string> {
  const r = await sys.runner(command, args, { env: { PATH: sys.path, ...options.env }, timeoutMs: 300_000, ...(options.input === undefined ? {} : { input: options.input }) });
  if (r.code !== 0) throw new Failure(`${command} ${args.join(' ')}: ${describeEnd(r)}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
  return r.stdout;
}

export function shRun(sys: HostSystem, command: string, args: readonly string[]): Promise<RunResult> {
  return sys.runner(command, args, { env: { PATH: sys.path }, timeoutMs: 300_000 });
}

/** `dscl . -list /<kind> <key>`: name and value, one per line. */
async function list(sys: HostSystem, kind: 'Users' | 'Groups', key: string): Promise<[string, string][]> {
  const out = await sh(sys, 'dscl', ['.', '-list', `/${kind}`, key]);
  return out
    .split('\n')
    .map((line) => /^(\S+)\s+(.*)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => [m[1] ?? '', (m[2] ?? '').trim()]);
}

/** Every account of egon's on this Mac, by its marker; nothing else is ever touched. */
export async function markedAccounts(sys: HostSystem): Promise<Marked[]> {
  const found: Marked[] = [];
  for (const kind of ['Users', 'Groups'] as const) {
    for (const [name, comment] of await list(sys, kind, 'Comment')) {
      const m = MARKED.exec(comment);
      if (m?.[1] && m[2] && (kind === 'Groups') === (m[2] === 'group')) found.push({ name, repoName: m[1], role: m[2] as Marked['role'] });
    }
  }
  return found;
}

/** Every name and ID in use, users and groups together. */
export async function accounts(sys: HostSystem): Promise<{ users: Set<string>; groups: Set<string>; ids: Set<number> }> {
  const users = await list(sys, 'Users', 'UniqueID');
  const groups = await list(sys, 'Groups', 'PrimaryGroupID');
  return {
    users: new Set(users.map(([n]) => n)),
    groups: new Set(groups.map(([n]) => n)),
    ids: new Set([...users, ...groups].map(([, id]) => Number(id)).filter((n) => Number.isInteger(n))),
  };
}

/** The first two numbers from 450 to 499 that no user and no group has (§2.2). */
export function freeIds(used: ReadonlySet<number>): [number, number] | undefined {
  const free: number[] = [];
  for (let n = 450; n <= 499 && free.length < 2; n += 1) if (!used.has(n)) free.push(n);
  return free.length === 2 ? [free[0] as number, free[1] as number] : undefined;
}

export async function createGroup(sys: HostSystem, p: Project, gid: number): Promise<void> {
  const g = `/Groups/${p.group}`;
  await sh(sys, 'dscl', ['.', '-create', g]);
  for (const [key, value] of [['Comment', marker(p.repoName, 'group')], ['PrimaryGroupID', String(gid)], ['RealName', `egon ${p.project}`], ['Password', '*']] as const) {
    await sh(sys, 'dscl', ['.', '-create', g, key, value]);
  }
}

/** A hidden user without login: shell /usr/bin/false, password `*` (§2.2). */
export async function createUser(sys: HostSystem, p: Project, role: 'core' | 'agent', uid: number, gid: number): Promise<void> {
  const name = role === 'core' ? p.coreUser : p.agentUser;
  const u = `/Users/${name}`;
  await sh(sys, 'dscl', ['.', '-create', u]);
  for (const [key, value] of [
    ['Comment', marker(p.repoName, role)],
    ['UniqueID', String(uid)],
    ['PrimaryGroupID', String(gid)],
    ['UserShell', '/usr/bin/false'],
    ['NFSHomeDirectory', role === 'core' ? p.coreHome : p.agentHome],
    ['RealName', `egon ${p.project} ${role}`],
    ['Password', '*'],
    ['IsHidden', '1'],
  ] as const) {
    await sh(sys, 'dscl', ['.', '-create', u, key, value]);
  }
  await sh(sys, 'dseditgroup', ['-o', 'edit', '-a', name, '-t', 'user', p.group]);
}

export async function chown(sys: HostSystem, owner: string, path: string, recursive = false): Promise<void> {
  await sh(sys, 'chown', [...(recursive ? ['-R'] : []), owner, path]);
}

/** Whether launchd has the project's daemon. */
export async function loaded(sys: HostSystem, p: Project): Promise<boolean> {
  return (await shRun(sys, 'launchctl', ['print', `system/${p.label}`])).code === 0;
}

/**
 * Whether a person stopped the project's daemon (egon host stop): launchd keeps it disabled, so
 * it stays off after a restart too, until egon host start. `print-disabled` lists it as
 * `"<label>" => disabled` (older macOS: `=> true`).
 */
export async function stopped(sys: HostSystem, p: Project): Promise<boolean> {
  const r = await shRun(sys, 'launchctl', ['print-disabled', 'system']);
  const label = p.label.replace(/[.]/g, '\\.');
  return new RegExp(`"${label}"\\s*=>\\s*(disabled|true)\\b`).test(r.stdout);
}

/** People's homes under /Users that others can read or enter (§2.7). */
export function openHomes(sys: HostSystem): string[] {
  if (!existsSync(sys.usersDir)) return [];
  return readdirSync(sys.usersDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'Shared')
    .map((e) => join(sys.usersDir, e.name))
    .filter((home) => (statSync(home).mode & 0o005) !== 0);
}

/** Where a tool lies on the daemon's PATH; undefined when it is not there. */
export function onPath(sys: HostSystem, tool: string): string | undefined {
  for (const dir of sys.path.split(':')) {
    const path = join(dir, tool);
    if (existsSync(path)) return path;
  }
  return undefined;
}

/**
 * Writes a file as root, also where another user owns the folder, never through a link: the
 * temp name is made with O_EXCL (which fails on anything there, a link included), its mode set
 * on the open descriptor, and the rename replaces a link at `path` itself, not its target. The
 * owner goes on with `chown -h`, which changes a link, never what it points to.
 */
export async function writeSafely(sys: HostSystem, path: string, data: string | Buffer, mode: number, owner?: string): Promise<void> {
  const tmp = join(dirname(path), `.${basename(path)}.egon-tmp`);
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, 'wx', mode);
  try {
    writeSync(fd, typeof data === 'string' ? Buffer.from(data) : data);
    fchmodSync(fd, mode);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  if (owner) await sh(sys, 'chown', ['-h', owner, path]);
}

/**
 * Writes a secret as the user who owns its folder, never as root (ADR-010 §2.3): root writing
 * into a folder another user owns could be sent elsewhere by a link that user puts in place
 * between a check and the write; as that user, a link reaches only what the user may write
 * anyway. The value comes on stdin, never as an argument; the folder and the name are no secret.
 * `makeDir` makes the folder (0700) when it is missing; a link in its place is refused.
 */
export async function writeSecretAs(sys: HostSystem, asUser: { readonly user: string; readonly sudo: string }, dir: string, name: string, value: string, makeDir = false): Promise<void> {
  const r = await sys.runner('/bin/sh', ['-c', WRITE_SECRET, 'egon-secret', dir, name, makeDir ? '1' : '0'], {
    env: { PATH: '/usr/bin:/bin' },
    input: value,
    timeoutMs: 60_000,
    asUser,
  });
  if (r.code === 3) throw new UsageError(`${dir} is not a folder; egon writes a secret only into a folder of its own`);
  if (r.code !== 0) throw new Failure(`writing ${join(dir, name)} as ${asUser.user}: ${describeEnd(r)}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
}

/**
 * Writes a file of the core user's that the project's group reads (FR 0021): `<env>/<rel>`, mode
 * 0640, in folders with 0750, which inherit the project's group from `<env>` (macOS gives a new
 * file its folder's group). `<env>` must be there, made by root (`egon host env`). A link on the
 * way below it is refused (exit 3) before anything is made past it.
 */
export async function writeSharedAs(sys: HostSystem, asUser: { readonly user: string; readonly sudo: string }, env: string, rel: string, value: string | Buffer): Promise<void> {
  const r = await sys.runner('/bin/sh', ['-c', WRITE_SHARED, 'egon-env', env, rel], { env: { PATH: '/usr/bin:/bin' }, input: value, timeoutMs: 60_000, asUser });
  if (r.code === 3) throw new UsageError(`${join(env, rel)} is behind a link or not in a folder of egon's; nothing stored`);
  if (r.code !== 0) throw new Failure(`writing ${join(env, rel)} as ${asUser.user}: ${describeEnd(r)}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
}

/**
 * The fixed script of writeSharedAs: $1 the env folder, $2 the path below it. Each folder on the
 * way is looked at before the next is made: `mkdir -p` would follow a link and make folders
 * past it (code review of FR 0021).
 */
const WRITE_SHARED = `set -euf
umask 027
env=$1 rel=$2
if [ -L "$env" ] || [ ! -d "$env" ]; then exit 3; fi
chmod 750 "$env"
dir=$env
parent=$(dirname -- "$rel")
if [ "$parent" != . ]; then
  IFS=/
  for part in $parent; do
    dir=$dir/$part
    if [ -L "$dir" ]; then exit 3; fi
    [ -d "$dir" ] || mkdir -m 750 -- "$dir"
  done
  unset IFS
fi
tmp="$dir/.$(basename -- "$rel").egon-tmp"
rm -f -- "$tmp"
cat > "$tmp"
chmod 640 "$tmp"
mv -f -- "$tmp" "$env/$rel"
`;

/**
 * Removes every entry of `<env>/files/` but the names in `keep`, as the core user (FR 0021): a
 * key file no line points to any more goes. Never as root inside a folder another user owns.
 */
export async function pruneSharedAs(sys: HostSystem, asUser: { readonly user: string; readonly sudo: string }, env: string, keep: readonly string[]): Promise<void> {
  const r = await sys.runner('/bin/sh', ['-c', PRUNE_SHARED, 'egon-env', env, ...keep], { env: { PATH: '/usr/bin:/bin' }, timeoutMs: 60_000, asUser });
  if (r.code !== 0) throw new Failure(`cleaning ${join(env, 'files')} as ${asUser.user}: ${describeEnd(r)}: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
}

/** The fixed script of pruneSharedAs: $1 the env folder, then the names to keep. */
const PRUNE_SHARED = `set -eu
files=$1/files
shift
if [ -L "$files" ] || [ ! -d "$files" ]; then exit 0; fi
cd -P -- "$files"
for f in * .[!.]* ..?*; do
  if [ ! -e "$f" ] && [ ! -L "$f" ]; then continue; fi
  keep=0
  for k in "$@"; do if [ "$f" = "$k" ]; then keep=1; fi; done
  if [ "$keep" = 0 ]; then rm -rf -- "$f"; fi
done
`;

/** The fixed script of writeSecretAs: $1 the folder, $2 the name, $3 1 to make the folder. */
const WRITE_SECRET = `set -eu
umask 077
dir=$1 name=$2
if [ -L "$dir" ]; then exit 3; fi
if [ ! -d "$dir" ]; then
  if [ "$3" = 1 ]; then mkdir -m 700 "$dir"; else exit 3; fi
fi
chmod 700 "$dir"
tmp="$dir/.$name.egon-tmp"
rm -f "$tmp"
cat > "$tmp"
mv -f "$tmp" "$dir/$name"
`;
