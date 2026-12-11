// egon host install [--name <project>] [--yes] | list | absent [<project>] [--yes]
//         | do [--project <project>] <command> [args] | secret <name> [--project <project>]
//
// The autonomous projects of this Mac (ADR-010 §2.2): two hidden users each, /var/egon/<project>/
// and a LaunchDaemon. A person runs these with sudo in a terminal; no session ever does. install
// and absent list first and act only with --yes. `do` runs a command of egon as the project's
// core user, in its repository; a command that writes stops the daemon first, because the daemon
// holds the run's lock, and starts it again after. `secret` puts a secret from stdin into its
// file, so its value is never an argument.
import { closeSync, constants, existsSync, fchmodSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command } from '../cli.ts';
import { EgonError, EXIT, runIt, step, UsageError, type ExitCode } from '../errors.ts';
import { privateKey } from '../github/app.ts';
import { originRepoName } from '../github/client.ts';
import { absentPlan } from '../host/absent.ts';
import { applyInstall, coreDoctor, inCheckout, installAgain, installPlan, markedProject, SECRET_FILES, SECRET_NAMES, type InstallItem, type SecretName } from '../host/install.ts';
import { defaultSystem, loaded, markedAccounts, project, sh, stopped, EGON_HOST, writeSafely, type HostSystem, type Project } from '../host/system.ts';
import { behindOn, macBehindLine, macLevels, releaseHostLevel } from '../host/level.ts';
import { toolsListLine } from '../host/tools.ts';
import { MESSAGES } from '../i18n.ts';
import { locateRepo } from '../repo.ts';
import { WRITING_COMMANDS } from '../sessions.ts';
import { installedVersion } from '../steps/update.ts';
import { readToolsStatus, toolsAttention, toolsLayout } from '../tools.ts';
import { shellWord, yourTurn } from '../text.ts';
import { uatNameProblem, uatSecretsDir, uatValueProblem } from '../uat-secrets.ts';
import type { Ctx } from '../context.ts';

export interface HostDeps {
  readonly system: HostSystem;
  /** stdin, for `secret`; whether it is a terminal. */
  readonly stdin: () => Buffer;
  readonly stdinIsTTY: () => boolean;
}

const USAGE = 'host install [--name <project>] [--yes] | list | stop [<project>] | start [<project>] | absent [<project>] [--yes] | do [--project <project>] <command> [args] | secret <name> [--project <project>]';

/** Commands `do` does not run: the daemon runs the queue, and watch never ends. */
const NOT_THROUGH_DO = ['run', 'host'];

function asRoot(sys: HostSystem, args: readonly string[]): void {
  // The shortcut egon calls sudo for it (templates/egon-shim); a copy from before v0.12 does not.
  if (sys.uid() !== 0) {
    throw new UsageError(`egon host ${args[0] ?? ''} changes the system and runs only as root; the shortcut egon calls sudo itself, an older copy of it does not`, {
      steps: [
        step('Run it as root; sudo may ask for your password:', `sudo "$(command -v egon)" host ${args.map(shellWord).join(' ')}`),
        step('See how to update the shortcut:', 'egon doctor'),
      ],
    });
  }
}

function line(item: InstallItem, verb: string): string {
  return `${verb}: ${item.what}${item.why ? ` (${item.why})` : ''}`;
}

/**
 * The project named; else the one this checkout's repository has on this Mac; outside a
 * repository, the one project of this Mac, or the ones to name (Boris, 2026-12-10: the person did
 * not know in which folder they had set it up).
 */
async function findProject(ctx: Ctx, sys: HostSystem, name: string | undefined): Promise<Project> {
  const marked = await markedAccounts(sys);
  if (name !== undefined) {
    const core = marked.find((m) => m.role === 'core' && m.name === `_egon_${name}`);
    if (!core) throw new UsageError(`no project ${name} of egon on this Mac`, runIt('See the projects:', `${EGON_HOST} list`));
    return project(ctx, sys, name, core.repoName);
  }
  if ((await ctx.git.run(['rev-parse', '--git-dir'], { cwd: ctx.config.cwd })).code !== 0) {
    const cores = marked.filter((m) => m.role === 'core');
    const only = cores.length === 1 ? cores[0] : undefined;
    if (only) return project(ctx, sys, only.name.replace(/^_egon_/, ''), only.repoName);
    if (cores.length === 0) throw new UsageError('no autonomous project of egon on this Mac', runIt('Set one up, in its checkout; it lists what it would make first:', `${EGON_HOST} install`));
    const names = cores.map((m) => `${m.name.replace(/^_egon_/, '')} (${m.repoName})`).join(', ');
    throw new UsageError(`${cores.length} autonomous projects on this Mac, and this folder is in none: name one of ${names}`, runIt('See them with their daemons:', `${EGON_HOST} list`));
  }
  const repo = await locateRepo(ctx);
  const repoName = Object.values(await originRepoName(ctx, repo)).join('/');
  const known = markedProject(marked, repoName);
  if (!known) throw new UsageError(`${repoName} is no autonomous project on this Mac`, runIt('Set it up; it lists what it would make first:', `${EGON_HOST} install`));
  return project(ctx, sys, known, repoName);
}

