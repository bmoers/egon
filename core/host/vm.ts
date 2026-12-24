// egon's Docker VM as `egon host` sets it up and takes it away (ADR-010 §2.12): one Lima VM per
// Mac from Lima's rootless docker template, without mounts, owned by a hidden user of egon's and
// kept running by a LaunchDaemon of egon's; per project with `instance` a Linux user with a
// rootless daemon, whose socket Lima forwards into a folder of the project's group. limactl
// refuses root, so everything of the VM runs as its owner. Checked by test/live/docker-probe.sh.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import { parseYaml, isMap } from '../yaml.ts';
import { formatSize, type Instance } from '../profile.ts';
import {
  buildCacheCap,
  sizeLine,
  VM_LABEL,
  VM_MARKER,
  VM_NAME,
  VM_NIGHT_AT,
  VM_NIGHT_LABEL,
  VM_OWNER,
  readVmStatus,
  vmLayout,
  vmSize,
  vmUid,
  vmUser,
  type VmLayout,
  type VmProject,
  type VmSize,
} from '../vm.ts';
import type { Thing } from '../form.ts';
import type { InstallItem } from './install.ts';
import { levelMarker, plistLevel, releaseHostLevel } from './level.ts';
import { accounts, onPath, sh, shRun, writeSafely, type HostSystem, type Project } from './system.ts';

/** Seconds launchd waits for the VM to shut down before KILL. */
const VM_EXIT_S = 120;

function xml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const plistPath = (sys: HostSystem, label: string) => join(sys.launchDaemons, `${label}.plist`);

/** The VM's daemon: `limactl start --foreground` as the owner, kept alive, without a login (probe, 2026-12-11). */
export function vmPlistText(l: VmLayout, limactl: string, path: string, level: number): string {
  const s = (v: string) => `<string>${xml(v)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${VM_MARKER} (${levelMarker(level)}; egon host absent of the last project with instance removes it) -->
<plist version="1.0">
<dict>
  <key>Label</key>${s(VM_LABEL)}
  <key>ProgramArguments</key><array>${s(limactl)}${s('start')}${s('--foreground')}${s('--tty=false')}${s(VM_NAME)}</array>
  <key>UserName</key>${s(VM_OWNER)}
  <key>GroupName</key>${s(VM_OWNER)}
  <key>WorkingDirectory</key>${s(l.home)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${s(path)}<key>HOME</key>${s(l.home)}<key>LIMA_HOME</key>${s(l.lima)}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>ExitTimeOut</key><integer>${VM_EXIT_S}</integer>
  <key>Umask</key>${s('077')}
  <key>StandardOutPath</key>${s(join(l.state, 'vm.log'))}
  <key>StandardErrorPath</key>${s(join(l.state, 'vm.log'))}
</dict>
</plist>
`;
}

/** The night's prune, as the owner, on Homebrew's node. */
export function vmNightPlistText(l: VmLayout, node: string, path: string, level: number): string {
  const s = (v: string) => `<string>${xml(v)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${VM_MARKER} (${levelMarker(level)}; egon host absent of the last project with instance removes it) -->
<plist version="1.0">
<dict>
  <key>Label</key>${s(VM_NIGHT_LABEL)}
  <key>ProgramArguments</key><array>${s(node)}${s(l.night)}${s(l.root)}</array>
  <key>UserName</key>${s(VM_OWNER)}
  <key>GroupName</key>${s(VM_OWNER)}
  <key>WorkingDirectory</key>${s(l.home)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${s(path)}<key>HOME</key>${s(l.home)}<key>LIMA_HOME</key>${s(l.lima)}</dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${VM_NIGHT_AT.hour}</integer><key>Minute</key><integer>${VM_NIGHT_AT.minute}</integer></dict>
  <key>Umask</key>${s('022')}
  <key>StandardOutPath</key>${s(join(l.state, 'night-launchd.log'))}
  <key>StandardErrorPath</key>${s(join(l.state, 'night-launchd.log'))}
</dict>
</plist>
`;
}

/** The size and forwards the VM has now, from its lima.yaml; undefined before it exists. */
export interface VmNow extends VmSize {
  readonly forwards: readonly string[];
}

/** `4GiB`, `1536MiB`, `4` (GiB, as limactl's flags write it) in MiB; NaN for anything else. */
function mib(value: unknown): number {
  const m = typeof value === 'string' || typeof value === 'number' ? /^([0-9]+(?:\.[0-9]+)?)\s*(GiB|MiB|G|M)?$/.exec(String(value)) : null;
  if (!m) return Number.NaN;
  return Math.round(Number(m[1]) * (m[2] === 'MiB' || m[2] === 'M' ? 1 : 1024));
}

/** A forward as egon writes and compares it: `<guest socket> -> <host socket>`. */
const forward = (guest: string, host: string) => `${guest} -> ${host}`;

