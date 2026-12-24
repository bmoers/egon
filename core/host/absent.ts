// `sudo egon host absent` (ADR-010 §2.2): takes an autonomous project away again. It stops the
// daemon, removes its plist and sudoers file, ends both users' processes, deletes the users and
// their group with dscl, and removes /var/egon/<project>/. Only what carries egon's marker for
// that repository; before that, it names where unpushed work may lie.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Ctx } from '../context.ts';
import { Failure } from '../errors.ts';
import type { InstallItem } from './install.ts';
import { loaded, markedAccounts, sh, shRun, stopped, type HostSystem, type Project } from './system.ts';
import { claimAbsentItems, toolsAbsentItems } from './tools.ts';
import { vmAbsentItems } from './vm.ts';

export interface AbsentPlan {
  readonly items: InstallItem[];
  /** Where work may lie that is nowhere else: the core's fr/ branches, the agent's clones. */
  readonly work: string[];
}

function marked(path: string, repoName: string): boolean {
  return existsSync(path) && readFileSync(path, 'utf8').includes(`egon:${repoName}`);
}

export async function absentPlan(ctx: Ctx, sys: HostSystem, p: Project): Promise<AbsentPlan> {
  const items: InstallItem[] = [];
  const all = await markedAccounts(sys);
  const accounts = all.filter((m) => m.repoName === p.repoName);
  const has = (name: string) => accounts.some((m) => m.name === name);

  if (await loaded(sys, p)) items.push({ title: `the daemon ${p.label}`, state: 'make', apply: async () => void (await sh(sys, 'launchctl', ['bootout', `system/${p.label}`])) });
  // launchd keeps a stop (egon host stop) by its label, beyond the plist: a project of the same
  // name later would start stopped.
  if (await stopped(sys, p)) items.push({ title: "the daemon's stop in launchd", about: `launchd would keep ${p.label} stopped for a later project of the same name`, state: 'make', apply: async () => void (await sh(sys, 'launchctl', ['enable', `system/${p.label}`])) });
  for (const [title, file] of [["the project's LaunchDaemon", p.plist], ['the sudo rule', p.sudoers]] as const) {
    if (marked(file, p.repoName)) items.push({ title, path: file, state: 'make', apply: async () => rmSync(file, { force: true }) });
    else if (existsSync(file)) items.push({ title, path: file, state: 'refuse', about: `it carries no marker of ${p.repoName}; egon leaves it` });
  }
  // The project's daemon in egon's VM, and the VM itself with the last project in it (§2.12).
  items.push(...(await vmAbsentItems(ctx, sys, p)));
  for (const user of [p.agentUser, p.coreUser]) {
    if (!has(user)) continue;
    // pkill ends with 1 when there is nothing to end.
    items.push({ title: `processes of ${user}`, state: 'make', apply: async () => void (await shRun(sys, 'pkill', ['-KILL', '-u', user])) });
  }
  for (const user of [p.agentUser, p.coreUser]) {
    if (has(user)) items.push({ title: `user ${user}`, state: 'make', apply: async () => void (await sh(sys, 'dscl', ['.', '-delete', `/Users/${user}`])) });
  }
  if (has(p.group)) items.push({ title: `group ${p.group}`, state: 'make', apply: async () => void (await sh(sys, 'dscl', ['.', '-delete', `/Groups/${p.group}`])) });
  if (existsSync(p.root)) {
    const inside = relative(resolve(ctx.config.hostRoot), resolve(p.root));
    if (inside !== p.project) throw new Failure(`${p.root} is not a project folder of ${ctx.config.hostRoot}`);
    items.push({ title: "the project's folder", path: p.root, about: "with the core's repository, the clones, the secrets and the logs", state: 'make', apply: async () => rmSync(p.root, { recursive: true, force: true }) });
  }
  // The last project of the Mac takes the nightly job of the tools with it, its folder and all the
  // claims in it; one of several takes only its own claim file (ADR-010 §2.10).
  const last = !all.some((m) => m.role === 'core' && m.repoName !== p.repoName);
  items.push(...(last ? await toolsAbsentItems(ctx, sys) : claimAbsentItems(ctx, p)));
  if (items.length > 0) items.push({ title: 'the directory cache', about: 'flushed after the accounts', state: 'make', apply: async () => void (await sh(sys, 'dscacheutil', ['-flushcache'])) });

  const work: string[] = [];
  // The fr/ branches read as files: root runs no git in the core user's repository.
  for (const b of frBranches(join(p.repo, '.git'))) work.push(`branch ${b} in ${p.repo}`);
  if (existsSync(p.work)) {
    for (const e of readdirSync(p.work, { withFileTypes: true })) if (e.isDirectory() && e.name !== 'base') work.push(`the agent's clone ${join(p.work, e.name)}`);
  }
  return { items, work };
}

/** The `fr/` branches of a git directory, loose and packed, without running git. */
export function frBranches(gitDir: string): string[] {
  const found = new Set<string>();
  const loose = join(gitDir, 'refs', 'heads', 'fr');
  if (existsSync(loose)) {
    for (const e of readdirSync(loose, { withFileTypes: true, recursive: true })) {
      if (e.isFile()) found.add(`fr/${relative(loose, join(e.parentPath, e.name))}`);
    }
  }
  const packed = join(gitDir, 'packed-refs');
  if (existsSync(packed)) {
    for (const m of readFileSync(packed, 'utf8').matchAll(/^[0-9a-f]+ refs\/heads\/(fr\/\S+)$/gm)) if (m[1]) found.add(m[1]);
  }
  return [...found].sort();
}