/** A process of the core user, in its repository, with the daemon's environment. */
/**
 * egon as the project's core user, in its repository; what it prints shows as it comes, so
 * egon watch can be followed. watch ends with Ctrl-C, every other command within an hour.
 */
function asCore(ctx: Ctx, sys: HostSystem, p: Project, args: readonly string[], onStdout?: (chunk: Buffer) => void) {
  return sys.runner(join(p.root, 'bin', 'egon'), args, {
    cwd: p.repo,
    env: { PATH: sys.path, HOME: p.coreHome, DISABLE_AUTOUPDATER: '1', LANG: ctx.config.env['LANG'] ?? 'en_US.UTF-8' },
    ...(args[0] === 'watch' ? {} : { timeoutMs: 3_600_000 }),
    asUser: { user: p.coreUser, sudo: ctx.config.bins.sudo },
    ...(onStdout ? { onStdout } : {}),
  });
}

export function hostCommand(deps: HostDeps = { system: defaultSystem(), stdin: () => readFileSync(0), stdinIsTTY: () => process.stdin.isTTY === true }): Command {
  return {
    name: 'host',
    usage: USAGE,
    summary: 'set up, list, run commands in and remove the autonomous projects of this Mac',
    writes: true,
    async run(ctx, args) {
      const sys = deps.system;
      const action = args[0];
      // What waits for a person about the Mac's tools comes first, at every egon host command, so
      // it is not lost (ADR-010 §2.10). The reports are readable without sudo.
      const tools = toolsLayout(ctx.config.hostRoot);
      // A Mac set up below this release's level (§2.11); install itself is the way, so it says nothing.
      const behind = action === 'install' ? undefined : behindOn(macLevels(sys.launchDaemons), releaseHostLevel(ctx.config.pluginRoot));
      if (behind) ctx.out.print(`attention: ${macBehindLine(behind)}`);
      for (const l of toolsAttention(MESSAGES.en, readToolsStatus(tools.status), tools)) ctx.out.print(`attention: ${l}`);
      const rest = args.slice(1);
      const flag = (name: string): string | undefined => {
        const at = rest.indexOf(`--${name}`);
        if (at === -1) return undefined;
        const value = rest[at + 1];
        if (value === undefined || value.startsWith('--')) throw new UsageError(`--${name} takes a value`);
        rest.splice(at, 2);
        return value;
      };
      const yes = () => {
        const at = rest.indexOf('--yes');
        if (at !== -1) rest.splice(at, 1);
        return at !== -1;
      };
      const noMore = (max: number) => {
        if (rest.length > max) throw new UsageError(`egon host ${action} takes ${max} argument(s); see egon help`);
      };

      switch (action) {
        case 'install': {
          const name = flag('name');
          const apply = yes();
          noMore(0);
          // Also the list: only root sees into /var/egon/<project>/.
          asRoot(sys, args);
          const repo = await locateRepo(ctx);
          const plan = await installPlan(ctx, repo, sys, name === undefined ? {} : { name });
          const refused = plan.items.filter((i) => i.state === 'refuse');
          if (refused.length > 0) {
            const turn = yourTurn({ where: inCheckout(plan), steps: [{ say: 'Fix what is refused above; each line says how. Then look again:', copy: [installAgain(plan, false)] }] });
            ctx.out.print([...refused.map((i) => line(i, 'refused')), 'Nothing was changed.', ...turn].join('\n'));
            return EXIT.refused;
          }
          if (!apply) {
            const making = plan.items.filter((i) => i.state === 'make');
            ctx.out.print(
              [
                ...making.map((i) => line(i, 'would make')),
                ...plan.items.filter((i) => i.state === 'keep').map((i) => line(i, 'keep')),
                // A secret's command only once its folder is there: install --yes names it.
                ...plan.secrets.map((s) => (s.present ? `keep: ${s.path} (not shown)` : `missing: ${s.path} (install --yes names the command that puts it there)`)),
                `install --yes makes ${making.length} item(s) for project ${plan.project?.project ?? '?'}; the daemon loads once the secrets are in place and egon doctor passes as the core.`,
                ...yourTurn({ where: inCheckout(plan), steps: [{ say: making.length > 0 ? 'Make all of it; sudo may ask for your password:' : 'Nothing to make; check it all and load the daemon; sudo may ask for your password:', copy: [installAgain(plan)] }] }),
              ].join('\n'),
            );
            return EXIT.ok;
          }
          let result;
          try {
            result = await applyInstall(ctx, sys, plan);
          } catch (error) {
            // A stop says what stopped it and how to go on, never visudo's, brew's or the file
            // system's words alone (second Mac, 2026-12-05): what was made stays, install keeps
            // it the next time.
            const own = error instanceof EgonError ? error.turn : undefined;
            const turn = yourTurn({
              where: own?.where ?? inCheckout(plan),
              steps: [
                ...(own?.steps ?? [{ say: 'Fix what the line above names. What install made stays and is kept.' }]),
                { say: 'Then run install again:', copy: [installAgain(plan)] },
              ],
            });
            ctx.out.print([`install stopped: ${(error as Error).message}`, ...turn].join('\n'));
            return error instanceof EgonError ? error.exitCode : EXIT.failed;
          }
          ctx.out.print(result.lines.join('\n'));
          return result.ok ? EXIT.ok : EXIT.refused;
        }

        case 'list': {
          noMore(0);
          const marked = await markedAccounts(sys);
          const cores = marked.filter((m) => m.role === 'core');
          if (cores.length === 0) {
            ctx.out.print('No autonomous project of egon on this Mac.');
            return EXIT.ok;
          }
          for (const core of cores) {
            const p = project(ctx, sys, core.name.replace(/^_egon_/, ''), core.repoName);
            const agent = marked.some((m) => m.role === 'agent' && m.name === p.agentUser);
            const daemon = (await loaded(sys, p)) ? 'daemon loaded' : (await stopped(sys, p)) ? `daemon stopped (${EGON_HOST} start ${p.project})` : 'daemon not loaded';
            const parts = [`${p.project}: ${p.repoName}`, `users ${p.coreUser}${agent ? `, ${p.agentUser}` : ` (no ${p.agentUser})`}`, daemon];
            // What only root may read: the version installed and the last event.
            if (sys.uid() !== 0) parts.push('more with sudo');
            else try {
              const version = installedVersion(join(p.coreHome, '.claude'), p.repo);
              parts.push(`egon ${version ? `v${version}` : 'not installed'}`);
              const events = readFileSync(join(p.repo, '.git', 'egon', 'events.jsonl'), 'utf8').trimEnd().split('\n');
              const last = JSON.parse(events.at(-1) ?? '{}') as { at?: string; event?: string };
              if (last.at) parts.push(`last: ${last.event ?? '?'} at ${last.at}`);
            } catch {
              parts.push('no events yet');
            }
            ctx.out.print(parts.join('; '));
          }
          ctx.out.print(await toolsListLine(ctx, sys));
          return EXIT.ok;
        }

        // One project at a time (Boris, 2026-12-05): several may run on one Mac, and stopping
        // one leaves the others and everything of its own in place. launchd keeps it disabled,
        // so it stays stopped after a restart of the Mac too.
        case 'stop': {
          noMore(1);
          asRoot(sys, args);
          const p = await findProject(ctx, sys, rest[0]);
          const wasLoaded = await loaded(sys, p);
          if (!wasLoaded && (await stopped(sys, p))) {
            ctx.out.print(`${p.label} is stopped already; ${EGON_HOST} start ${p.project} starts it.`);
            return EXIT.ok;
          }
          await sh(sys, 'launchctl', ['disable', `system/${p.label}`]);
          // bootout ends the run with SIGTERM: it ends its sessions and frees the lock.
          if (wasLoaded) await sh(sys, 'launchctl', ['bootout', `system/${p.label}`]);
          ctx.out.print(
            [
              `stopped: ${p.label}${wasLoaded ? '; the run ended' : ''}. It stays stopped, also after a restart of this Mac. Users, folders, secrets and an FR in progress stay as they are; the other projects of this Mac run on.`,
              ...yourTurn({ where: 'In your own terminal, when the project should run again:', steps: [{ say: 'Start it again; it checks the project with egon doctor first:', copy: [`${EGON_HOST} start ${p.project}`] }] }),
            ].join('\n'),
          );
          return EXIT.ok;
        }

        case 'start': {
          noMore(1);
          asRoot(sys, args);
          const p = await findProject(ctx, sys, rest[0]);
          if (await loaded(sys, p)) {
            ctx.out.print(`${p.label} runs already; ${EGON_HOST} do status shows its run.`);
            return EXIT.ok;
          }
          // An install that did not get as far as the daemon: install finishes it, not start.
          if (!existsSync(p.plist)) {
            ctx.out.print(
              [
                `${p.label} has no LaunchDaemon yet (${p.plist}); install did not get that far.`,
                ...yourTurn({ where: 'In your own terminal, in the checkout of the project:', steps: [{ say: 'Finish the install; it names what is still missing:', copy: [`${EGON_HOST} install --yes`] }] }),
              ].join('\n'),
            );
            return EXIT.refused;
          }
          // As install loads it: only a project the core's doctor passes, and enabled only then,
          // so a failing one stays off after a restart too.
          const doctor = await coreDoctor(ctx, sys, p);
          if (doctor.code !== 0) {
            ctx.out.print(
              [
                `egon doctor as ${p.coreUser} found errors; ${p.label} stays stopped:`,
                ...[doctor.stdout.trim(), doctor.stderr.trim()].filter((l) => l !== ''),
                ...yourTurn({ where: 'In your own terminal:', steps: [{ say: 'Fix what egon doctor found above, then start it again:', copy: [`${EGON_HOST} start ${p.project}`] }] }),
              ].join('\n'),
            );
            return EXIT.refused;
          }
          await sh(sys, 'launchctl', ['enable', `system/${p.label}`]);
          await sh(sys, 'launchctl', ['bootstrap', 'system', p.plist]);
          ctx.out.print(`started: ${p.label}; it runs egon run as ${p.coreUser} again, also after a restart. ${EGON_HOST} do status shows its run.`);
          return EXIT.ok;
        }

        case 'absent': {
          const apply = yes();
          noMore(1);
          asRoot(sys, args);
          const p = await findProject(ctx, sys, rest[0]);
          const plan = await absentPlan(ctx, sys, p);
          const refused = plan.items.filter((i) => i.state === 'refuse');
          const work = plan.work.map((w) => `work that may be nowhere else: ${w}`);
          if (!apply || refused.length > 0) {
            ctx.out.print(
              [
                ...work,
                ...plan.items.filter((i) => i.state === 'make').map((i) => line(i, 'would remove')),
                ...refused.map((i) => line(i, 'refused')),
                ...(refused.length > 0
                  ? ['Nothing was changed.']
                  : yourTurn({ where: 'In your own terminal:', steps: [{ say: work.length > 0 ? 'Push or copy the work above first, then remove all of it:' : 'Remove all of it:', copy: [`${EGON_HOST} absent ${p.project} --yes`] }] })),
              ].join('\n'),
            );
            return refused.length > 0 ? EXIT.refused : EXIT.ok;
          }
          const lines: string[] = [];
          for (const item of plan.items) {
            await item.apply?.();
            lines.push(line(item, 'removed'));
          }
          ctx.out.print([...lines, `Project ${p.project} is gone.`].join('\n'));
          return EXIT.ok;
        }

        case 'do': {
          const name = flag('project');
          asRoot(sys, args);
          const command = rest[0];
          if (command === undefined) throw new UsageError('egon host do takes the command of egon to run, such as status or resume');
          if (NOT_THROUGH_DO.includes(command)) throw new UsageError(`egon host do does not run ${command}: ${command === 'host' ? 'it is a command of the person' : 'the daemon runs it'}`);
          const p = await findProject(ctx, sys, name);
          // The daemon holds the run's lock while it runs: a writing command needs it stopped.
          const writes = (WRITING_COMMANDS as readonly string[]).includes(command) || (command === 'doctor' && rest.includes('--fix'));
          const stop = writes && (await loaded(sys, p));
          if (stop) {
            await sh(sys, 'launchctl', ['bootout', `system/${p.label}`]);
            ctx.out.error(`egon host: stopped ${p.label} for egon ${command}`);
          }
          let code: number | null = null;
          try {
            let streamed = false;
            const r = await asCore(ctx, sys, p, rest, (chunk) => {
              streamed = true;
              ctx.out.raw(chunk.toString('utf8'));
            });
            code = r.code;
            if (!streamed && r.stdout !== '') ctx.out.print(r.stdout.trimEnd());
            if (r.stderr !== '') ctx.out.error(r.stderr.trimEnd());
          } finally {
            if (stop) {
              await sh(sys, 'launchctl', ['bootstrap', 'system', p.plist]);
              ctx.out.error(`egon host: started ${p.label} again`);
            }
          }
          return code === 0 ? EXIT.ok : code === 2 ? EXIT.usage : code === 3 ? EXIT.failed : EXIT.refused;
        }

        case 'secret': {
          const name = flag('project');
          noMore(rest[0] === 'uat' ? 2 : 1);
          asRoot(sys, args);
          if (rest[0] === 'uat') return hostUatSecret(ctx, sys, deps, name, rest[1]);
          const which = rest[0] as SecretName | undefined;
          if (!which || !SECRET_NAMES.includes(which)) throw new UsageError(`egon host secret takes one of ${SECRET_NAMES.join(', ')}, or uat <NAME>`);
          if (deps.stdinIsTTY()) {
            throw new UsageError('egon host secret reads the value from stdin, never from the terminal or an argument', {
              steps: [step(`Pipe the value in. ${EGON_HOST} install --yes names the command for each secret that is missing.`)],
            });
          }
          const p = await findProject(ctx, sys, name);
          const value = deps.stdin().toString('utf8').trimEnd();
          if (value.trim() === '') throw new UsageError('stdin was empty; nothing stored');
          if (which === 'app-key') {
            try {
              privateKey(value);
            } catch {
              throw new UsageError('that is no private key in PEM form; the app\'s key file from GitHub is one');
            }
          }
          const path = join(p.secrets, SECRET_FILES[which]);
          // secrets/ is the core user's: root writes there never through a link.
          await writeSafely(sys, path, `${value}\n`, 0o600, `${p.coreUser}:${p.group}`);
          ctx.out.print(`stored ${path} (not shown), for ${p.coreUser} only`);
          return EXIT.ok;
        }

        default:
          throw new UsageError(`egon host knows install, list, stop, start, absent, do and secret; usage: egon ${USAGE}`);
      }
    },
  };
}