export function parseLimaYaml(text: string): VmNow | undefined {
  const raw = parseYaml(text, 'lima.yaml');
  if (!isMap(raw)) return undefined;
  const forwards = Array.isArray(raw['portForwards'])
    ? raw['portForwards'].flatMap((f) => (isMap(f) && typeof f['guestSocket'] === 'string' && typeof f['hostSocket'] === 'string' ? [forward(f['guestSocket'], f['hostSocket'])] : []))
    : [];
  return { cpus: Number(raw['cpus']), memoryMiB: mib(raw['memory']), diskMiB: mib(raw['disk']), forwards };
}

/** lima.yaml, read as the VM's owner: it lies in the owner's home, where root never follows a link. */
async function readVmNow(ctx: Ctx, sys: HostSystem, l: VmLayout): Promise<VmNow | undefined> {
  if (!existsSync(l.limaYaml)) return undefined;
  const r = await sys.runner('/bin/cat', [l.limaYaml], { env: { PATH: '/usr/bin:/bin' }, timeoutMs: 30_000, asUser: { user: VM_OWNER, sudo: ctx.config.bins.sudo } });
  if (r.code !== 0) throw new Failure(`reading ${l.limaYaml} as ${VM_OWNER}: ${r.stderr.trim()}`);
  return parseLimaYaml(r.stdout);
}

/** What install recorded, every project of the Mac in the VM. */
export function readVmProjects(l: VmLayout): VmProject[] {
  return vmRecords(l).projects;
}

/** The records, and the files under projects/ that are none: install and absent refuse while one is there. */
export function vmRecords(l: VmLayout): { projects: VmProject[]; broken: string[] } {
  if (!existsSync(l.projects)) return { projects: [], broken: [] };
  const out: VmProject[] = [];
  const broken: string[] = [];
  for (const name of readdirSync(l.projects).filter((n) => n.endsWith('.json')).sort()) {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(l.projects, name), 'utf8'));
      const r = raw as Partial<VmProject> & { instance?: Partial<Instance> };
      const i = r.instance;
      if (typeof r.project === 'string' && `${r.project}.json` === name && typeof r.uid === 'number' && i && typeof i.cpus === 'number' && typeof i.memoryMiB === 'number' && typeof i.diskMiB === 'number') {
        out.push({ project: r.project, uid: r.uid, instance: { cpus: i.cpus, memoryMiB: i.memoryMiB, diskMiB: i.diskMiB } });
      } else broken.push(join(l.projects, name));
    } catch {
      // root's own file, written whole: unreadable only by hand. Sized without it, the VM would
      // lose that project's forward, or be deleted as if the last project left it.
      broken.push(join(l.projects, name));
    }
  }
  return { projects: out, broken };
}

function brokenItems(l: VmLayout): InstallItem[] {
  return vmRecords(l).broken.map((path) => ({ title: 'a record of the VM', path, state: 'refuse' as const, about: "egon cannot read it as one of its records; the VM's size and forwards come from every record: fix it, or remove it with its project" }));
}

/**
 * The forwards of these projects: root's socket of each in the VM (egon-vm.sh), never the
 * daemon's own in /run/user/, which the project controls (review, 2026-12-11), into its folder
 * on the Mac.
 */
export function vmForwards(l: VmLayout, projects: readonly Pick<VmProject, 'project'>[]): string[] {
  return [...projects].sort((a, b) => a.project.localeCompare(b.project)).map((p) => forward(`/run/egon/${p.project}/docker.sock`, join(l.sock, p.project, 'docker.sock')));
}

/**
 * The yq expressions that give the VM this size and these forwards (limactl create and edit),
 * and leave out what Lima's docker template does for its own user: a rootless daemon set up at
 * every boot, and the probe that waits for it. Lima's user is sudo's in the VM; a daemon of its
 * own would be one more socket to aim a link at.
 */
export function vmSets(size: VmSize, forwards: readonly string[]): string[] {
  const list = forwards.map((f) => {
    const [guest, host] = f.split(' -> ');
    return { guestSocket: guest, hostSocket: host };
  });
  return [
    `.cpus = ${size.cpus}`,
    `.memory = "${formatSize(size.memoryMiB)}"`,
    `.disk = "${formatSize(size.diskMiB)}"`,
    `.portForwards = ${JSON.stringify(list)}`,
    '.provision |= map(select(.mode != "user"))',
    '.probes = []',
  ];
}

/**
 * limactl failed. `code` 255 is mostly ssh's own (the connection, not the command in the VM),
 * though a command in the VM may end with 255 too: egon-vm.sh says `egon-vm:` on stderr then.
 */
export class LimaFailure extends Failure {
  readonly code: number | null;
  readonly stderr: string;
  constructor(message: string, code: number | null, stderr: string) {
    super(message);
    this.code = code;
    this.stderr = stderr;
  }
}

