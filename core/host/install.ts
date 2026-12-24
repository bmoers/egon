// `sudo egon host install` (ADR-010 §2.2): one autonomous project for the repository it is run
// in. It plans first and does nothing without --yes; what exists and is right stays. It makes
// the pair of users and their group, /var/egon/<project>/ with the core's repository (a clone
// of this checkout, origin on GitHub), the core's egon.local.md, the plugin at the pin, the
// sudoers rule and the LaunchDaemon. It copies no secret: it names the command for each, and it
// loads the daemon only once the core's doctor passes.
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Stats } from 'node:fs';
import { dirname, join } from 'node:path';
import { agentExecPath, hostProject } from '../agent.ts';
import { agentKeepNames, agentKeepProblem } from '../env.ts';
import type { Ctx } from '../context.ts';
import { formatChecks, readChecks } from '../doctor.ts';
import { Failure, step } from '../errors.ts';
import { heading, marked, runSteps, type Look, type Step, type Thing } from '../form.ts';
import { originRepoName } from '../github/client.ts';
import { loadLocal, LOCAL_PATH, type LocalSettings } from '../local.ts';
import { parseProfile, PROFILE_PATH, type Instance } from '../profile.ts';
import { readAtRef, type Repo } from '../repo.ts';
import { isBunProject } from '../bun.ts';
import { claudeConfigDir, compareTags, installedVersion, readPin, runningRelease, type Pin } from '../steps/update.ts';
import { yourTurn } from '../text.ts';
import { levelMarker, releaseHostLevel, RESERVED_LABELS } from './level.ts';
import { toolsInstallItems } from './tools.ts';
import { vmAbsentItems, vmInstallItems, vmOwnerState } from './vm.ts';
import {
  accounts,
  chown,
  createGroup,
  createUser,
  freeIds,
  loaded,
  markedAccounts,
  onPath,
  openHomes,
  project,
  sh,
  stopped,
  EGON_HOST,
  writeSafely,
  type HostSystem,
  type Marked,
  type Project,
} from './system.ts';

/** One thing install or absent makes, removes, keeps or refuses, as a report shows it (core/form.ts). */
export interface InstallItem extends Step {
  /** Among what absent removes, a thing that stays, changed: the VM another project uses. */
  readonly stays?: true;
}

/** A secret the core needs as a file (ADR-010 §2.3), and the command that puts it there. */
export interface SecretItem {
  readonly name: SecretName;
  readonly path: string;
  readonly present: boolean;
  readonly how: string;
}

export const SECRET_NAMES = ['claude-token', 'app-key', 'telegram-token'] as const;
export type SecretName = (typeof SECRET_NAMES)[number];
export const SECRET_FILES: Record<SecretName, string> = { 'claude-token': 'claude-token', 'app-key': 'app.pem', 'telegram-token': 'telegram-token' };

export interface InstallPlan {
  /** The person's checkout, which install reads: its commands named for later run there. */
  readonly checkout: string;
  readonly project?: Project;
  /** The project's name as the person gave it with --name; the install commands named for later carry it. */
  readonly name?: string;
  readonly items: InstallItem[];
  readonly secrets: SecretItem[];
}

const PROJECT = /^[a-z0-9][a-z0-9-]{0,19}$/;
const SETTINGS = '.claude/settings.json';
const EXCLUDE = ['.egon/', '.claude/egon.local.md'];

