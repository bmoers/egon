// egon host install [--name <project>] [--yes] | list | absent [<project>] [--yes]
//         | do [--project <project>] <command> [args] | secret <name> [--project <project>]
//
// The autonomous projects of this Mac (ADR-010 §2.2): two hidden users each, /var/egon/<project>/
// and a LaunchDaemon. A person runs these with sudo in a terminal; no session ever does. install
// and absent list first and act only with --yes. `do` runs a command of egon as the project's
// core user, in its repository; a command that writes stops the daemon first, because the daemon
// holds the run's lock, and starts it again after. `secret` puts a secret from stdin into its
// file, so its value is never an argument.
import { chmodSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { Command } from '../cli.ts';
import { EgonError, EXIT, runIt, step, UsageError, type ExitCode } from '../errors.ts';
import { done, header, heading, look, marked, outcome, parts, plain, planned, refused as refusedBlocks, runSteps } from '../form.ts';
import { privateKey } from '../github/app.ts';
import { originRepoName } from '../github/client.ts';
import { absentPlan } from '../host/absent.ts';
import { applyInstall, coreDoctor, inCheckout, installAgain, installPlan, markedProject, SECRET_FILES, SECRET_NAMES, type SecretName } from '../host/install.ts';
import { chown, defaultSystem, loaded, markedAccounts, project, sh, stopped, EGON_HOST, pruneSharedAs, writeSecretAs, writeSharedAs, type HostSystem, type Project } from '../host/system.ts';
import { behindOn, macBehindLine, macLevels, releaseHostLevel } from '../host/level.ts';
import { toolsFacts } from '../host/tools.ts';
import { vmFacts } from '../host/vm.ts';
import { MESSAGES } from '../i18n.ts';
import { envFileNames, envFileProblems } from '../env.ts';
import { hostEnvPlan } from '../local-env.ts';
import { loadBaseProfile, locateRepo } from '../repo.ts';
import { WRITING_COMMANDS } from '../sessions.ts';
import { installedVersion } from '../steps/update.ts';
import { readToolsStatus, toolsAttention, toolsLayout } from '../tools.ts';
import { shellWord, yourTurn } from '../text.ts';
import { uatNameProblem, uatSecretsDir, uatValueProblem } from '../uat-secrets.ts';
import type { Ctx } from '../context.ts';
import type { Profile } from '../profile.ts';

export interface HostDeps {
  readonly system: HostSystem;
  /** stdin, for `secret`; whether it is a terminal. */
  readonly stdin: () => Buffer;
  readonly stdinIsTTY: () => boolean;
}

const USAGE = 'host install [--name <project>] [--yes] | list | stop [<project>] | start [<project>] | absent [<project>] [--yes] | do [--project <project>] <command> [args] | secret <name> [--project <project>] | env';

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

/**
 * The project named; else the one this checkout's repository has on this Mac; outside a
 * repository, the one project of this Mac, or the ones to name (Boris, 2026-12-10: the person did
 * not know in which folder they had set it up).
 */
async function findProject(ctx: Ctx, sys: HostSystem, name: string | undefined): Promise<Project> {
  const marked = await markedAccounts(sys);
  if (name !== undefined) {
    const core = marked.find((m) => m.role === 'core' && m.name === `_egon_${name}`);
    if (!core) throw new UsageError(`egon has no project ${name} on this Mac`, runIt('See the projects:', `${EGON_HOST} list`));
    return project(ctx, sys, name, core.repoName);
  }
  if ((await ctx.git.run(['rev-parse', '--git-dir'], { cwd: ctx.config.cwd })).code !== 0) {
    const cores = marked.filter((m) => m.role === 'core');
    const only = cores.length === 1 ? cores[0] : undefined;
    if (only) return project(ctx, sys, only.name.replace(/^_egon_/, ''), only.repoName);
    if (cores.length === 0) throw new UsageError('no autonomous egon project on this Mac', runIt('Set one up, in its checkout; it lists what it would make first:', `${EGON_HOST} install`));
    const names = cores.map((m) => `${m.name.replace(/^_egon_/, '')} (${m.repoName})`).join(', ');
    throw new UsageError(`${cores.length} autonomous projects on this Mac, and this folder is in none: name one of ${names}`, runIt('See them with their daemons:', `${EGON_HOST} list`));
  }
  const repo = await locateRepo(ctx);
  const repoName = Object.values(await originRepoName(ctx, repo)).join('/');
  const known = markedProject(marked, repoName);
  if (!known) throw new UsageError(`${repoName} is not an autonomous project on this Mac`, runIt('Set it up; it lists what it would make first:', `${EGON_HOST} install`));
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
          const l = look(ctx);
          const refused = plan.items.filter((i) => i.state === 'refuse');
          const making = plan.items.filter((i) => i.state === 'make');
          const kept = plan.items.filter((i) => i.state === 'keep');
          const top = header(`${EGON_HOST} install`, plan.project?.project, { make: making.length, keep: kept.length });
          if (refused.length > 0) {
            const turn = yourTurn({ where: inCheckout(plan), steps: [{ say: 'Fix what is refused above; each line says how. Then check again:', copy: [installAgain(plan, false)] }] });
            ctx.out.print(parts([top], refusedBlocks(refused, l), ['Nothing was changed.', ...turn]));
            return EXIT.refused;
          }
          if (!apply) {
            const turn = yourTurn({ where: inCheckout(plan), steps: [{ say: making.length > 0 ? 'Make all of it; sudo may ask for your password:' : 'Nothing to make; check it all and load the daemon; sudo may ask for your password:', copy: [installAgain(plan)] }] });
            ctx.out.print(
              parts(
                [top],
                planned(making, l),
                [heading('Kept', l), ...(kept.length === 0 ? plain('nothing', l) : kept.flatMap((i) => plain(`${i.title}${i.why ? ` (${i.why})` : ''}`, l)))],
                // A secret's command only once its folder is there: install --yes names it.
                [heading('Secrets', l), ...plan.secrets.flatMap((s) => (s.present ? marked('ok', `${s.path} (not shown)`, l, [`${s.path} (not shown)`]) : marked('wait', `missing: ${s.path}`, l, [`missing: ${s.path}`]))), ...turn],
              ),
            );
            return EXIT.ok;
          }
          ctx.out.print(top);
          ctx.out.print('');
          try {
            return (await applyInstall(ctx, sys, plan, l)) ? EXIT.ok : EXIT.refused;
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
        }

        case 'list': {
          noMore(0);
          const accounts = await markedAccounts(sys);
          const cores = accounts.filter((m) => m.role === 'core');
          if (cores.length === 0) {
            ctx.out.print('No autonomous egon project on this Mac.');
            return EXIT.ok;
          }
          const l = look(ctx);
          const facts = (title: string, all: readonly string[], verbatim: readonly string[] = []) => [heading(title, l), ...all.flatMap((f) => plain(f, l, verbatim))];
          const blocks: string[][] = [];
          for (const core of cores) {
            const p = project(ctx, sys, core.name.replace(/^_egon_/, ''), core.repoName);
            const agent = accounts.some((m) => m.role === 'agent' && m.name === p.agentUser);
            const start = `(${EGON_HOST} start ${p.project})`;
            const daemon = (await loaded(sys, p)) ? marked('ok', 'daemon loaded', l) : marked('wait', (await stopped(sys, p)) ? `daemon stopped ${start}` : 'daemon not loaded', l, [start]);
            const more = [`users ${p.coreUser}${agent ? `, ${p.agentUser}` : ` (no ${p.agentUser})`}`];
            // What only root may read: the version installed and the last event.
            if (sys.uid() !== 0) more.push('more with sudo');
            else try {
              const version = installedVersion(join(p.coreHome, '.claude'), p.repo);
              more.push(`egon ${version ? `v${version}` : 'not installed'}`);
              const events = readFileSync(join(p.repo, '.git', 'egon', 'events.jsonl'), 'utf8').trimEnd().split('\n');
              const last = JSON.parse(events.at(-1) ?? '{}') as { at?: string; event?: string };
              if (last.at) more.push(`last: ${last.event ?? '?'} at ${last.at}`);
            } catch {
              more.push('no events yet');
            }
            const [title = '', ...rows] = facts(`${p.project} · ${p.repoName}`, more);
            blocks.push([title, ...daemon, ...rows]);
          }
          const vm = await vmFacts(ctx, sys);
          ctx.out.print(
            parts([`${EGON_HOST} list · ${cores.length} project(s)`], ...blocks, facts('Tools', await toolsFacts(ctx, sys), [`${EGON_HOST} install --yes`]), vm ? facts('Docker VM', vm) : []),
          );
          return EXIT.ok;
        }

        // One project at a time (Boris, 2026-12-05): several may run on one Mac, and stopping
        // one leaves the others and everything of its own in place. launchd keeps it disabled,
        // so it stays stopped after a restart of the Mac too.
        case 'stop': {
          noMore(1);
          asRoot(sys, args);
          const p = await findProject(ctx, sys, rest[0]);
          const l = look(ctx);
          const wasLoaded = await loaded(sys, p);
          if (!wasLoaded && (await stopped(sys, p))) {
            ctx.out.print(outcome('ok', `${p.project} is already stopped (${EGON_HOST} start ${p.project})`, l).join('\n'));
            return EXIT.ok;
          }
          await sh(sys, 'launchctl', ['disable', `system/${p.label}`]);
          // bootout ends the run with SIGTERM: it ends its sessions and frees the lock.
          if (wasLoaded) await sh(sys, 'launchctl', ['bootout', `system/${p.label}`]);
          ctx.out.print(
            [
              ...outcome('ok', `stopped ${p.label}${wasLoaded ? '; the run ended' : ''}`, l, [
                'It stays stopped, even after this Mac restarts.',
                'Users, folders, secrets and an FR in progress stay as they are; the other projects of this Mac keep running.',
              ]),
              ...yourTurn({ where: 'In your own terminal, when the project should run again:', steps: [{ say: 'Start it again; it checks the project with egon doctor first:', copy: [`${EGON_HOST} start ${p.project}`] }] }),
            ].join('\n'),
          );
          return EXIT.ok;
        }

        case 'start': {
          noMore(1);
          asRoot(sys, args);
          const p = await findProject(ctx, sys, rest[0]);
          const l = look(ctx);
          if (await loaded(sys, p)) {
            ctx.out.print(outcome('ok', `${p.project} is already running (${EGON_HOST} do status)`, l).join('\n'));
            return EXIT.ok;
          }
          // An install that did not get as far as the daemon: install finishes it, not start.
          if (!existsSync(p.plist)) {
            ctx.out.print(
              [
                ...outcome('wait', `${p.label} has no LaunchDaemon yet`, l, [p.plist, `${EGON_HOST} install did not get that far.`], [p.plist, `${EGON_HOST} install`]),
                ...yourTurn({ where: 'In your own terminal, in the checkout of the project:', steps: [{ say: 'Finish the install; it names what is still missing:', copy: [`${EGON_HOST} install --yes`] }] }),
              ].join('\n'),
            );
            return EXIT.refused;
          }
          // As install loads it: only a project the core's doctor passes, and enabled only then,
          // so a failing one stays off after a restart too.
          const doctor = await coreDoctor(ctx, sys, p, l);
          if (!doctor.passed) {
            ctx.out.print(
              [
                ...outcome('fail', `${p.label} stays stopped; egon doctor found errors`, l),
                '',
                ...doctor.report,
                ...yourTurn({ where: 'In your own terminal:', steps: [{ say: 'Fix what egon doctor found above, then start it again:', copy: [`${EGON_HOST} start ${p.project}`] }] }),
              ].join('\n'),
            );
            return EXIT.refused;
          }
          await sh(sys, 'launchctl', ['enable', `system/${p.label}`]);
          await sh(sys, 'launchctl', ['bootstrap', 'system', p.plist]);
          ctx.out.print(outcome('ok', `started ${p.label}`, l, [`It runs egon run as ${p.coreUser} again, even after a restart. ${EGON_HOST} do status shows its run.`], ['egon run', `${EGON_HOST} do status`]).join('\n'));
          return EXIT.ok;
        }

        case 'absent': {
          const apply = yes();
          noMore(1);
          asRoot(sys, args);
          const p = await findProject(ctx, sys, rest[0]);
          const plan = await absentPlan(ctx, sys, p);
          const refused = plan.items.filter((i) => i.state === 'refuse');
          const steps = plan.items.filter((i) => i.state !== 'refuse');
          const l = look(ctx);
          const top = header(`${EGON_HOST} absent`, p.project, { remove: steps.length });
          if (!apply || refused.length > 0) {
            const turn = yourTurn({ where: 'In your own terminal:', steps: [{ say: plan.work.length > 0 ? 'Push or copy the work above first, then remove all of it:' : 'Remove all of it:', copy: [`${EGON_HOST} absent ${p.project} --yes`] }] });
            ctx.out.print(
              parts(
                [top],
                plan.work.length > 0 ? [heading('Work that may exist nowhere else', l), ...plan.work.flatMap((w) => marked('wait', w, l, [w]))] : [],
                ...(refused.length > 0 ? [refusedBlocks(refused, l), ['Nothing was changed.']] : [[...planned(steps, l), ...turn]]),
              ),
            );
            return refused.length > 0 ? EXIT.refused : EXIT.ok;
          }
          ctx.out.print(top);
          ctx.out.print('');
          await runSteps(ctx, steps);
          ctx.out.print(done(`Project ${p.project} is gone.`, l));
          return EXIT.ok;
        }

        case 'do': {
          const name = flag('project');
          asRoot(sys, args);
          const command = rest[0];
          if (command === undefined) throw new UsageError('egon host do takes the egon command to run, such as status or resume');
          if (NOT_THROUGH_DO.includes(command)) throw new UsageError(`egon host do does not run ${command}: ${command === 'host' ? 'it is for a person to run' : 'the daemon runs it'}`);
          const p = await findProject(ctx, sys, name);
          // The daemon holds the run's lock while it runs: a writing command needs it stopped.
          const writes = (WRITING_COMMANDS as readonly string[]).includes(command) || (command === 'doctor' && rest.includes('--fix'));
          const stop = writes && (await loaded(sys, p));
          const l = look(ctx);
          if (stop) {
            await sh(sys, 'launchctl', ['bootout', `system/${p.label}`]);
            ctx.out.error(outcome('wait', `The daemon for ${p.project} was paused while egon ${command} runs.`, l).join('\n'));
          }
          let code: number | null = null;
          try {
            let streamed = false;
            // A character of several bytes may come in two chunks.
            const text = new StringDecoder('utf8');
            const r = await asCore(ctx, sys, p, rest, (chunk) => {
              streamed = true;
              ctx.out.raw(text.write(chunk));
            });
            code = r.code;
            const cut = text.end();
            if (cut !== '') ctx.out.raw(cut);
            if (!streamed && r.stdout !== '') ctx.out.print(r.stdout.trimEnd());
            if (r.stderr !== '') ctx.out.error(r.stderr.trimEnd());
          } finally {
            if (stop) {
              await sh(sys, 'launchctl', ['bootstrap', 'system', p.plist]);
              ctx.out.error(outcome('ok', `The daemon for ${p.project} is running again.`, l).join('\n'));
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
              throw new UsageError('that is not a private key in PEM form; the app\'s key file from GitHub is one');
            }
          }
          const path = join(p.secrets, SECRET_FILES[which]);
          // secrets/ is the core user's: the core user writes there, never root (ADR-010 §2.3).
          await writeSecretAs(sys, { user: p.coreUser, sudo: ctx.config.bins.sudo }, p.secrets, SECRET_FILES[which], `${value}\n`);
          ctx.out.print(outcome('ok', `stored ${path}`, look(ctx), [`not shown, for ${p.coreUser} only`]).join('\n'));
          return EXIT.ok;
        }

        case 'env': {
          noMore(0);
          asRoot(sys, args);
          return hostEnv(ctx, sys);
        }

        default:
          throw new UsageError(`egon host takes install, list, stop, start, absent, do, secret and env; usage: egon ${USAGE}`);
      }
    },
  };
}