/** How long install waits between two tries of a session the VM dropped; tests set 0. */
export const vmRetry = { pauseMs: 10_000 };

/** limactl as the VM's owner, in its home (rsync in `limactl copy` needs a folder it may read). */
async function lima(ctx: Ctx, sys: HostSystem, l: VmLayout, args: readonly string[], timeoutMs = 600_000, input?: string): Promise<string> {
  const limactl = onPath(sys, 'limactl');
  if (!limactl) throw new Failure(`limactl is not on ${sys.path}: brew install lima`);
  const r = await sys.runner(limactl, args, {
    cwd: l.home,
    env: { PATH: sys.path, HOME: l.home, LIMA_HOME: l.lima },
    timeoutMs,
    asUser: { user: VM_OWNER, sudo: ctx.config.bins.sudo },
    ...(input === undefined ? {} : { input }),
  });
  if (r.code !== 0) throw new LimaFailure(`limactl ${args.join(' ')} as ${VM_OWNER} failed (exit ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`, r.code, r.stderr);
  return r.stdout;
}

/** The VM's status as limactl says it: Running, Stopped, or '' when there is none. */
async function vmStatus(ctx: Ctx, sys: HostSystem, l: VmLayout): Promise<string> {
  if (!existsSync(l.limaYaml)) return '';
  return (await lima(ctx, sys, l, ['list', '--format', '{{.Status}}', VM_NAME], 60_000)).trim();
}

/**
 * Whether the VM takes a command: Lima says Running as soon as its host agent is up, while the
 * VM may still boot and its ssh refuse (live on the Mac mini, 2026-12-12: "Connection refused").
 */
async function vmReady(ctx: Ctx, sys: HostSystem, l: VmLayout): Promise<boolean> {
  if ((await vmStatus(ctx, sys, l)) !== 'Running') return false;
  const limactl = onPath(sys, 'limactl');
  if (!limactl) return false;
  const r = await sys.runner(limactl, ['shell', '--workdir', '/', VM_NAME, '--', 'true'], {
    cwd: l.home,
    env: { PATH: sys.path, HOME: l.home, LIMA_HOME: l.lima },
    timeoutMs: 60_000,
    asUser: { user: VM_OWNER, sudo: ctx.config.bins.sudo },
  });
  return r.code === 0;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `check` passes, at most `seconds` of real time: a check may itself take a while. */
async function waitFor(l: VmLayout, what: string, seconds: number, check: () => Promise<boolean> | boolean): Promise<void> {
  const deadline = Date.now() + seconds * 1_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(2_000);
  }
  throw new Failure(`${what} was not ready within ${seconds} s; see ${VM_LABEL}'s log in ${l.state}`);
}

async function jobLoaded(sys: HostSystem, label: string): Promise<boolean> {
  return (await shRun(sys, 'launchctl', ['print', `system/${label}`])).code === 0;
}

/** Stops the VM: its daemon out of launchd, then until limactl says Stopped. */
async function stopVm(ctx: Ctx, sys: HostSystem, l: VmLayout): Promise<void> {
  if (await jobLoaded(sys, VM_LABEL)) await sh(sys, 'launchctl', ['bootout', `system/${VM_LABEL}`]);
  try {
    await waitFor(l, 'the stop of the VM', VM_EXIT_S + 30, async () => (await vmStatus(ctx, sys, l)) !== 'Running');
  } catch {
    await lima(ctx, sys, l, ['stop', '--force', VM_NAME]);
  }
}

/** Starts the VM again through its daemon, where its plist is there and launchd does not have it. */
async function startVm(sys: HostSystem): Promise<void> {
  const path = plistPath(sys, VM_LABEL);
  if (existsSync(path) && !(await jobLoaded(sys, VM_LABEL))) await sh(sys, 'launchctl', ['bootstrap', 'system', path]);
}

/**
 * Runs egon-vm.sh in the VM as root, the script on stdin: a fixed path in the VM's /tmp could be
 * a project user's file first (review, 2026-12-11).
 */
async function inVm(ctx: Ctx, sys: HostSystem, l: VmLayout, args: readonly string[]): Promise<string> {
  return lima(ctx, sys, l, ['shell', '--workdir', '/', VM_NAME, '--', 'sudo', 'sh', '-s', '--', ...args], 900_000, readFileSync(l.script, 'utf8'));
}

/** The number a copy of a template carries (`# egon-vm 1`, `// egon-vm-night 1`); 0 for none. */
function scriptNumber(text: string, name: string): number {
  const m = new RegExp(`^(?:#|//) ${name} ([0-9]+)$`, 'm').exec(text);
  return m ? Number(m[1]) : 0;
}

