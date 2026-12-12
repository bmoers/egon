// egon's Docker VM on an autonomous Mac (ADR-010 §2.12): one Lima VM for all projects, owned by a
// hidden user of egon's, with a rootless Docker daemon per project whose socket Lima forwards into
// a folder of the project's group. `egon host` sets it up; doctor and the run read what lies here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vmRoot } from './agent.ts';
import { formatSize, type Instance } from './profile.ts';

/** The VM's owner on the Mac, a hidden user and group of its own; its marker in the directory. */
export const VM_OWNER = '_egon_vm';
export const VM_MARKER = 'egon:vm';
/** The Lima instance. */
export const VM_NAME = 'egon';
/** The LaunchDaemon that keeps the VM running, and the nightly prune. */
export const VM_LABEL = 'works.egon.vm';
export const VM_NIGHT_LABEL = 'works.egon.vm-night';
/** After the job of the tools (03:30), which may update what this one runs on. */
export const VM_NIGHT_AT = { hour: 4, minute: 15 } as const;
/** What the VM and its daemons need besides the instances (Boris, 2026-12-11). */
export const VM_BASE: Pick<Instance, 'memoryMiB' | 'diskMiB'> = { memoryMiB: 1024, diskMiB: 10 * 1024 };
/** Below a tenth free, the night prunes images and the build cache too, and doctor warns. */
export const VM_LOW_SHARE = 0.1;

export interface VmLayout {
  /** `<hostRoot>/_vm`: root's, 0755. */
  readonly root: string;
  /** The owner's home, 0700: LIMA_HOME below it. */
  readonly home: string;
  readonly lima: string;
  /** The VM's lima.yaml, which root reads to see its size and forwards. */
  readonly limaYaml: string;
  /** `sock/<project>/docker.sock`: root's folder, one per project of the owner's and the project's group. */
  readonly sock: string;
  /** What install recorded per project: `projects/<project>.json`, root's. */
  readonly projects: string;
  /** The night's report and log: the owner's, readable by everyone. */
  readonly state: string;
  readonly status: string;
  readonly log: string;
  /** The script that runs in the VM (setup, remove, prune) and the night's job: root's. */
  readonly script: string;
  readonly night: string;
}

export function vmLayout(hostRoot: string): VmLayout {
  const root = vmRoot(hostRoot);
  const home = join(root, 'home');
  const lima = join(home, 'lima');
  const state = join(root, 'state');
  return {
    root,
    home,
    lima,
    limaYaml: join(lima, VM_NAME, 'lima.yaml'),
    sock: join(root, 'sock'),
    projects: join(root, 'projects'),
    state,
    status: join(state, 'status.json'),
    log: join(state, 'night.log'),
    script: join(root, 'egon-vm.sh'),
    night: join(root, 'egon-vm-night.mjs'),
  };
}

/** The project's user in the VM. */
export function vmUser(project: string): string {
  return `egon-${project}`;
}

/**
 * The project's user ID in the VM: fixed by its group on the Mac (450 to 499, unique there), so
 * it is the same at every install, and a user of egon's left on it by a project taken away while
 * the VM was down is found and removed (egon-vm.sh setup). The forwards do not depend on it: they
 * go to root's /run/egon/<project>/docker.sock.
 */
export function vmUid(gid: number): number {
  return 10_000 + gid;
}

/** What install recorded of a project in the VM. */
export interface VmProject {
  readonly project: string;
  readonly uid: number;
  readonly instance: Instance;
}

export interface VmSize {
  readonly cpus: number;
  readonly memoryMiB: number;
  readonly diskMiB: number;
}

/** The VM for these projects: memory and disk the base plus the sum, the CPUs the most one needs (§2.12). */
export function vmSize(projects: readonly Pick<VmProject, 'instance'>[]): VmSize {
  return {
    cpus: Math.max(1, ...projects.map((p) => p.instance.cpus)),
    memoryMiB: VM_BASE.memoryMiB + projects.reduce((sum, p) => sum + p.instance.memoryMiB, 0),
    diskMiB: VM_BASE.diskMiB + projects.reduce((sum, p) => sum + p.instance.diskMiB, 0),
  };
}

export function sizeLine(size: VmSize): string {
  return `${size.cpus} CPU${size.cpus === 1 ? '' : 's'}, ${formatSize(size.memoryMiB)} memory, ${formatSize(size.diskMiB)} disk`;
}

/** The build cache a project's daemon keeps at most: a quarter of its instance's disk (§2.12). */
export function buildCacheCap(instance: Instance): string {
  return `${Math.max(256, Math.floor(instance.diskMiB / 4))}MB`;
}

/** The night's report (templates/egon-vm-night.mjs), as the daemons and doctor read it. */
export interface VmStatus {
  readonly at: string;
  /** The VM's data disk after the prune, in KiB; undefined when the night could not read it. */
  readonly disk?: { readonly total: number; readonly free: number };
  readonly failed: readonly { readonly project: string; readonly step: string }[];
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseVmStatus(raw: unknown): VmStatus | undefined {
  if (!record(raw) || raw['format'] !== 1 || typeof raw['at'] !== 'string' || !Array.isArray(raw['failed'])) return undefined;
  const failed = raw['failed'].filter((f): f is { project: string; step: string } => record(f) && typeof f['project'] === 'string' && typeof f['step'] === 'string');
  const disk = raw['disk'];
  const kib = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  return {
    at: raw['at'],
    ...(record(disk) && kib(disk['total']) && kib(disk['free']) && disk['total'] > 0 ? { disk: { total: disk['total'], free: disk['free'] } } : {}),
    failed: failed.map((f) => ({ project: f.project, step: f.step })),
  };
}

export function readVmStatus(path: string): VmStatus | undefined {
  try {
    return parseVmStatus(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return undefined;
  }
}

/** Whether the disk has less than a tenth free. */
export function vmLow(status: VmStatus): boolean {
  return status.disk !== undefined && status.disk.free < status.disk.total * VM_LOW_SHARE;
}
