// The nightly job of the Mac's tools as `egon host` sets it up, shows it and takes it away
// (ADR-010 §2.10): one per Mac, run by launchd as Homebrew's owner, never as root. Its script,
// templates/egon-tools.mjs, is root's; its reports are Homebrew's owner's.
import { chmodSync, existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Ctx } from '../context.ts';
import { busyFile, readToolsStatus, TOOL_NAMES, TOOLS_AT, TOOLS_LABEL, toolsLayout, type ToolsLayout } from '../tools.ts';
import type { InstallItem } from './install.ts';
import { levelMarker, releaseHostLevel } from './level.ts';
import { chown, EGON_HOST, onPath, sh, shRun, writeSafely, type HostSystem, type Project } from './system.ts';

/** The marker in the plist: absent removes only a plist that carries it. */
const MARK = 'egon:tools';
const OWNER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const JOB = "the tools' nightly job";
const CLAIM_FILE = "the project's claim file";
const JOB_FOLDER = "the folder of the tools' nightly job";
const AT = `${String(TOOLS_AT.hour).padStart(2, '0')}:${String(TOOLS_AT.minute).padStart(2, '0')}`;

export function toolsPlistPath(sys: HostSystem): string {
  return join(sys.launchDaemons, `${TOOLS_LABEL}.plist`);
}

/** The number a copy of the job's script carries (`// egon-tools 1`); 0 for none. */
export function toolsScriptNumber(text: string): number {
  const m = /^\/\/ egon-tools ([0-9]+)$/m.exec(text);
  return m ? Number(m[1]) : 0;
}

function xml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The job: the script on Homebrew's node, as Homebrew's owner, every night (§2.10); its marker carries the level (§2.11). */
export function toolsPlistText(layout: ToolsLayout, owner: string, node: string, path: string, level: number): string {
  const s = (v: string) => `<string>${xml(v)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${MARK} (${levelMarker(level)}; egon host absent of the last project removes it) -->
<plist version="1.0">
<dict>
  <key>Label</key>${s(TOOLS_LABEL)}
  <key>ProgramArguments</key><array>${s(node)}${s(layout.script)}${s(layout.state)}</array>
  <key>UserName</key>${s(owner)}
  <key>EnvironmentVariables</key><dict><key>PATH</key>${s(path)}<key>DISABLE_AUTOUPDATER</key>${s('1')}<key>HOMEBREW_NO_ENV_HINTS</key>${s('1')}</dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>${TOOLS_AT.hour}</integer><key>Minute</key><integer>${TOOLS_AT.minute}</integer></dict>
  <key>Umask</key>${s('022')}
  <key>StandardOutPath</key>${s(join(layout.state, 'launchd.log'))}
  <key>StandardErrorPath</key>${s(join(layout.state, 'launchd.log'))}
</dict>
</plist>
`;
}

/** Homebrew's owner: the user its prefix belongs to, as whom brew runs (§2.7). */
async function homebrewOwner(sys: HostSystem, brew: string): Promise<string> {
  return (await sh(sys, 'stat', ['-f', '%Su', dirname(dirname(brew))])).trim();
}

async function jobLoaded(sys: HostSystem): Promise<boolean> {
  return (await shRun(sys, 'launchctl', ['print', `system/${TOOLS_LABEL}`])).code === 0;
}

/**
 * The file in which the project's run says that it is busy with an FR (§2.10): the core user's, in
 * root's folder, so only that run writes it and every user of the Mac reads it. One that is there
 * is never replaced: it may hold the claim of a run that is at work.
 */
export function claimFileItem(ctx: Ctx, sys: HostSystem, p: Project): InstallItem {
  const path = busyFile(ctx.config.hostRoot, p.project);
  const owner = `${p.coreUser}:${p.group}`;
  const thing = { title: CLAIM_FILE, path, about: `owner ${owner}, mode 0644; the project's run says in it while it is busy with an FR` };
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return { ...thing, state: 'make', apply: async () => writeSafely(sys, path, '', 0o644, owner) };
  return {
    ...thing,
    state: 'keep',
    why: 'already there; owner and mode are set again',
    apply: async () => {
      chmodSync(path, 0o644);
      await chown(sys, owner, path);
    },
  };
}

/** What absent of one of several projects takes away of the job's folder: the project's claim file. */
export function claimAbsentItems(ctx: Ctx, p: Project): InstallItem[] {
  const path = busyFile(ctx.config.hostRoot, p.project);
  return existsSync(path) ? [{ title: CLAIM_FILE, path, state: 'make', apply: async () => rmSync(path, { force: true }) }] : [];
}

/**
 * What install sets up for the job, the same for every project of the Mac but for the project's
 * claim file; [] without Homebrew, which install refuses anyway. `folder` is install's own: a
 * folder with its owner and mode.
 */