/** A template copied to root's file; a newer release's copy stays. */
function scriptItem(ctx: Ctx, sys: HostSystem, template: string, name: string, path: string, mode: number, title: string): InstallItem {
  const text = readFileSync(join(ctx.config.pluginRoot, 'templates', template), 'utf8');
  const there = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  const thing = { title, path, about: "root's, from this release of egon" };
  if (there === text) return { ...thing, state: 'keep' };
  if (there !== undefined && scriptNumber(there, name) > scriptNumber(text, name)) return { ...thing, state: 'keep', why: `a newer release's, ${name} ${scriptNumber(there, name)}` };
  return { ...thing, state: 'make', apply: async () => writeSafely(sys, path, text, mode, 'root:wheel') };
}

/** Whether a folder carries the ACL that gives the project's group the socket Lima makes in it. */
async function hasAcl(sys: HostSystem, dir: string, group: string): Promise<boolean> {
  const r = await shRun(sys, 'ls', ['-led', dir]);
  return r.code === 0 && new RegExp(`group:${group} allow [^\\n]*file_inherit`).test(r.stdout);
}

export interface VmInstallOptions {
  /** The project's group ID: there now, or once install made it. */
  readonly gid: () => Promise<number>;
  /** The group ID install will give the project, for the plan before it exists. */
  readonly plannedGid?: number;
  /** The IDs of the VM's owner, should install make its user or its group: the group's kept where it is egon's. */
  readonly ownerIds?: { readonly uid: number; readonly gid: number };
  /** Whether the owner's user exists, and whether it carries egon's marker. */
  readonly owner: VmOwnerState;
  readonly folder: (title: string, path: string, owner: string, mode: number) => InstallItem;
}