/**
 * The project's local env files for its autonomous runs (FR 0021, ADR-004 §2.2): each file of
 * `local_env`, from the person's checkout, as `<root>/env/<file>`, the core user's and readable by
 * the project's group, from where the core copies it into the agent's clones. A line of a name
 * the profile allows whose value is an absolute path to a file (a key, such as
 * GOOGLE_APPLICATION_CREDENTIALS's) brings that file to `<root>/env/files/<NAME>`, and the copy's
 * value becomes that path: the agent cannot read the person's home. Only names are printed.
 */
async function hostEnv(ctx: Ctx, sys: HostSystem): Promise<ExitCode> {
  if ((await ctx.git.run(['rev-parse', '--git-dir'], { cwd: ctx.config.cwd })).code !== 0) {
    throw new UsageError("egon host env runs in the project's checkout, where its local env files are");
  }
  const p = await findProject(ctx, sys, undefined);
  const repo = await locateRepo(ctx);
  const { profile } = await loadBaseProfile(ctx, repo);
  if (profile.localEnv.length === 0) throw new UsageError(`the profile on origin/${profile.base} names no local_env; nothing to store`);
  await storeLocalEnv(ctx, sys, p, repo.main, profile);
  return EXIT.ok;
}

/**
 * What `egon host env` does as root once it knows the project (FR 0021, R3): each local env file
 * of the checkout `main` into `<root>/env/`, the core user's, the project's group to read.
 */