export async function toolsInstallItems(ctx: Ctx, sys: HostSystem, p: Project, folder: (title: string, path: string, owner: string, mode: number) => InstallItem): Promise<InstallItem[]> {
  const brew = onPath(sys, 'brew');
  if (!brew) return [];
  const layout = toolsLayout(ctx.config.hostRoot);
  const owner = await homebrewOwner(sys, brew);
  if (!OWNER.test(owner) || owner === 'root') {
    return [{ title: JOB, state: 'refuse', about: `Homebrew's prefix ${dirname(dirname(brew))} belongs to ${owner || 'no user'}, and brew runs only as a user of its own` }];
  }
  const items: InstallItem[] = [folder(JOB_FOLDER, layout.dir, 'root:wheel', 0o755)];

  // The script: root's, so no user changes what runs as Homebrew's owner; a newer release's stays.
  const template = readFileSync(join(ctx.config.pluginRoot, 'templates', 'egon-tools.mjs'), 'utf8');
  const there = existsSync(layout.script) ? readFileSync(layout.script, 'utf8') : undefined;
  const script = { title: "the script of the tools' nightly job", path: layout.script, about: "root's, so no user changes what runs as Homebrew's owner" };
  if (there === template) items.push({ ...script, state: 'keep' });
  else if (there !== undefined && toolsScriptNumber(there) > toolsScriptNumber(template)) items.push({ ...script, state: 'keep', why: `a newer release's, egon-tools ${toolsScriptNumber(there)}` });
  else items.push({ ...script, state: 'make', apply: async () => writeSafely(sys, layout.script, template, 0o755, 'root:wheel') });

  items.push(folder("the folder of the tools' reports", layout.state, owner, 0o755));
  items.push(folder("the folder of the projects' claims", layout.busy, 'root:wheel', 0o755), claimFileItem(ctx, sys, p));

  // Homebrew's node lies next to brew; install gets it first where it is missing.
  const plist = toolsPlistPath(sys);
  const text = toolsPlistText(layout, owner, join(dirname(brew), 'node'), sys.path, releaseHostLevel(ctx.config.pluginRoot));
  const same = existsSync(plist) && readFileSync(plist, 'utf8') === text;
  const loaded = await jobLoaded(sys);
  const job = { title: JOB, path: plist, about: `every night at ${AT}, brew as ${owner} updates claude, git, node within its major, and bun within its major where it is installed` };
  if (same && loaded) items.push({ ...job, state: 'keep' });
  else {
    items.push({
      ...job,
      state: 'make',
      apply: async () => {
        if (!same) {
          if (loaded) await sh(sys, 'launchctl', ['bootout', `system/${TOOLS_LABEL}`]);
          await writeSafely(sys, plist, text, 0o644, 'root:wheel');
          await sh(sys, 'plutil', ['-lint', plist]);
        }
        await sh(sys, 'launchctl', ['bootstrap', 'system', plist]);
      },
    });
  }
  return items;
}

/** What absent of the Mac's last project takes away: the job, its plist and its folder. */
export async function toolsAbsentItems(ctx: Ctx, sys: HostSystem): Promise<InstallItem[]> {
  const items: InstallItem[] = [];
  const layout = toolsLayout(ctx.config.hostRoot);
  const plist = toolsPlistPath(sys);
  if (await jobLoaded(sys)) items.push({ title: JOB, about: `${TOOLS_LABEL}, out of launchd`, state: 'make', apply: async () => void (await sh(sys, 'launchctl', ['bootout', `system/${TOOLS_LABEL}`])) });
  if (existsSync(plist)) {
    if (readFileSync(plist, 'utf8').includes(MARK)) items.push({ title: "the LaunchDaemon of the tools' nightly job", path: plist, state: 'make', apply: async () => rmSync(plist, { force: true }) });
    else items.push({ title: "the LaunchDaemon of the tools' nightly job", path: plist, state: 'refuse', about: 'it carries no marker of egon; egon leaves it' });
  }
  if (existsSync(layout.dir)) items.push({ title: JOB_FOLDER, path: layout.dir, about: "with the job's script and its reports", state: 'make', apply: async () => rmSync(layout.dir, { recursive: true, force: true }) });
  return items;
}

/** The job as `egon host list` shows it, one fact per line: loaded or not, and its last night. */
export async function toolsFacts(ctx: Ctx, sys: HostSystem): Promise<string[]> {
  const layout = toolsLayout(ctx.config.hostRoot);
  const loaded = await jobLoaded(sys);
  // A Mac set up before the job existed: the daemon cannot make it, it needs root (§2.10).
  if (!loaded && !existsSync(layout.dir)) return ['no nightly job on this Mac yet', `${EGON_HOST} install --yes sets it up and keeps everything else`];
  const status = readToolsStatus(layout.status);
  const facts = [`${TOOLS_LABEL} ${loaded ? `loaded, every night at ${AT}` : 'not loaded'}`];
  if (!status) facts.push('no nightly run yet');
  else {
    // bun only where a Bun project had install get it (FR 0022).
    const versions = TOOL_NAMES.filter((t) => t !== 'bun' || status.tools.bun.after !== null).map((t) => `${t} ${status.tools[t].after ?? '?'}`).join(', ');
    facts.push(`last run ${status.at.slice(0, 16).replace('T', ' ')} UTC as ${status.owner}: ${status.failed.length > 0 ? 'failed' : status.waited ? 'nothing upgraded' : 'ok'}`);
    // Here every project of the Mac is named, as list names them all (FR 0048).
    if (status.waited) facts.push(`busy: ${status.waited.projects.join(', ')}; the job waited ${status.waited.minutes} minutes`, `left to the next night: ${status.waited.tools.join(', ')}`);
    facts.push(versions);
    if (status.held.length > 0) facts.push(`held by brew pin: ${status.held.join(', ')}`);
  }
  return facts;
}