/** What install sets up for a project with `instance`: the VM, the project's daemon, the night (§2.12). */
export async function vmInstallItems(ctx: Ctx, sys: HostSystem, p: Project, instance: Instance, o: VmInstallOptions): Promise<InstallItem[]> {
  const l = vmLayout(ctx.config.hostRoot);
  const items: InstallItem[] = [];
  const brew = onPath(sys, 'brew');
  const level = releaseHostLevel(ctx.config.pluginRoot);
  const broken = brokenItems(l);
  if (broken.length > 0) return broken;
  for (const [kind, state] of [['user', o.owner.user], ['group', o.owner.group]] as const) {
    if (state === 'foreign') items.push({ title: `${kind} ${VM_OWNER}`, state: 'refuse', about: "it exists without egon's marker; egon never touches it" });
  }
  if (items.length > 0) return items;

  // The VM's owner: a hidden user and group of their own, without login (as the project's users);
  // each made where it is missing, so a half-made owner is finished, never refused.
  if (o.owner.user === 'missing' || o.owner.group === 'missing') {
    if (o.ownerIds === undefined) return [{ title: `user ${VM_OWNER}`, state: 'refuse', about: 'no free ID from 450 to 499' }];
    const uid = String(o.ownerIds.uid);
    const gid = String(o.ownerIds.gid);
    const { user, group } = o.owner;
    items.push({
      title: `${VM_OWNER}, the owner of egon's Docker VM`,
      about: `${[user === 'missing' ? `user (ID ${uid})` : '', group === 'missing' ? `group (ID ${gid})` : ''].filter((w) => w !== '').join(' and ')}, hidden and without login`,
      state: 'make',
      apply: async () => {
        if (group === 'missing') {
          await sh(sys, 'dscl', ['.', '-create', `/Groups/${VM_OWNER}`]);
          for (const [k, v] of [['Comment', VM_MARKER], ['PrimaryGroupID', gid], ['RealName', "egon's Docker VM"], ['Password', '*']] as const) await sh(sys, 'dscl', ['.', '-create', `/Groups/${VM_OWNER}`, k, v]);
          // A user of egon's from a half-made owner: its group now.
          if (user === 'ours') await sh(sys, 'dscl', ['.', '-create', `/Users/${VM_OWNER}`, 'PrimaryGroupID', gid]);
        }
        if (user === 'missing') await sh(sys, 'dscl', ['.', '-create', `/Users/${VM_OWNER}`]);
        for (const [k, v] of [
          ['Comment', VM_MARKER],
          ['UniqueID', uid],
          ['PrimaryGroupID', gid],
          ['UserShell', '/usr/bin/false'],
          ['NFSHomeDirectory', l.home],
          ['RealName', "egon's Docker VM"],
          ['Password', '*'],
          ['IsHidden', '1'],
        ] as const) {
          if (user === 'missing') await sh(sys, 'dscl', ['.', '-create', `/Users/${VM_OWNER}`, k, v]);
        }
        await sh(sys, 'dscacheutil', ['-flushcache']);
      },
    });
  } else items.push({ title: `${VM_OWNER}, the owner of egon's Docker VM`, state: 'keep' });

  // Its folders: nobody but the owner reads the VM's files; each project's socket in a folder of
  // its group, whose inheritable ACL gives the group the socket Lima makes 0600 (probe).
  const owner = `${VM_OWNER}:${VM_OWNER}`;
  const sockDir = join(l.sock, p.project);
  items.push(o.folder("the Docker VM's folder", l.root, 'root:wheel', 0o755));
  items.push(o.folder("the home of the VM's owner", l.home, owner, 0o700));
  // LIMA_HOME in the owner's home: made by the owner, so a link there reaches nothing of root's.
  items.push({
    title: "Lima's folder",
    path: l.lima,
    about: `${VM_OWNER}'s, made by ${VM_OWNER}`,
    state: existsSync(l.lima) ? 'keep' : 'make',
    apply: async () => {
      const r = await sys.runner('/bin/mkdir', ['-p', '-m', '700', l.lima], { env: { PATH: '/usr/bin:/bin' }, timeoutMs: 30_000, asUser: { user: VM_OWNER, sudo: ctx.config.bins.sudo } });
      if (r.code !== 0) throw new Failure(`mkdir ${l.lima} as ${VM_OWNER}: ${r.stderr.trim()}`);
    },
  });
  items.push(o.folder("the folder of the VM's reports", l.state, owner, 0o755));
  items.push(o.folder("the folder of the VM's records", l.projects, 'root:wheel', 0o755));
  items.push(o.folder("the folder of the VM's sockets", l.sock, 'root:wheel', 0o755));
  items.push(o.folder("the folder of the project's socket", sockDir, `${VM_OWNER}:${p.group}`, 0o750));
  const acl = { title: "the agent's way to the project's socket", path: sockDir, about: `an ACL that gives ${p.group} the socket in it` };
  if (existsSync(sockDir) && (await hasAcl(sys, sockDir, p.group))) items.push({ ...acl, state: 'keep' });
  else items.push({ ...acl, state: 'make', apply: async () => void (await sh(sys, 'chmod', ['+a', `group:${p.group} allow read,write,append,file_inherit,only_inherit`, sockDir])) });
  items.push(scriptItem(ctx, sys, 'egon-vm.sh', 'egon-vm', l.script, 0o644, 'the script that runs in the VM'));
  items.push(scriptItem(ctx, sys, 'egon-vm-night.mjs', 'egon-vm-night', l.night, 0o755, "the script of the VM's nightly prune"));

  // What install records of the project; the VM's size and forwards come from all records.
  const recordPath = join(l.projects, `${p.project}.json`);
  const others = readVmProjects(l).filter((v) => v.project !== p.project);
  const recordOf = (gid: number): VmProject => ({ project: p.project, uid: vmUid(gid), instance });
  const mine = readVmProjects(l).find((v) => v.project === p.project);
  const planned = o.plannedGid !== undefined ? recordOf(o.plannedGid) : mine;
  const recordText = (r: VmProject) => `${JSON.stringify(r, null, 2)}\n`;
  const sameRecord = mine !== undefined && planned !== undefined && JSON.stringify(mine) === JSON.stringify(planned);
  items.push({
    title: "the project's record of the VM",
    path: recordPath,
    about: `${p.project} in the VM as ${vmUser(p.project)}, ${sizeLine({ ...instance })}`,
    state: sameRecord ? 'keep' : 'make',
    apply: async () => writeSafely(sys, recordPath, recordText(recordOf(await o.gid())), 0o644, 'root:wheel'),
  });

  // The VM: made with its size and forwards, or changed with a restart (a forward takes effect
  // only at a start; Lima grows a disk and never shrinks it).
  const now = await readVmNow(ctx, sys, l);
  const all = [...others, ...(planned ? [planned] : [])];
  const want = (projects: readonly VmProject[], current?: VmNow): { size: VmSize; forwards: string[] } => {
    const size = vmSize(projects);
    return { size: { ...size, diskMiB: Math.max(size.diskMiB, current && Number.isFinite(current.diskMiB) ? current.diskMiB : 0) }, forwards: vmForwards(l, projects) };
  };
  const target = want(all, now);
  // Never larger than the Mac: the VM would fail at every start, launchd starting it again and
  // again, and every project's Docker gone with it (review, 2026-12-12).
  const mac = (await shRun(sys, 'sysctl', ['-n', 'hw.ncpu', 'hw.memsize'])).stdout.trim().split('\n').map(Number);
  const [cpus, memBytes] = [mac[0] ?? Number.NaN, mac[1] ?? Number.NaN];
  if (Number.isFinite(cpus) && cpus > 0 && target.size.cpus > cpus) {
    items.push({ title: `the VM ${VM_NAME} with ${target.size.cpus} CPUs`, state: 'refuse', about: `this Mac has ${cpus}: set a smaller instance.cpus in the profile` });
  }
  // macOS keeps 2 GiB for itself.
  const macMiB = Number.isFinite(memBytes) && memBytes > 0 ? Math.floor(memBytes / 1024 / 1024) - 2048 : Number.NaN;
  if (Number.isFinite(macMiB) && target.size.memoryMiB > macMiB) {
    items.push({ title: `the VM ${VM_NAME} with ${formatSize(target.size.memoryMiB)} memory`, state: 'refuse', about: `this Mac has ${formatSize(macMiB + 2048)}, and macOS keeps 2GiB: set a smaller instance.memory in the profiles of its projects` });
  }
  const atApply = async () => want([...others, recordOf(await o.gid())], await readVmNow(ctx, sys, l));
  if (!now) {
    items.push({
      title: `the VM ${VM_NAME}`,
      about: `Lima's rootless docker template, no mounts, ${sizeLine(target.size)}; downloads an image the first time`,
      state: 'make',
      apply: async () => {
        const t = await atApply();
        await lima(ctx, sys, l, ['create', '--tty=false', `--name=${VM_NAME}`, '--mount-none', ...vmSets(t.size, t.forwards).flatMap((e) => ['--set', e]), 'template://docker'], 1_800_000);
      },
    });
  } else {
    const differs = now.cpus !== target.size.cpus || now.memoryMiB !== target.size.memoryMiB || now.diskMiB !== target.size.diskMiB || now.forwards.join('\n') !== target.forwards.join('\n');
    if (!differs) items.push({ title: `the VM ${VM_NAME}`, state: 'keep', why: sizeLine(now) });
    else {
      items.push({
        title: `the VM ${VM_NAME}, restarted`,
        about: `${sizeLine(now)} → ${sizeLine(target.size)}${now.forwards.length !== target.forwards.length ? `, ${target.forwards.length} project socket(s)` : ''}; the instances that are up in it stop`,
        state: 'make',
        apply: async () => {
          const t = await atApply();
          await stopVm(ctx, sys, l);
          // A failed edit leaves the VM as it was: started again, every project's Docker with it.
          try {
            await lima(ctx, sys, l, ['edit', '--tty=false', VM_NAME, ...vmSets(t.size, t.forwards).flatMap((e) => ['--set', e])]);
          } finally {
            await startVm(sys);
          }
        },
      });
    }
  }

  // The VM's daemon: written anew where it differs, loaded where it is not.
  const limactl = onPath(sys, 'limactl') ?? '/opt/homebrew/bin/limactl';
  const vmPlist = vmPlistText(l, limactl, sys.path, level);
  const vmLoaded = await jobLoaded(sys, VM_LABEL);
  const rewrite = vmLoaded && existsSync(plistPath(sys, VM_LABEL)) && readFileSync(plistPath(sys, VM_LABEL), 'utf8') !== vmPlist;
  items.push(...daemonItems(sys, VM_LABEL, vmPlist, { title: 'the service that keeps the VM running', about: `limactl start --foreground ${VM_NAME} as ${VM_OWNER}, kept running${rewrite ? '; written anew, so the VM restarts and the instances that are up in it stop' : ''}`, verbatim: [`limactl start --foreground ${VM_NAME}`] }, vmLoaded, level, () => stopVm(ctx, sys, l)));

  // The project's daemon in the VM: there when the VM says so (its way answers as Lima's user);
  // the socket on the Mac proves nothing, Lima makes it at every start.
  const sock = join(sockDir, 'docker.sock');
  const there = now !== undefined && (await vmReady(ctx, sys, l)) && /^ok /m.test(await inVm(ctx, sys, l, ['check', vmUser(p.project)]));
  items.push({
    title: "the project's Docker daemon",
    about: `${vmUser(p.project)} in the VM with a rootless daemon, its socket at ${sock}`,
    verbatim: [sock],
    state: there ? 'keep' : 'make',
    ...(there ? { why: 'it answers; set up again, which changes nothing that is right' } : {}),
    apply: async () => {
      const gid = await o.gid();
      // A VM's first boot provisions it (Docker, cloud-init), and that may drop an ssh session
      // that already ran: exit 255 without a word (Mac Studio, 2026-12-12). setup runs again from
      // the start without harm (a lock in the VM lets a second run wait for a first one that
      // still goes on), so setup and check go again once the VM takes a command, until the same
      // 15 minutes a first boot gets.
      const deadline = Date.now() + 900_000;
      let checked = '';
      for (;;) {
        await waitFor(l, 'the VM', 900, () => vmReady(ctx, sys, l));
        try {
          await inVm(ctx, sys, l, ['setup', vmUser(p.project), String(vmUid(gid)), buildCacheCap(instance)]);
          checked = await inVm(ctx, sys, l, ['check', vmUser(p.project)]);
          break;
        } catch (error) {
          const dropped = error instanceof LimaFailure && error.code === 255 && !/egon-vm:/.test(error.stderr);
          if (!dropped || Date.now() >= deadline) throw error;
          await sleep(vmRetry.pauseMs);
        }
      }
      if (!/^ok /m.test(checked)) throw new Failure(`${vmUser(p.project)}'s daemon does not answer through /run/egon/${p.project}/docker.sock in the VM after its setup`);
    },
  });

  // The night's prune, as the owner, on Homebrew's node (§2.12).
  if (brew) {
    const night = vmNightPlistText(l, join(brew, '..', 'node'), sys.path, level);
    items.push(...daemonItems(sys, VM_NIGHT_LABEL, night, { title: 'the nightly prune of the VM', about: `every night at ${String(VM_NIGHT_AT.hour).padStart(2, '0')}:${String(VM_NIGHT_AT.minute).padStart(2, '0')} the prune in every project's daemon` }, await jobLoaded(sys, VM_NIGHT_LABEL), level));
  }
  return items;
}