/** The project name for a repository: `owner-name`, lower case, at most 20 characters (§2.1). */
export function projectName(repoName: string): string {
  return repoName.replace('/', '-').toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

/** The project of `repoName` on this Mac, from its marked core user; undefined when there is none. */
export function markedProject(marked: readonly Marked[], repoName: string): string | undefined {
  const core = marked.find((m) => m.repoName === repoName && m.role === 'core');
  return core?.name.replace(/^_egon_/, '');
}

/** The core's own settings, from the person's (ADR-010 §2.3, §2.6): secrets as files, telegram only. */
export function coreLocal(p: Project, mine: LocalSettings): string {
  const lines = [
    '---',
    `# The core's settings of the autonomous project ${p.project} (egon host install, ADR-010).`,
    'operation: autonomous',
    ...(mine.language ? [`language: ${mine.language}`] : []),
    `claude_token: file:${join(p.secrets, SECRET_FILES['claude-token'])}`,
    `claude_token_created: ${mine.claudeToken?.created ?? ''}`,
    `app_id: "${mine.app?.id ?? ''}"`,
    `app_key: file:${join(p.secrets, SECRET_FILES['app-key'])}`,
    `notify_repeat: ${mine.notifyRepeat}`,
    'channels:',
    '  telegram:',
    // The person's private chat, or their group with who may answer there (ADR-008 §2.2).
    ...(mine.telegram?.chatId !== undefined
      ? [`    chat_id: "${mine.telegram.chatId}"`, '    people:', ...Object.entries(mine.telegram.people ?? {}).map(([name, id]) => `      ${name}: "${id}"`)]
      : [`    user_id: "${mine.telegram?.userId ?? ''}"`]),
    ...(mine.telegram?.bot ? [`    bot: ${mine.telegram.bot}`] : []),
    `    token: file:${join(p.secrets, SECRET_FILES['telegram-token'])}`,
    '---',
    '',
  ];
  return lines.join('\n');
}

/**
 * Two rules (§2.5, §2.13): the core may run anything as its agent, and, as root, only the agent's
 * wrapper, without SETENV: sudo keeps exactly the names `keep` lists for it.
 */
export function sudoersText(p: Project, keep: readonly string[]): string {
  const exec = agentExecPath(dirname(p.root), p.project);
  return [
    `# ${`egon:${p.repoName}`} (egon host install; egon host absent removes it)`,
    `${p.coreUser} ALL=(${p.agentUser}) NOPASSWD: ALL`,
    `Defaults!${exec} env_keep = "${keep.join(' ')}"`,
    `${p.coreUser} ALL=(root) NOPASSWD: ${exec}`,
    '',
  ].join('\n');
}

/** The agent's wrapper (§2.13), from its template, with the agent and the names sudo keeps written in. */
export function agentExecText(pluginRoot: string, p: Project, keep: readonly string[]): string {
  return readFileSync(join(pluginRoot, 'templates', 'agent-exec'), 'utf8').replace('@AGENT@', () => p.agentUser).replace('@KEEP@', () => keep.join(' '));
}

function xml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The LaunchDaemon (§2.6): egon run as the core user, kept alive, at most one start in five
 * minutes. ExitTimeOut 90: launchd's KILL comes after the 10 s for an instance's group and the
 * 60 s `down` has on SIGTERM (ADR-004 §2.2), with 20 to spare. Its marker carries the level of what install sets up (§2.11), for every user to read.
 */
export function plistText(p: Project, path: string, level: number): string {
  const s = (v: string) => `<string>${xml(v)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- egon:${xml(p.repoName)} (${levelMarker(level)}; egon host absent removes it) -->
<plist version="1.0">
<dict>
  <key>Label</key>${s(p.label)}
  <key>ProgramArguments</key><array>${s(join(p.root, 'bin', 'egon'))}${s('run')}</array>
  <key>UserName</key>${s(p.coreUser)}
  <key>GroupName</key>${s(p.group)}
  <key>WorkingDirectory</key>${s(p.repo)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${s(path)}<key>DISABLE_AUTOUPDATER</key>${s('1')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>300</integer>
  <key>ExitTimeOut</key><integer>90</integer>
  <key>Umask</key>${s('027')}
  <key>StandardOutPath</key>${s(join(p.logs, 'run.log'))}
  <key>StandardErrorPath</key>${s(join(p.logs, 'run.log'))}
</dict>
</plist>
`;
}

/** The command that puts a secret into its file, its value only on stdin. */
function secretHow(name: SecretName, mine: LocalSettings, account: { user: string; repo: string }): string {
  const put = `${EGON_HOST} secret ${name}`;
  const source = name === 'claude-token' ? mine.claudeToken?.source : name === 'app-key' ? mine.app?.key : mine.telegram?.token;
  if (source?.kind === 'file') return `${put} < ${source.path}`;
  if (name === 'claude-token') return `security find-generic-password -s egon-claude-token -a "${account.user}" -w | ${put}`;
  if (name === 'app-key') return `security find-generic-password -s egon-github-app-key -a "${mine.app?.id ?? ''}" -w | base64 -D | ${put}`;
  return `security find-generic-password -s egon-telegram-token -a "${account.repo}" -w | ${put}`;
}

/** What install takes from the profile on origin/<base>. */
interface BaseProfile {
  readonly base: string;
  readonly instance?: Instance;
  /** `env_pass` and `uat_secrets`: the names the agent's wrapper keeps (§2.13). */
  readonly envPass: readonly string[];
  readonly uatSecrets: readonly string[];
}

/** The base branch as this checkout knows it (origin's HEAD, then the profile there), and what install needs of the profile there. */
async function baseOf(ctx: Ctx, repo: Repo): Promise<BaseProfile> {
  const head = (await ctx.git.run(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { cwd: repo.main })).stdout.trim().replace(/^origin\//, '') || 'main';
  const bytes = await readAtRef(ctx, repo, `origin/${head}`, PROFILE_PATH);
  if (!bytes) return { base: head, envPass: [], uatSecrets: [] };
  const profile = parseProfile(bytes.toString('utf8'), `origin/${head}:${PROFILE_PATH}`);
  // The core reads the profile from origin/<base>: the instance too, where base is another branch.
  const there = profile.base === head ? profile : await readAtRef(ctx, repo, `origin/${profile.base}`, PROFILE_PATH).then((b) => (b ? parseProfile(b.toString('utf8'), `origin/${profile.base}:${PROFILE_PATH}`) : undefined));
  return { base: profile.base, ...(there?.instance ? { instance: there.instance } : {}), envPass: there?.envPass ?? [], uatSecrets: there?.uatSecrets ?? [] };
}

function folder(title: string, path: string, owner: string, mode: number, sys: HostSystem): InstallItem {
  const ensure = async () => {
    if (!existsSync(path)) mkdirSync(path);
    chmodSync(path, mode);
    await chown(sys, owner, path);
  };
  const thing = { title, path, about: `owner ${owner}, mode ${mode.toString(8).padStart(4, '0')}` };
  return existsSync(path) ? { ...thing, state: 'keep', why: 'already there; owner and mode are set again', apply: ensure } : { ...thing, state: 'make', apply: ensure };
}

/** Something `install` needs before it makes anything, with what fixes it. */
export interface Prerequisite {
  readonly what: string;
  readonly why: string;
  readonly fix: string;
  /** How install shows it: the title `what` is not, its path, and what in `why` and `fix` is a command. */
  readonly shown?: Partial<Thing>;
}

/** What `install --yes` does itself, first, as `does` says; `fix` is the person's own way to do it. */
export interface OwnFix extends Prerequisite {
  /** The step install shows it as. */
  readonly does: Thing;
  /** What doctor --autonomous says install will do about it. */
  readonly byInstall: string;
  readonly apply: () => Promise<void>;
}

export interface Prerequisites {
  readonly missing: Prerequisite[];
  readonly fixes: OwnFix[];
  readonly repoName: string;
  readonly base: string;
  readonly mine: LocalSettings;
  readonly pin?: Pin;
  /** The profile's `instance` on origin/<base>: up runs in Docker, in egon's VM (§2.12). */
  readonly instance?: Instance;
  /** The profile's `env_pass` and `uat_secrets` on origin/<base> (§2.13). */
  readonly envPass: readonly string[];
  readonly uatSecrets: readonly string[];
}

/**
 * The tools of the daemon and both users, from Homebrew (§2.7). git only Homebrew's: Apple's in
 * /usr/bin, always there, refuses the agent's `clone --no-local` of the core's repository as
 * dubious ownership (git 2.39.5, Apple Git-154; second Mac, 2026-12-05), Homebrew's 2.56 does
 * not (ADR-010 C3b).
 */
const TOOLS = [
  ['node', ['node'], false],
  ['claude', ['--cask', 'claude-code'], false],
  ['git', ['git'], true],
] as const;

/** For a Bun project, Bun (FR 0022): known by Bun's lockfile on the base. */
const BUN_TOOLS = [['bun', ['bun'], false]] as const;

/** With `instance`: egon's VM and the CLI the agent drives it with, Homebrew's (§2.12). */
const DOCKER_TOOLS = [
  ['limactl', ['lima'], true],
  ['docker', ['docker'], true],
  ['docker-compose', ['docker-compose'], true],
  ['docker-buildx', ['docker-buildx'], true],
] as const;

/**
 * What `install` refuses without, all of it readable without root, so `egon doctor --autonomous`
 * names the same list in the person's checkout before anyone runs sudo (§2.2, §2.7). What
 * install can do itself is no refusal but a fix it makes first: the person's own open home, and
 * node and claude from Homebrew, as Homebrew's owner (Boris, 2026-12-04), and bun for a Bun
 * project (FR 0022).
 */
export async function prerequisites(ctx: Ctx, repo: Repo, sys: HostSystem): Promise<Prerequisites> {
  const missing: Prerequisite[] = [];
  const fixes: OwnFix[] = [];
  const need = (what: string, why: string, fix: string, shown: Partial<Thing> = {}) => missing.push({ what, why, fix, shown });
  const name = await originRepoName(ctx, repo);
  const repoName = `${name.owner}/${name.name}`;
  if (hostProject(repo.main, ctx.config.hostRoot)) need(repo.main, 'this is already the core\'s repository', 'run install in your own checkout', { title: 'this checkout', path: repo.main });

  // The homes closed (§2.7): the person's own one install closes, another's is its owner's.
  const person = ctx.config.env['SUDO_USER'] ?? ctx.config.env['USER'] ?? '';
  for (const home of openHomes(sys)) {
    const why = 'others can read or enter it, and so could the agent';
    if (!isHomeOf(sys, home, person)) need(home, why, `chmod o-rx ${home}`, { title: 'an open home folder', path: home, verbatim: [`chmod o-rx ${home}`] });
    else fixes.push({ what: home, why, fix: `chmod o-rx ${home}`, does: { title: 'your own home, closed to others', path: home, about: `chmod o-rx: ${why}`, verbatim: ['chmod o-rx'] }, byInstall: `install --yes closes it, as ${person}'s own home`, apply: async () => chmodSync(home, statSync(home).mode & 0o7777 & ~0o005) });
  }

  // The tools from outside every home (§2.7): Homebrew refuses root, as-brew-user is its way
  // from an administrative script; it runs as the owner of the prefix, with a clean environment.
  const brew = onPath(sys, 'brew');
  const { base, instance, envPass, uatSecrets } = await baseOf(ctx, repo);
  // The names root sees through the agent's wrapper (§2.13): refused here, before anything is made.
  for (const [key, names] of [['env_pass', envPass], ['uat_secrets', uatSecrets]] as const) {
    for (const name of names) {
      const why = agentKeepProblem(name);
      if (why) missing.push({ what: `${name} in ${key}`, why, fix: `rename it in ${PROFILE_PATH} on origin/${base} (a person's pull request), or leave it out`, shown: { title: `a name in ${key}`, about: name } });
    }
  }
  const bun = await isBunProject(ctx, repo, `origin/${base}`);
  for (const [tool, formula, homebrewOnly] of [...TOOLS, ...(bun ? BUN_TOOLS : []), ...(instance ? DOCKER_TOOLS : [])]) {
    const present = () => (homebrewOnly ? brew !== undefined && existsSync(join(dirname(brew), tool)) : onPath(sys, tool) !== undefined);
    if (present()) continue;
    const fix = `brew install ${formula.join(' ')}`;
    const why = tool === 'git' ? `only Apple's ${tool} is on ${sys.path}, and it refuses the agent's clone of the core's repository (dubious ownership); Homebrew's does not` : homebrewOnly ? `not Homebrew's, which the profile's instance needs (ADR-010 §2.12)` : `not on ${sys.path}`;
    if (!brew) {
      // The daemon's PATH is Apple silicon's Homebrew; one in /usr/local (Intel) is not looked at.
      need(tool, `${why}, and neither is Homebrew there (egon uses Apple silicon's Homebrew, in /opt/homebrew)`, `install Homebrew (https://brew.sh), then ${fix}`, { verbatim: [fix] });
      continue;
    }
    const args = ['as-brew-user', 'install', '--yes', ...formula];
    fixes.push({
      what: tool,
      why,
      fix,
      does: { title: `${tool} from Homebrew`, about: `brew ${args.join(' ')}, as the owner of Homebrew: ${why}`, verbatim: [`brew ${args.join(' ')}`] },
      byInstall: 'install --yes gets it from Homebrew',
      apply: async () => {
        const r = await sys.runner(brew, args, { env: { PATH: sys.path, HOME: '/var/root' }, timeoutMs: 1_800_000 });
        if (r.code !== 0) {
          throw new Failure(`brew ${args.join(' ')} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ')}`, {
            steps: [step("A Homebrew without as-brew-user can't do it. Update Homebrew, and install gets the tool itself:", 'brew update'), step(`Or install ${tool} yourself:`, fix)],
          });
        }
        if (!present()) throw new Failure(`${tool} is still not ${homebrewOnly ? "Homebrew's" : `on ${sys.path}`} after brew ${args.join(' ')}`);
      },
    });
  }

  // sudo's own files (§2.5): install adds its rule among them and checks all of them with
  // visudo -c, which refuses one that is not 0440 or not root's (second Mac, 2026-12-05:
  // Colima's file, 0644, stopped install with visudo's words alone). Readable without root.
  for (const path of sudoersFiles(sys)) {
    const st = lstatOrNone(path);
    // Gone between the listing and the look (a package rewriting its file): nothing to say.
    if (!st) continue;
    const mode = (st.mode & 0o7777).toString(8).padStart(4, '0');
    if (unsafeSudoers(sys, st)) {
      const why = !st.isFile() ? 'not a plain file' : st.uid !== sys.rootUid ? 'not owned by root' : `mode ${mode}: others can write it`;
      need(path, `${why}, so whoever can change it could give themselves sudo; egon does not touch it`, `look at it (sudo cat ${path}); if it is right: sudo chown root:wheel ${path} && sudo chmod 0440 ${path}`, { title: "a file of sudo's that egon does not trust", path, verbatim: [`sudo cat ${path}`, `sudo chown root:wheel ${path} && sudo chmod 0440 ${path}`] });
    } else if ((st.mode & 0o777) !== 0o440) {
      fixes.push({
        what: path,
        why: `visudo -c refuses its mode ${mode}; sudo wants 0440`,
        fix: `sudo chmod 0440 ${path}`,
        does: { title: "a file of sudo's, set to mode 0440", path, about: `visudo -c refuses its mode ${mode}; sudo wants 0440. It is root's, and no one else may write it`, verbatim: ['visudo -c'] },
        byInstall: 'install --yes sets it to 0440 itself',
        apply: async () => {
          // Looked at again as root, right before: never a file that changed meanwhile.
          const now = lstatOrNone(path);
          if (!now) return;
          if (unsafeSudoers(sys, now)) throw new Failure(`${path} changed since install looked at it; egon does not touch it`);
          chmodSync(path, 0o440);
        },
      });
    }
  }

  // What the core's settings are made from: the person's, set up attended first.
  const mine = loadLocal(repo).settings;
  if (!mine.app) need('app_id and app_key', 'autonomous operation acts as the GitHub App (ADR-006)', 'set it up attended first; /egon:setup guides you through it');
  if (!mine.telegram?.userId && !mine.telegram?.chatId) need('channels.telegram', 'autonomous operation needs Telegram (ADR-010 §2.6)', 'egon telegram link, then user_id in .claude/egon.local.md', { verbatim: ['egon telegram link'] });
  if (!mine.claudeToken) need('claude_token', 'no long-lived token in .claude/egon.local.md', 'claude setup-token, then egon secret claude-token, in your own terminal; it notes the token in .claude/egon.local.md', { verbatim: ['claude setup-token', 'egon secret claude-token'] });
  const settings = await readAtRef(ctx, repo, `origin/${base}`, SETTINGS);
  const pin: Pin | undefined = settings ? readPin(settings.toString('utf8')) : undefined;
  if (!pin) need(SETTINGS, `origin/${base} pins no release of egon`, 'pin one first (README, Installation)', { title: `the pin in ${SETTINGS}` });
  // install sets up what the release it runs writes, at that release's level (§2.11): the
  // person's own egon, which only egon update raises, while the daemon follows the pin itself.
  // An older one would set the Mac back (live, 2026-12-11). From a working tree, a person
  // develops egon: not judged, as egon run does not judge it either.
  const running = runningRelease(ctx.config.pluginRoot, claudeConfigDir(ctx));
  if (pin && running !== undefined && pin.ref !== `v${running}`) {
    need(`egon v${running}`, `origin/${base} pins ${pin.ref}, and install sets up the Mac for the egon release that runs it`, 'egon update installs the pinned release here; then run install again', { verbatim: ['egon update'] });
  }
  return { missing, fixes, repoName, base, mine, ...(pin ? { pin } : {}), ...(instance ? { instance } : {}), envPass, uatSecrets };
}

/** The files sudo reads from its folder: includedir skips names with a dot or ending in ~. */
function sudoersFiles(sys: HostSystem): string[] {
  let names: string[];
  try {
    names = readdirSync(sys.sudoersDir);
  } catch {
    // No folder, or one nobody but root may list: visudo -c before the rule still sees it.
    return [];
  }
  return names.filter((n) => !n.includes('.') && !n.endsWith('~')).sort().map((n) => join(sys.sudoersDir, n));
}

/** What lstat says of a path, or undefined when it is gone. */
function lstatOrNone(path: string): Stats | undefined {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/** A sudoers file egon never touches: not a plain file, not root's, or writable by others. */
function unsafeSudoers(sys: HostSystem, st: Stats): boolean {
  return !st.isFile() || st.uid !== sys.rootUid || (st.mode & 0o022) !== 0;
}

/**
 * egon doctor as the project's core user, in its repository: only a project it passes runs. Its
 * checks come as data and are shown for the person's terminal, which the core's process does not
 * have; without checks that can be read (it crashed, an older release) as it printed them.
 */
export async function coreDoctor(ctx: Ctx, sys: HostSystem, p: Project, l: Look): Promise<{ passed: boolean; report: string[] }> {
  const r = await sys.runner(join(p.root, 'bin', 'egon'), ['doctor', '--json'], {
    cwd: p.repo,
    env: { PATH: sys.path, HOME: p.coreHome, DISABLE_AUTOUPDATER: '1' },
    timeoutMs: 600_000,
    asUser: { user: p.coreUser, sudo: ctx.config.bins.sudo },
  });
  const checks = readChecks(r.stdout);
  const said = [checks ? formatChecks(checks, { title: p.project, width: l.width, color: l.color }) : r.stdout, r.stderr].map((text) => text.replace(/^\n+|\s+$/g, ''));
  return { passed: r.code === 0, report: [heading(`egon doctor as ${p.coreUser}`, l), ...said.filter((text) => text !== '')] };
}

/** Whether `home` is the person's: the same folder as /Users/<person>, whatever its case. */
function isHomeOf(sys: HostSystem, home: string, person: string): boolean {
  if (person === '' || person === 'root') return false;
  const theirs = statSync(join(sys.usersDir, person), { throwIfNoEntry: false });
  const it = statSync(home);
  return theirs !== undefined && theirs.dev === it.dev && theirs.ino === it.ino;
}

export async function installPlan(ctx: Ctx, repo: Repo, sys: HostSystem, options: { name?: string } = {}): Promise<InstallPlan> {
  const items: InstallItem[] = [];
  const refuse = (title: string, about: string, shown: Partial<Thing> = {}) => items.push({ title, about, ...shown, state: 'refuse' });

  // Before anything is made: the same list egon doctor --autonomous names. What install does
  // itself comes first: the plugin's install needs claude.
  const pre = await prerequisites(ctx, repo, sys);
  for (const { what, why, fix, shown = {} } of pre.missing) {
    const { about, ...thing } = shown;
    refuse(what, `${about === undefined ? '' : `${about} `}${why}: ${fix}`, thing);
  }
  for (const f of pre.fixes) items.push({ ...f.does, state: 'make', apply: f.apply });
  const { repoName, base, mine, pin } = pre;

  // The project: the one the markers name, or a new name nobody has.
  const marked = await markedAccounts(sys);
  const known = markedProject(marked, repoName);
  const wanted = options.name ?? known ?? projectName(repoName);
  if (known && options.name && options.name !== known) refuse('the name given with --name', `${options.name}: ${repoName} is already project ${known} on this Mac`);
  if (RESERVED_LABELS.includes(wanted)) refuse("the project's name", `${wanted} names a LaunchDaemon of egon's own: pick another with --name`);
  if (!PROJECT.test(wanted)) {
    refuse("the project's name", `${wanted} is none: a project name is lower case letters, digits and -, at most 20 characters: pick one with --name`);
    return { checkout: repo.main, items, secrets: [] };
  }
  const p = project(ctx, sys, wanted, repoName);
  const used = await accounts(sys);
  const ours = (n: string, role: Marked['role']) => marked.some((m) => m.name === n && m.role === role && m.repoName === repoName);
  for (const [n, role, there] of [
    [p.group, 'group', used.groups.has(p.group)],
    [p.coreUser, 'core', used.users.has(p.coreUser)],
    [p.agentUser, 'agent', used.users.has(p.agentUser)],
  ] as const) {
    if (there && !ours(n, role)) refuse(n, `the name exists without egon's marker for ${repoName}; egon never touches it: pick another project with --name`);
  }
  if (!known && existsSync(p.root)) refuse("the project's folder", 'it exists, but is not a project of this repository; pick another project with --name', { path: p.root });
  if (items.some((i) => i.state === 'refuse') || !pin || !mine.app || !mine.telegram) return { checkout: repo.main, project: p, items, secrets: [] };

  // The pin comes from this checkout's origin/<base>, which only a fetch moves. Older than what
  // the core runs already, the checkout is behind GitHub, and install would set the daemon back
  // (live, 2026-12-11: from v0.28.0 to v0.20.0). A pin lowered on GitHub the daemon follows itself.
  const coreRuns = existsSync(p.repo) ? installedVersion(join(p.coreHome, '.claude'), p.repo) : undefined;
  if (coreRuns !== undefined && /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(pin.ref) && compareTags(`v${coreRuns}`, pin.ref) > 0) {
    refuse('the pinned egon for the core', `origin/${base} of this checkout pins ${pin.ref}, and ${p.coreUser} already runs v${coreRuns}: the checkout is behind GitHub. egon update fetches it and installs the pinned release here; then run install again`, { verbatim: ['egon update'] });
    return { checkout: repo.main, project: p, items, secrets: [] };
  }

  // Users and group (§2.2): IDs from 450 to 499, the core's equal to the group's.
  const ids = freeIds(used.ids);
  const gidOf = async () => Number((await sh(sys, 'dscl', ['.', '-read', `/Groups/${p.group}`, 'PrimaryGroupID'])).replace(/^PrimaryGroupID:\s*/, '').trim());
  if (!used.groups.has(p.group) || !used.users.has(p.coreUser) || !used.users.has(p.agentUser)) {
    if (!ids) refuse('user IDs', 'fewer than two free IDs from 450 to 499');
  }
  if (!used.groups.has(p.group)) items.push({ title: `group ${p.group}`, about: `the project's group, ID ${ids?.[0] ?? '?'}`, state: 'make', apply: async () => createGroup(sys, p, ids?.[0] ?? 0) });
  else items.push({ title: `group ${p.group}`, state: 'keep' });
  if (!used.users.has(p.coreUser)) items.push({ title: `user ${p.coreUser}`, about: `the core, which runs egon: hidden, no login, ID ${ids?.[0] ?? '?'}`, state: 'make', apply: async () => createUser(sys, p, 'core', ids?.[0] ?? 0, await gidOf()) });
  else items.push({ title: `user ${p.coreUser}`, state: 'keep' });
  if (!used.users.has(p.agentUser)) items.push({ title: `user ${p.agentUser}`, about: `the agent, which runs the sessions and the project's commands: hidden, no login, ID ${ids?.[1] ?? '?'}`, state: 'make', apply: async () => createUser(sys, p, 'agent', ids?.[1] ?? 0, await gidOf()) });
  else items.push({ title: `user ${p.agentUser}`, state: 'keep' });
  if (items.some((i) => i.state === 'make')) items.push({ title: 'the directory cache', about: 'flushed after the accounts', state: 'make', apply: async () => void (await sh(sys, 'dscacheutil', ['-flushcache'])) });

  // The folders (§2.2): nobody else enters the project; the agent writes only work/ and its home.
  const core = `${p.coreUser}:${p.group}`;
  const agent = `${p.agentUser}:${p.group}`;
  items.push(folder("egon's folder on this Mac", ctx.config.hostRoot, 'root:wheel', 0o755, sys));
  items.push(folder("the project's folder", p.root, `root:${p.group}`, 0o750, sys));
  items.push(folder("the folder of the project's programs", join(p.root, 'bin'), 'root:wheel', 0o755, sys));
  items.push(folder("the folder of the two homes", join(p.root, 'home'), `root:${p.group}`, 0o750, sys));
  items.push(folder("the core's home", p.coreHome, core, 0o750, sys));
  items.push(folder("the agent's home", p.agentHome, agent, 0o700, sys));
  items.push(folder("the folder of the secrets", p.secrets, core, 0o700, sys));
  items.push(folder("the folder of the logs", p.logs, core, 0o750, sys));
  items.push(folder("the folder the agent works in", p.work, agent, 0o750, sys));

  // The core's repository: a clone of this checkout at origin/<base>, then origin on GitHub.
  if (existsSync(join(p.repo, '.git'))) items.push({ title: "the core's repository", path: p.repo, state: 'keep', why: 'already there; install never changes it' });
  else {
    items.push({
      title: "the core's repository",
      path: p.repo,
      about: `a clone of ${repo.main} at origin/${base}, origin https://github.com/${repoName}.git`,
      verbatim: [repo.main],
      state: 'make',
      apply: async () => {
        await ctx.git.out(['clone', '--quiet', '--no-local', '--no-checkout', '--no-tags', repo.main, p.repo], { cwd: p.root });
        const at = { cwd: p.repo };
        await ctx.git.out(['fetch', '--quiet', '--no-tags', repo.main, `+refs/remotes/origin/${base}:refs/remotes/origin/${base}`], at);
        await ctx.git.out(['checkout', '--quiet', '-B', base, `refs/remotes/origin/${base}`], at);
        await ctx.git.out(['remote', 'set-url', 'origin', `https://github.com/${repoName}.git`], at);
        for (const key of ['user.name', 'user.email']) {
          const value = await ctx.git.userConfig(key, repo.main);
          if (value !== '') await ctx.git.out(['config', key, value], at);
        }
        const exclude = join(p.repo, '.git', 'info', 'exclude');
        mkdirSync(join(exclude, '..'), { recursive: true });
        writeFileSync(exclude, `${existsSync(exclude) ? readFileSync(exclude, 'utf8') : ''}${EXCLUDE.join('\n')}\n`);
        await chown(sys, core, p.repo, true);
      },
    });
  }
  const local = join(p.repo, '.claude', 'egon.local.md');
  if (existsSync(local)) items.push({ title: "the core's settings", path: local, state: 'keep', why: 'already there; install never changes it' });
  else {
    items.push({
      title: "the core's settings",
      path: local,
      about: 'operation autonomous, the secrets as files, Telegram as the channel',
      state: 'make',
      apply: async () => {
        mkdirSync(join(local, '..'), { recursive: true });
        await writeSafely(sys, local, coreLocal(p, mine), 0o640, core);
      },
    });
  }

  // The shim the daemon starts: root's, so neither user can change what runs.
  const shim = join(p.root, 'bin', 'egon');
  const shimText = readFileSync(join(ctx.config.pluginRoot, 'templates', 'egon-shim'), 'utf8');
  const shimSame = existsSync(shim) && readFileSync(shim, 'utf8') === shimText;
  items.push({ title: 'the shortcut the daemon starts', path: shim, about: "root's, so neither user can change what runs", state: shimSame ? 'keep' : 'make', apply: async () => writeSafely(sys, shim, shimText, 0o755, 'root:wheel') });


  // The plugin at the pin, installed by the core user (P1, P2): its own registration.
  const configDir = join(p.coreHome, '.claude');
  const installed = existsSync(p.repo) ? installedVersion(configDir, p.repo) : undefined;
  if (installed === pin.ref.slice(1)) items.push({ title: 'the pinned egon for the core', state: 'keep', why: pin.ref });
  else {
    items.push({
      title: 'the pinned egon for the core',
      about: `egon ${pin.ref} for ${p.coreUser}: claude plugin marketplace add, then ${installed === undefined ? 'install' : 'update'}`,
      verbatim: ['claude plugin marketplace add'],
      state: 'make',
      apply: async () => {
        const path = join(p.repo, SETTINGS);
        const before = existsSync(path) ? readFileSync(path) : undefined;
        // plugin install does nothing where egon is installed already: a new pin is an update,
        // as egon update does it (live, 2026-12-04: the core stayed on the release before).
        for (const args of [
          ['plugin', 'marketplace', 'add', `${pin.repo}@${pin.ref}`, '--scope', 'project'],
          ['plugin', installed === undefined ? 'install' : 'update', 'egon@egon', '--scope', 'project'],
        ]) {
          const r = await sys.runner(onPath(sys, 'claude') ?? 'claude', args, {
            cwd: p.repo,
            env: { PATH: sys.path, HOME: p.coreHome, DISABLE_AUTOUPDATER: '1' },
            timeoutMs: 300_000,
            asUser: { user: p.coreUser, sudo: ctx.config.bins.sudo },
          });
          if (r.code !== 0) throw new Failure(`claude ${args.join(' ')} as ${p.coreUser} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
        }
        // `marketplace add` writes the pin into the settings and may re-sort them (CLAUDE.md);
        // put the committed bytes back, never through a link the core user may have placed.
        const now = lstatSync(path, { throwIfNoEntry: false });
        if (before !== undefined && now?.isFile() && !readFileSync(path).equals(before)) await writeSafely(sys, path, before, now.mode & 0o777, core);
        // made only once the core runs the pinned release.
        const runs = installedVersion(configDir, p.repo);
        if (runs !== pin.ref.slice(1)) throw new Failure(`after claude plugin ${installed === undefined ? 'install' : 'update'}, ${p.coreUser} runs egon ${runs ?? 'none'}, not ${pin.ref}; see claude plugin list as ${p.coreUser}`);
      },
    });
  }

  // The agent's wrapper and the names sudo keeps for it (§2.13).
  const keep = agentKeepNames(pre.envPass, pre.uatSecrets);
  const exec = agentExecPath(ctx.config.hostRoot, p.project);

  // sudo (§2.5): checked with visudo before it is in place, and all of sudo's files after.
  const rule = sudoersText(p, keep);
  const ruleThing = { title: 'the sudo rule', path: p.sudoers, about: `${p.coreUser} may run anything as ${p.agentUser}, and as root only ${exec}, keeping ${keep.length} names` };
  if (existsSync(p.sudoers) && readFileSync(p.sudoers, 'utf8') === rule) items.push({ ...ruleThing, state: 'keep' });
  else {
    items.push({
      ...ruleThing,
      state: 'make',
      apply: async () => {
        // sudo's own files first: what fails without egon's rule gets none added to it.
        const before = await sys.runner('visudo', ['-c'], { env: { PATH: sys.path } });
        if (before.code !== 0) {
          throw new Failure(`sudo's own files fail visudo -c before egon adds its rule, so it adds none: ${(before.stderr || before.stdout).trim()}`, {
            steps: [step('Fix the file named there; this names it again:', 'sudo visudo -c')],
          });
        }
        // A name with a dot is one sudo's includedir skips: nothing half-written is ever read.
        const tmp = join(sys.sudoersDir, `.egon-${p.project}.check`);
        await writeSafely(sys, tmp, rule, 0o440, 'root:wheel');
        try {
          await sh(sys, 'visudo', ['-cf', tmp]);
          renameSync(tmp, p.sudoers);
        } finally {
          rmSync(tmp, { force: true });
        }
        const all = await sys.runner('visudo', ['-c'], { env: { PATH: sys.path } });
        if (all.code !== 0) {
          rmSync(p.sudoers, { force: true });
          // Without its rule the wrapper only fails: the core goes back to sudo -u (§2.13).
          rmSync(exec, { force: true });
          throw new Failure(`visudo -c failed after egon's rule was added (the rule passed alone, and the other files before it); egon removed the rule again: ${(all.stderr || all.stdout).trim()}`);
        }
      },
    });
  }

  // The agent's wrapper (§2.13): root's, so neither user can change what runs as root; written
  // after the rule that lets the core run it, since the core uses it as soon as it is there.
  const execText = agentExecText(ctx.config.pluginRoot, p, keep);
  const execSame = existsSync(exec) && readFileSync(exec, 'utf8') === execText;
  items.push({
    title: "the agent's wrapper",
    path: exec,
    about: "runs the agent's commands in its own launchd domain (ADR-010 §2.13)",
    state: execSame ? 'keep' : 'make',
    apply: async () => writeSafely(sys, exec, execText, 0o755, 'root:wheel'),
  });

  // The LaunchDaemon (§2.6), written now and loaded only after the core's doctor passed.
  const daemon = plistText(p, sys.path, releaseHostLevel(ctx.config.pluginRoot));
  if (existsSync(p.plist) && readFileSync(p.plist, 'utf8') === daemon) items.push({ title: "the project's LaunchDaemon", path: p.plist, state: 'keep' });
  else {
    items.push({
      title: "the project's LaunchDaemon",
      path: p.plist,
      about: `egon run as ${p.coreUser}, kept alive, logs in ${p.logs}`,
      state: 'make',
      apply: async () => {
        if (await loaded(sys, p)) await sh(sys, 'launchctl', ['bootout', `system/${p.label}`]);
        await writeSafely(sys, p.plist, daemon, 0o644, 'root:wheel');
        await sh(sys, 'plutil', ['-lint', p.plist]);
      },
    });
  }

  // The nightly job of the Mac's tools (§2.10), one for all projects: the same items each time,
  // and the file in which this project's run says to it that it is busy.
  items.push(...(await toolsInstallItems(ctx, sys, p, (title, path, owner, mode) => folder(title, path, owner, mode, sys))));

  // egon's Docker VM (§2.12), for a project whose up runs in Docker; one that no longer does
  // leaves it, as absent would take it out.
  if (pre.instance) {
    const owner = await vmOwnerState(sys);
    const plannedGid = used.groups.has(p.group) ? await gidOf() : ids?.[0];
    // The owner's ID: free, and none install is about to give the project.
    const taken = new Set<number>([...used.ids, ...(ids ?? [])]);
    const free = Array.from({ length: 50 }, (_, n) => 450 + n).filter((n) => !taken.has(n));
    // The group's number for the user where egon made the group and no user has it; else free ones.
    const gidOwner = owner.gid ?? free[0];
    const uidOwner = owner.gid !== undefined ? (owner.gidFreeAsUid ? owner.gid : free[0]) : free[0];
    const ownerIds = gidOwner !== undefined && uidOwner !== undefined ? { uid: uidOwner, gid: gidOwner } : undefined;
    items.push(
      ...(await vmInstallItems(ctx, sys, p, pre.instance, {
        gid: gidOf,
        ...(plannedGid === undefined ? {} : { plannedGid }),
        ...(ownerIds === undefined ? {} : { ownerIds }),
        owner,
        folder: (title, path, o, mode) => folder(title, path, o, mode, sys),
      })),
    );
  } else {
    // Among what install makes, a removal is said as one.
    const gone = 'removed, since the profile has no instance any more';
    items.push(...(await vmAbsentItems(ctx, sys, p)).map((i) => (i.state === 'make' && !i.stays ? { ...i, about: `${gone}${i.about === undefined ? '' : `: ${i.about}`}` } : i)));
  }

  const user = ctx.config.env['SUDO_USER'] ?? ctx.config.env['USER'] ?? '';
  const secrets = SECRET_NAMES.map((n) => {
    const path = join(p.secrets, SECRET_FILES[n]);
    return { name: n, path, present: existsSync(path) && statSync(path).isFile(), how: secretHow(n, mine, { user, repo: repoName }) };
  });
  return { checkout: repo.main, project: p, items, secrets, ...(options.name === undefined ? {} : { name: options.name }) };
}

/** Where the person runs install's commands: their own terminal, in the checkout install reads. */
export function inCheckout(plan: InstallPlan, more = ''): string {
  return `In your own terminal, in ${plan.checkout}${more}:`;
}

/** `install` as the person runs it again, with `--yes` to make it, in their own terminal. */
export function installAgain(plan: InstallPlan, yes = true): string {
  return `${EGON_HOST} install${yes ? ' --yes' : ''}${plan.name === undefined ? '' : ` --name ${plan.name}`}`;
}

/**
 * Makes what the plan says, in its order, each step shown as it ends, and the core's doctor after
 * them as a check; then says how things stand: the secrets, or the daemon. False when that doctor
 * found errors.
 */
export async function applyInstall(ctx: Ctx, sys: HostSystem, plan: InstallPlan, l: Look): Promise<boolean> {
  const p = plan.project;
  if (!p || plan.items.some((i) => i.state === 'refuse')) return false;
  const say = (...lines: readonly string[]) => ctx.out.print(lines.join('\n'));
  const missing = plan.secrets.filter((s) => !s.present);
  // The core's doctor, as the core: only a project it passes runs. None without the secrets, and
  // a daemon a person stopped stays stopped: egon host start loads it, after the same doctor.
  const doctor = await runSteps(ctx, plan.items, async (check) => {
    if (missing.length > 0 || (await stopped(sys, p))) return undefined;
    return check(`egon doctor as ${p.coreUser}`, () => coreDoctor(ctx, sys, p, l), (d) => d.passed);
  });
  if (missing.length > 0) {
    say(
      heading('Secrets', l),
      ...missing.flatMap((s) => marked('wait', `missing: ${s.path}`, l, [`missing: ${s.path}`])),
      ...yourTurn({
        where: inCheckout(plan, ', one command at a time'),
        steps: [
          {
            say: `Put the secret${missing.length > 1 ? 's' : ''} in place for the daemon. Each command takes the value from where ${LOCAL_PATH} keeps it and shows nothing; sudo may ask for your password.`,
            copy: missing.map((s) => s.how),
          },
          { say: `Then load the daemon. install runs egon doctor as ${p.coreUser} first and loads it only when that passes:`, copy: [installAgain(plan)] },
        ],
        after: `After that, ${EGON_HOST} do status shows the run.`,
      }),
    );
    return true;
  }
  const daemon = heading('Daemon', l);
  if (!doctor) {
    say(
      daemon,
      ...marked('wait', `${p.label} is stopped (${EGON_HOST} stop)`, l, [`(${EGON_HOST} stop)`]),
      ...yourTurn({ where: 'In your own terminal, when the project should run again:', steps: [{ say: 'Start it again; it checks the project with egon doctor first:', copy: [`${EGON_HOST} start ${p.project}`] }] }),
    );
    return true;
  }
  if (!doctor.passed) {
    // install loads nothing then, and stops only a daemon whose plist it wrote anew.
    const runsOn = await loaded(sys, p);
    say(
      daemon,
      ...marked('fail', `egon doctor as ${p.coreUser} found errors; ${runsOn ? 'the daemon keeps running as before; install loads nothing' : 'the daemon is not loaded'}`, l, ['egon doctor']),
      '',
      ...doctor.report,
      ...yourTurn({ where: inCheckout(plan), steps: [{ say: 'Fix what egon doctor found above, then run install again; it loads the daemon once doctor passes:', copy: [installAgain(plan)] }] }),
    );
    return false;
  }
  if (await loaded(sys, p)) say(daemon, ...marked('ok', `${p.label} is loaded`, l));
  else {
    await sh(sys, 'launchctl', ['bootstrap', 'system', p.plist]);
    say(daemon, ...marked('ok', `${p.label} is loaded; it runs egon run as ${p.coreUser} from now on, also after a restart`, l, ['egon run']));
  }
  return true;
}
