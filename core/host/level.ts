// The level of what `egon host install` sets up as root (ADR-010 §2.11). A release says its level
// in templates/host-level; install writes it into the marker of both LaunchDaemons, which every
// user may read. A Mac whose plists say less than the release running needs `egon host install
// --yes` once: egon update, the daemon and every `egon host` command say so, without sudo.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOOLS_LABEL } from '../tools.ts';

/** The labels of egon's own LaunchDaemons beside the projects': no project may have these names. */
export const RESERVED_LABELS: readonly string[] = ['tools', 'vm', 'vm-night'];

/** What the marker of a plist says: `egon host install, level 2`. */
export function levelMarker(level: number): string {
  return `egon host install, level ${level}`;
}

/** The level a release sets up, from its templates/host-level; 0 where it has none. */
export function releaseHostLevel(pluginRoot: string): number {
  try {
    const line = readFileSync(join(pluginRoot, 'templates', 'host-level'), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l !== '' && !l.startsWith('#'));
    return line !== undefined && /^[0-9]+$/.test(line) ? Number(line) : 0;
  } catch {
    return 0;
  }
}

/** The level a plist was written for: 0 without the plist, 1 for one from before levels. */
export function plistLevel(path: string): number {
  if (!existsSync(path)) return 0;
  const m = /egon host install, level ([0-9]+)/.exec(readFileSync(path, 'utf8'));
  return m ? Number(m[1]) : 1;
}

/** One project's level on this Mac: the lower of its own LaunchDaemon and the job of the tools. */
export function projectLevel(launchDaemons: string, label: string): number {
  return Math.min(plistLevel(join(launchDaemons, `${label}.plist`)), plistLevel(join(launchDaemons, `${TOOLS_LABEL}.plist`)));
}

export interface MacLevels {
  /** Each project's own LaunchDaemon, by project name. */
  readonly projects: readonly { readonly project: string; readonly level: number }[];
  readonly tools: number;
}

/** Every LaunchDaemon of egon's on this Mac with its level; read from the folder, no root. */
export function macLevels(launchDaemons: string): MacLevels {
  let names: string[] = [];
  try {
    names = readdirSync(launchDaemons);
  } catch {
    // No folder to read: nothing of egon's there.
  }
  const projects = names
    .map((n) => /^works\.egon\.([a-z0-9][a-z0-9-]*)\.plist$/.exec(n)?.[1])
    .filter((p): p is string => p !== undefined && !RESERVED_LABELS.includes(p))
    .sort()
    .map((project) => ({ project, level: plistLevel(join(launchDaemons, `works.egon.${project}.plist`)) }));
  return { projects, tools: plistLevel(join(launchDaemons, `${TOOLS_LABEL}.plist`)) };
}

/**
 * What of this Mac is set up below `need`: the projects whose checkouts `egon host install --yes`
 * runs in, every project when only the job of the tools is behind (any one of them brings it).
 * Undefined when nothing is, or there is no project.
 */
export function behindOn(levels: MacLevels, need: number): MacBehind | undefined {
  if (levels.projects.length === 0) return undefined;
  const own = levels.projects.filter((p) => p.level < need).map((p) => p.project);
  const projects = own.length > 0 ? own : levels.tools < need ? levels.projects.map((p) => p.project) : [];
  if (projects.length === 0) return undefined;
  return { level: Math.min(levels.tools, ...levels.projects.map((p) => p.level)), need, projects, each: own.length > 0 };
}

export interface MacBehind {
  readonly level: number;
  readonly need: number;
  readonly projects: readonly string[];
  /** Each project's own LaunchDaemon is behind; else only the job of the tools, which any one brings. */
  readonly each: boolean;
}

/**
 * What `egon host` says first while the Mac is behind. install runs only as the release a
 * project pins, so a project that pins an older one needs `egon update` there first (Mac mini,
 * 2026-12-12: egon.works pinned v0.30.1 while the sandbox's v0.31.0 asked for level 5).
 */
export function macBehindLine(b: MacBehind): string {
  const where = b.projects.length === 1 ? `the checkout of ${b.projects[0]}` : `the checkout of ${b.each ? 'each of' : 'any one of'} ${b.projects.join(', ')}`;
  return `this Mac is set up at level ${b.level}, and this egon needs level ${b.need}: egon host install --yes, in your own terminal in ${where} (if it pins an older egon, run egon update there first); it keeps everything else`;
}