/** A LaunchDaemon of egon's VM: the plist written where it differs, then loaded. */
function daemonItems(sys: HostSystem, label: string, text: string, shown: Thing, isLoaded: boolean, level: number, stop?: () => Promise<void>): InstallItem[] {
  const path = plistPath(sys, label);
  const thing = { ...shown, path };
  const same = existsSync(path) && readFileSync(path, 'utf8') === text;
  if (same && isLoaded) return [{ ...thing, state: 'keep' }];
  // A newer release's plist stays, as a newer script does: an older egon would set the Mac back
  // and restart the VM under the other projects.
  if (existsSync(path) && plistLevel(path) > level) {
    return [{ ...thing, state: 'keep', why: `a newer release's, level ${plistLevel(path)}`, ...(isLoaded ? {} : { apply: async () => void (await sh(sys, 'launchctl', ['bootstrap', 'system', path])) }) }];
  }
  return [
    {
      ...thing,
      state: 'make',
      apply: async () => {
        if (!same) {
          // The VM's daemon: bootout only sends TERM; a new start must wait for the old VM's end.
          if (stop) await stop();
          else if (await jobLoaded(sys, label)) await sh(sys, 'launchctl', ['bootout', `system/${label}`]);
          await writeSafely(sys, path, text, 0o644, 'root:wheel');
          await sh(sys, 'plutil', ['-lint', path]);
        }
        if (!(await jobLoaded(sys, label))) await sh(sys, 'launchctl', ['bootstrap', 'system', path]);
      },
    },
  ];
}