/**
 * A secret of the remote `uat` (ADR-004 §2.2, ADR-010 §2.3): `secrets/uat/<NAME>`, a file of the
 * core user with mode 0600 in a folder with 0700, which this makes when it is missing. The agent
 * reads none of them; only the core puts them into the env of the remote `uat`.
 */
async function hostUatSecret(ctx: Ctx, sys: HostSystem, deps: HostDeps, projectName: string | undefined, secretName: string | undefined): Promise<ExitCode> {
  if (secretName === undefined) throw new UsageError('egon host secret uat takes the name of the secret, as uat_secrets lists it: egon host secret uat TEST_PASSWORD');
  const problem = uatNameProblem(secretName);
  if (problem) throw new UsageError(`${problem}; nothing stored`);
  if (deps.stdinIsTTY()) {
    throw new UsageError('egon host secret reads the value from stdin, never from the terminal or an argument', {
      steps: [step('Pipe the value in, for example from the Keychain where egon secret uat keeps it, or from a file only you read.')],
    });
  }
  const p = await findProject(ctx, sys, projectName);
  const value = deps.stdin().toString('utf8').replace(/\r?\n$/, '');
  const bad = uatValueProblem(value);
  if (bad) throw new UsageError(`the value ${bad}; nothing stored`);
  const dir = uatSecretsDir(p.secrets);
  const owner = `${p.coreUser}:${p.group}`;
  let made = false;
  try {
    mkdirSync(dir, { mode: 0o700 });
    made = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  // root changes the folder through a descriptor opened without following a link: a link the
  // core user put in its place is refused, never followed (made before or by hand: its rights
  // become the core's own, as readSecretFile wants them).
  let fd: number;
  try {
    fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch {
    throw new UsageError(`${dir} is not a folder; egon writes a secret only into a folder of its own`);
  }
  try {
    fchmodSync(fd, 0o700);
  } finally {
    closeSync(fd);
  }
  await sh(sys, 'chown', ['-h', owner, dir]);
  const path = join(dir, secretName);
  await writeSafely(sys, path, `${value}\n`, 0o600, owner);
  ctx.out.print(`${made ? `made ${dir} (0700); ` : ''}stored ${path} (not shown), for ${p.coreUser} only; only the remote uat gets it`);
  return EXIT.ok;
}