export async function storeLocalEnv(ctx: Ctx, sys: HostSystem, p: Pick<Project, 'root' | 'coreUser' | 'group'>, main: string, profile: Pick<Profile, 'localEnv' | 'envAllow'>): Promise<void> {
  const env = join(p.root, 'env');
  const home = ctx.config.env['HOME'] ?? '';
  const isFile = (path: string) => existsSync(path) && statSync(path).isFile();
  // Root reads only what the person behind sudo owns, judged on the file it opened (security
  // review of FR 0021): a session runs as the person when attended and could point a line of
  // .env at a file of the core user's, which root would copy where the agent reads it.
  const person = Number(ctx.config.env['SUDO_UID'] ?? Number.NaN);
  if (!Number.isInteger(person) || person === 0) throw new UsageError('egon host env runs through sudo, by the person whose checkout it is: sudo egon host env');
  const readOwn = (path: string): Buffer => {
    const fd = openSync(path, 'r');
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) throw new UsageError(`${path} is not a file; nothing stored`);
      if (st.uid !== person) throw new UsageError(`${path} is not yours: egon host env reads only files of the person behind sudo; nothing stored`);
      return readFileSync(fd);
    } finally {
      closeSync(fd);
    }
  };

  // Every file read and checked first: a problem in the second must not leave the first stored.
  const real = realpathSync(main);
  const plans = profile.localEnv.map((file) => {
    const path = join(main, file);
    let text: string;
    try {
      const at = realpathSync(path);
      if (!at.startsWith(`${real}/`)) throw new UsageError(`${path} points outside ${main}; nothing stored`);
      text = readOwn(at).toString('utf8');
    } catch (error) {
      if (error instanceof UsageError) throw error;
      throw new UsageError(`local_env names ${file}, which cannot be read in ${main} (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}); nothing stored`);
    }
    const problems = envFileProblems(file, text, profile.envAllow);
    if (problems.length > 0) throw new UsageError(`${problems.join('; ')}; nothing stored`);
    return { file, names: envFileNames(text).length, ...hostEnvPlan(text, profile.envAllow, home, env, isFile) };
  });
  const keys = new Map<string, string>();
  for (const key of plans.flatMap((plan) => plan.keys)) {
    const known = keys.get(key.name);
    if (known !== undefined && known !== key.from) throw new UsageError(`${key.name} names two files, ${known} and ${key.from}; nothing stored`);
    keys.set(key.name, key.from);
  }
  const contents = [...keys].map(([name, from]) => ({ name, bytes: readOwn(from) }));

  // <root> is root's (ADR-010 §2.2): root makes env/ for the core user, the project's group reads it.
  const st = lstatSync(env, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) throw new UsageError(`${env} is not a folder; nothing stored`);
  if (!st) mkdirSync(env, { mode: 0o750 });
  chmodSync(env, 0o750);
  await chown(sys, `${p.coreUser}:${p.group}`, env);

  const as = { user: p.coreUser, sudo: ctx.config.bins.sudo };
  for (const key of contents) await writeSharedAs(sys, as, env, join('files', key.name), key.bytes);
  // A key file no line points to any more goes: a credential the profile no longer allows stays nowhere.
  await pruneSharedAs(sys, as, env, [...keys.keys()]);
  const files = join(env, 'files');
  for (const plan of plans) {
    await writeSharedAs(sys, as, env, plan.file, plan.text);
    const moved = plan.keys.map((k) => k.name);
    const below = [`${plan.names} name(s), not shown, for ${p.coreUser} and its agent`, ...(moved.length > 0 ? [`the file of ${moved.join(', ')} in ${files}`] : [])];
    ctx.out.print(outcome('ok', `stored ${join(env, plan.file)}`, look(ctx), below, [files]).join('\n'));
  }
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
  const path = join(dir, secretName);
  // As the core user, never root: secrets/ is the core user's (ADR-010 §2.3). It makes
  // secrets/uat (0700) when it is missing, and refuses a link in its place.
  await writeSecretAs(sys, { user: p.coreUser, sudo: ctx.config.bins.sudo }, dir, secretName, `${value}\n`, true);
  ctx.out.print(outcome('ok', `stored ${path}`, look(ctx), [`not shown, for ${p.coreUser} only`, 'only the remote uat gets it']).join('\n'));
  return EXIT.ok;
}