/** What absent of a project takes away of the VM; the VM itself with the last project in it (§2.12). */
export async function vmAbsentItems(ctx: Ctx, sys: HostSystem, p: Project): Promise<InstallItem[]> {
  const l = vmLayout(ctx.config.hostRoot);
  const recordPath = join(l.projects, `${p.project}.json`);
  const sockDir = join(l.sock, p.project);
  if (!existsSync(recordPath) && !existsSync(sockDir)) return [];
  const items: InstallItem[] = brokenItems(l);
  if (items.length > 0) return items;
  const others = readVmProjects(l).filter((v) => v.project !== p.project);
  const now = await readVmNow(ctx, sys, l);

  if (others.length > 0) {
    if (now) {
      items.push({
        title: "the project's Docker daemon",
        about: `${vmUser(p.project)} in the VM, with its daemon, images, volumes and build cache`,
        state: 'make',
        apply: async () => {
          // Left in a stopped VM, its daemon would start at every boot and hold its ID.
          await startVm(sys);
          await waitFor(l, 'the VM', 900, () => vmReady(ctx, sys, l));
          await inVm(ctx, sys, l, ['remove', vmUser(p.project)]);
        },
      });
    }
    items.push({ title: "the project's record of the VM", path: recordPath, state: 'make', apply: async () => rmSync(recordPath, { force: true }) });
    items.push({ title: "the folder of the project's socket", path: sockDir, state: 'make', apply: async () => rmSync(sockDir, { recursive: true, force: true }) });
    if (now) {
      const size = vmSize(others);
      const target = { ...size, diskMiB: Math.max(size.diskMiB, Number.isFinite(now.diskMiB) ? now.diskMiB : 0) };
      items.push({
        title: `the VM ${VM_NAME}, restarted`,
        about: `${sizeLine(now)} → ${sizeLine(target)} (the disk stays); the instances that are up in it stop`,
        stays: true,
        state: 'make',
        apply: async () => {
          await stopVm(ctx, sys, l);
          try {
            await lima(ctx, sys, l, ['edit', '--tty=false', VM_NAME, ...vmSets(target, vmForwards(l, others)).flatMap((e) => ['--set', e])]);
          } finally {
            await startVm(sys);
          }
        },
      });
    }
    return items;
  }

  // The last project in the VM: the VM, its daemons, its owner and its folder go.
  for (const label of [VM_NIGHT_LABEL, VM_LABEL]) {
    if (await jobLoaded(sys, label)) items.push({ title: `the daemon ${label}`, about: 'out of launchd', state: 'make', apply: async () => void (await sh(sys, 'launchctl', ['bootout', `system/${label}`])) });
  }
  if (now) {
    items.push({
      title: `the VM ${VM_NAME}`,
      about: 'with everything in it',
      state: 'make',
      apply: async () => {
        await stopVm(ctx, sys, l);
        await lima(ctx, sys, l, ['delete', '--force', VM_NAME]);
      },
    });
  }
  for (const label of [VM_NIGHT_LABEL, VM_LABEL]) {
    const path = plistPath(sys, label);
    const title = `the LaunchDaemon ${label}`;
    if (!existsSync(path)) continue;
    if (readFileSync(path, 'utf8').includes(VM_MARKER)) items.push({ title, path, state: 'make', apply: async () => rmSync(path, { force: true }) });
    else items.push({ title, path, state: 'refuse', about: 'it carries no marker of egon; egon leaves it' });
  }
  const comment = async (kind: 'Users' | 'Groups') => (await shRun(sys, 'dscl', ['.', '-read', `/${kind}/${VM_OWNER}`, 'Comment'])).stdout.trim();
  if ((await comment('Users')).endsWith(VM_MARKER)) {
    items.push({ title: `processes of ${VM_OWNER}`, state: 'make', apply: async () => void (await shRun(sys, 'pkill', ['-KILL', '-u', VM_OWNER])) });
    items.push({ title: `user ${VM_OWNER}`, state: 'make', apply: async () => void (await sh(sys, 'dscl', ['.', '-delete', `/Users/${VM_OWNER}`])) });
  }
  if ((await comment('Groups')).endsWith(VM_MARKER)) items.push({ title: `group ${VM_OWNER}`, state: 'make', apply: async () => void (await sh(sys, 'dscl', ['.', '-delete', `/Groups/${VM_OWNER}`])) });
  if (existsSync(l.root)) items.push({ title: "the Docker VM's folder", path: l.root, about: "with the VM's disk and its reports", state: 'make', apply: async () => rmSync(l.root, { recursive: true, force: true }) });
  return items;
}

export type OwnerPart = 'ours' | 'missing' | 'foreign';
export interface VmOwnerState {
  readonly user: OwnerPart;
  readonly group: OwnerPart;
  /** The group's ID, where egon made it, and whether no user has that number. */
  readonly gid?: number;
  readonly gidFreeAsUid?: boolean;
}

/** The VM's owner on this Mac, user and group each: egon's, missing, or a name someone else has. */
export async function vmOwnerState(sys: HostSystem): Promise<VmOwnerState> {
  const used = await accounts(sys);
  const part = async (kind: 'Users' | 'Groups', there: boolean): Promise<OwnerPart> => {
    if (!there) return 'missing';
    const r = await shRun(sys, 'dscl', ['.', '-read', `/${kind}/${VM_OWNER}`, 'Comment']);
    return r.code === 0 && r.stdout.trim().endsWith(VM_MARKER) ? 'ours' : 'foreign';
  };
  const group = await part('Groups', used.groups.has(VM_OWNER));
  const gid = group === 'ours' ? Number((await sh(sys, 'dscl', ['.', '-read', `/Groups/${VM_OWNER}`, 'PrimaryGroupID'])).replace(/^PrimaryGroupID:\s*/, '').trim()) : undefined;
  // Whether a user may get the group's number as its own: no user has it yet.
  const uids = new Set((await sh(sys, 'dscl', ['.', '-list', '/Users', 'UniqueID'])).split('\n').map((line) => line.trim().split(/\s+/)[1]));
  return {
    user: await part('Users', used.users.has(VM_OWNER)),
    group,
    ...(gid !== undefined && Number.isInteger(gid) ? { gid, gidFreeAsUid: !uids.has(String(gid)) } : {}),
  };
}

/** egon's Docker VM as `egon host list` shows it, one fact per line, from what every user may read; undefined without one. */
export async function vmFacts(ctx: Ctx, sys: HostSystem): Promise<string[] | undefined> {
  const l = vmLayout(ctx.config.hostRoot);
  const projects = readVmProjects(l);
  if (projects.length === 0 && !existsSync(plistPath(sys, VM_LABEL))) return undefined;
  const facts = [`${VM_LABEL} ${(await jobLoaded(sys, VM_LABEL)) ? 'loaded' : 'not loaded'}`, `sized for ${projects.map((p) => p.project).join(', ') || 'no project'}`, sizeLine(vmSize(projects))];
  const night = readVmStatus(l.status);
  if (!night) facts.push('no nightly prune yet');
  else {
    facts.push(`last prune ${night.at.slice(0, 16).replace('T', ' ')} UTC: ${night.failed.length > 0 ? `failed for ${night.failed.map((f) => `${f.project} (${f.step})`).join(', ')}` : 'ok'}`);
    if (night.failed.length > 0) facts.push(`see ${l.log}`);
    if (night.disk) facts.push(`${Math.floor((night.disk.free / night.disk.total) * 100)} % of the disk free`);
  }
  return facts;
}
