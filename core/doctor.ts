// egon doctor (ADR-002 §4): checks what a run needs on this machine and in this
// repository, and says for each finding how to fix it. Without --fix it only reads; it never
// installs, logs in or changes a file. /egon:setup fixes, with the person's consent.
//
// egon doctor --fix (FR 0012) repairs two things that keep `egon run` from running and need no
// decision: the missing worktree of an FR in progress, recreated on fr/<id>, and the missing
// entries in <git common dir>/info/exclude. The worktree comes from the local branch, or from
// origin's only where the run state shows no work that branch lacks (FR 0051); where it does, or
// no branch is left, doctor says why, names a kept branch fr/<id>-blocked-<n> the work may be on
// and leaves the choice to a person: --fix never renames a branch. It never lifts a
// halt or Failed (that is `egon resume`, a person's decision), never installs, logs in or
// touches GitHub, the profile or the agent configuration, and never deletes work: leftovers of
// finished FRs are `egon cleanup`'s, which doctor only names.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { agentDomain, agentExecGap, agentExecKeepOf, agentOf, agentProbe, asAgent, hostLayout, hostProject, type Agent } from './agent.ts';
import { launchdState, parseVmAnswer, readVmStatus, VM_LABEL, VM_PROBE, vmLayout, vmLow, type VmAnswer, type VmStatus } from './vm.ts';
import { SCREENS, SYSTEM } from './design.ts';
import { readUatSecret, storeStep, UAT_SECRET_SERVICE, uatSecretsDir, uatStoreOf, type UatStore } from './uat-secrets.ts';
import { cleanupPlan } from './cleanup.ts';
import { markedProject, prerequisites } from './host/install.ts';
import { defaultSystem, loaded as daemonLoaded, markedAccounts, project, stopped as daemonStopped, EGON_HOST, type HostSystem } from './host/system.ts';
import { frStates } from './run.ts';
import type { Ctx } from './context.ts';
import { branchesElsewhere, leftBehind, oldReservation } from './elsewhere.ts';
import { doneAt } from './steps/release.ts';
import { EgonError, stepsText } from './errors.ts';
import { envFileNames, gitIdentity, reservation } from './env.ts';
import { readLocalEnv } from './local-env.ts';
import { baseProtection, probeJobLog, isProtectedForMerge, requiredChecksOf } from './github/ci.ts';
import { readWorkflows } from './ci-token.ts';
import { GitHub } from './github/client.ts';
import { appFormUrl, ForeignApp, GitHubApp, keyFingerprint, missingPermissions, readAppKey } from './github/app.ts';
import { originRepoName, type RepoName } from './github/client.ts';
import { connect, localHere, usesApp } from './github/identity.ts';
import { whoIsHere } from './instance.ts';
import { APP_KEY_SERVICE, CLAUDE_TOKEN_SERVICE, loadLocal, operationOf, readClaudeToken, tokenExpiry, LOCAL_PATH, type LocalSettings, type NotifyMethod, type TelegramSettings } from './local.ts';
import { findOnPath, LSREGISTER, resolveNotifier } from './local-channel.ts';
import { bunfigCredentialLines, isBunProject, packageManagerAt, playwrightInstall, sessionBunfig } from './bun.ts';
import { keeperPaths, specFilePath, specKeeperPaths } from './fr.ts';
import { liveSession } from './live-session.ts';
import { formatCompactWindow, formatSize, hasStage, isUnprotectedMerge, PROFILE_PATH, type BuildLimit, type Profile } from './profile.ts';
import { personDockerHost } from './cycle.ts';
import { fetchOrigin, loadBaseProfile, readAtRef, locateRepo, remoteFrBranches, type Repo } from './repo.ts';
import { asideStandings, asideTrouble, settleAside } from './aside.ts';
import { headBlob, movedDraftState, settleMovedDrafts } from './drafts.ts';
import { describeSecret } from './secret.ts';
import { readHalt, readLock } from './runstate.ts';
import { findShortcut, shimNumber, shimTemplate } from './shortcut.ts';
import type { FrState } from './state.ts';
import { IN_PROGRESS, isWorktree, strayFiles, worktreeSource } from './worktree.ts';
import { parseSpec, purposeWritten } from './specs.ts';
import { loadFrSet, loadTree, type FrSet } from './store.ts';
import { botApi, migratedLine, telegramAccount, TelegramError, type BotApi, type TgChat } from './telegram.ts';
import { wrap, yourTurn } from './text.ts';
import { Keychain } from './wrap/keychain.ts';
import { describeEnd, run as defaultRun, type Runner } from './wrap/proc.ts';

export type Level = 'ok' | 'warn' | 'error';

export interface Check {
  readonly area: string;
  readonly level: Level;
  readonly detail: string;
  /** What to do, as a command or a step; absent when all is well. */
  readonly fix?: string;
  /** How it could be changed or made better, where nothing is wrong. */
  readonly hint?: string;
  /** A line of the sessions table: who runs with which model and effort, and why. */
  readonly row?: SessionRow;
}

export interface SessionRow {
  readonly name: string;
  readonly model: string;
  readonly effort: string;
  readonly note: string;
}

export interface DoctorOptions {
  /** One tiny real session with the core's isolation (costs a few tokens). */
  readonly live?: boolean;
  readonly keychain?: Keychain;
  /** The user settings of Claude Code, for the check against a user-scope install. */
  readonly userSettings?: string;
  /** How to reach GitHub; tests pass a simulated one. */
  readonly connect?: (profile: Profile) => Promise<GitHub>;
  /** owner/name of origin on GitHub; tests pass it, the core reads the remote. */
  readonly repoName?: RepoName;
  /** Runs the local tools doctor only reads from (`terminal-notifier -diagnose`); tests pass a stub. */
  readonly run?: Runner;
  /** Also what `sudo egon host install` needs, and where this repository's project stands (ADR-010). */
  readonly autonomous?: boolean;
  /** macOS as `egon host` sees it; tests pass a stand-in. */
  readonly system?: HostSystem;
}

/** The Mac's directory service and launchd, read only. */
function hostSystem(options: DoctorOptions): HostSystem {
  return options.system ?? { ...defaultSystem(), runner: options.run ?? defaultRun };
}

/** How the person starts `egon host` in their own terminal. */
const HOST = EGON_HOST;

const MIN_NODE = [22, 18] as const;
const MIN_GIT = [2, 38] as const;
/** `gh api --allow-escape-sequences`: without it gh 2.97.0 and later keep a CI log back. */
const MIN_GH = [2, 97] as const;

export async function doctor(ctx: Ctx, options: DoctorOptions = {}): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);
  const guard = async (area: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      // The person's steps an error carries become the fix.
      const turn = error instanceof EgonError ? error.turn : undefined;
      add({ area, level: 'error', detail: (error as Error).message.split('\n')[0] ?? String(error), ...(turn ? { fix: stepsText(turn) } : {}) });
    }
  };

  // --- this machine ---------------------------------------------------------------------
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  const nodeOk = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  add({ area: 'node', level: nodeOk ? 'ok' : 'error', detail: `Node ${process.versions.node}`, ...(nodeOk ? {} : { fix: 'install Node 22.18 or later, e.g. brew install node' }) });

  await guard('git', async () => {
    const r = await ctx.git.run(['--version'], { cwd: ctx.config.cwd });
    if (r.code !== 0) {
      add({ area: 'git', level: 'error', detail: 'git does not run', fix: 'xcode-select --install, or brew install git' });
      return;
    }
    // git merge-tree --write-tree checks the merge commit of a conflict round (ADR-006 §2.1).
    const [gMajor = 0, gMinor = 0] = (/(\d+)\.(\d+)/.exec(r.stdout)?.slice(1) ?? []).map(Number);
    const gitOk = gMajor > MIN_GIT[0] || (gMajor === MIN_GIT[0] && gMinor >= MIN_GIT[1]);
    add(gitOk ? { area: 'git', level: 'ok', detail: r.stdout.trim() } : { area: 'git', level: 'error', detail: `${r.stdout.trim()}: egon needs git 2.38 or later (merge-tree --write-tree)`, fix: 'brew install git' });
  });

  await guard('gh', async () => {
    const version = await ctx.gh.run(['--version']).catch(() => undefined);
    if (!version || version.code !== 0) {
      add({ area: 'gh', level: 'error', detail: 'gh is not installed', fix: 'brew install gh' });
      return;
    }
    const name = version.stdout.split('\n')[0] ?? 'gh';
    // Only a version that reads as one is judged.
    const v = /([0-9]+)\.([0-9]+)\.[0-9]+/.exec(name);
    if (v && (Number(v[1]) < MIN_GH[0] || (Number(v[1]) === MIN_GH[0] && Number(v[2]) < MIN_GH[1]))) {
      add({ area: 'gh', level: 'error', detail: `${name}: egon needs gh 2.97 or later, which returns a CI log with escape sequences when asked (--allow-escape-sequences)`, fix: 'brew upgrade gh' });
      return;
    }
    // Autonomous, the core user has no login of its own (ADR-010 §2.2); the app is checked below.
    // Settings that do not parse are the finding of 'local settings', not of gh.
    if ((await localHere(ctx).catch(() => undefined))?.local.operation === 'autonomous') {
      add({ area: 'gh', level: 'ok', detail: `${name}; no login of its own: autonomous, the core acts as the GitHub App` });
      return;
    }
    const auth = await ctx.gh.run(['auth', 'status', '--hostname', 'github.com']);
    add(
      auth.code === 0
        ? { area: 'gh', level: 'ok', detail: `${name}, logged in to github.com` }
        : { area: 'gh', level: 'error', detail: 'gh is not logged in to github.com', fix: 'gh auth login (in your own terminal)' },
    );
  });

  let claudeVersion = '';
  await guard('claude', async () => {
    const r = await ctx.claude.run(['--version'], { cwd: ctx.config.cwd, env: ctx.config.env, timeoutMs: 30_000 }).catch(() => undefined);
    if (!r || r.code !== 0) {
      add({ area: 'claude', level: 'error', detail: 'Claude Code does not run', fix: 'install Claude Code: https://code.claude.com' });
      return;
    }
    claudeVersion = r.stdout.trim();
    add({ area: 'claude', level: 'ok', detail: claudeVersion });
  });

  // --- this repository --------------------------------------------------------------------
  let repo: Repo | undefined;
  await guard('repository', async () => {
    repo = await locateRepo(ctx);
    add({ area: 'repository', level: 'ok', detail: repo.main });
  });
  if (!repo) return checks;
  const r = repo;

  // Autonomous, nothing fetches before the daemon runs (install runs this doctor first): the
  // checks below read what GitHub has, not what the core's repository last saw (live,
  // 2026-12-04: a pin one release behind).
  if (operationOf(r) === 'autonomous') {
    await guard('origin', async () => {
      await fetchOrigin(ctx, r);
      add({ area: 'origin', level: 'ok', detail: 'fetched: the checks below read what GitHub has' });
    });
  }

  let profile: Profile | undefined;
  await guard('profile', async () => {
    const loaded = await loadBaseProfile(ctx, r);
    profile = loaded.profile;
    add({ area: 'profile', level: 'ok', detail: `${PROFILE_PATH} on ${loaded.ref}: base ${profile.base}, merge ${profile.merge}, identity ${profile.identity}, language ${profile.language}` });
    if (profile.areas.length > 0) {
      add({ area: 'areas', level: 'ok', detail: `${profile.areas.join(', ')}: FRs in draft/ and ready/ are in one of them; a new module needs a line in areas` });
    }
  });

  if (profile) {
    const p: Profile = profile;
    await guard('fr folders', async () => {
      const tree = await loadTree(ctx, r, `origin/${p.base}`);
      const needed = keeperPaths(p);
      const missing = needed.filter((path) => !tree.files.has(path));
      add(
        missing.length === 0
          ? { area: 'fr folders', level: 'ok', detail: `the ${needed.length} folders for people's FRs keep a .gitkeep` }
          : {
              area: 'fr folders',
              level: 'warn',
              detail: `missing on origin/${p.base}: ${missing.join(', ')}; without it a folder vanishes once it is empty, and nobody can put an FR into it`,
              fix: 'add these empty files through a pull request; /egon:setup does it',
            },
      );
    });
  }

  if (profile && profile.paths.specs !== 'off') {
    const p: Profile = profile;
    const specs = profile.paths.specs;
    // The specs the core reads in finalize (ADR-011 §2.5): one it cannot read stops the FR that names it.
    await guard('specs', async () => {
      const tree = await loadTree(ctx, r, `origin/${p.base}`, specs);
      const all = [...(tree.specs ?? new Map<string, string>())];
      const read = all.map(([capability, text]) => parseSpec(text, specFilePath(specs, capability)));
      const broken = read.flatMap((x) => x.problems);
      // Specs an FR started for a capability that had behaviour before (ADR-011 §2.6).
      const open = read.filter((x) => x.doc?.startedBy !== undefined).length;
      // Specs whose purpose is still the placeholder, as OpenSpec flags it (ADR-011 §2.5).
      const unwritten = read.filter((x) => x.doc !== undefined && !purposeWritten(x.doc.purpose)).length;
      const missing = specKeeperPaths(p).filter((path) => !tree.files.has(path));
      if (missing.length > 0) {
        add({
          area: 'specs',
          level: 'warn',
          detail: `missing on origin/${p.base}: ${missing.join(', ')}; without it the specs folder does not exist until the first FR writes one`,
          fix: 'add these empty files through a pull request; /egon:setup does it',
        });
      }
      add(
        broken.length > 0
          ? { area: 'specs', level: 'warn', detail: `the core cannot read ${broken.join('; ')}`, fix: 'correct the spec in a pull request; an FR that names it stops in finalize until then' }
          : {
              area: 'specs',
              level: 'ok',
              detail:
                all.length === 0
                  ? `none in ${specs}/ yet: an FR's requirements start them, /egon:specs writes them for what already exists`
                  : `${all.length} in ${specs}/, each readable${open === 0 ? '' : `; ${open} not complete yet (a line "Started by FR …"): /egon:specs completes them`}${
                      unwritten === 0 ? '' : `; ${unwritten} without a purpose yet: /egon:specs writes it`
                    }`,
            },
      );
    });
  }

  if (profile) {
    const p: Profile = profile;
    await guard('sessions', async () => {
      for (const check of sessionChecks(p, await loadFrSet(ctx, r, `origin/${p.base}`, p))) add(check);
    });
  }

  let local: LocalSettings | undefined;
  await guard('local settings', async () => {
    const loaded = loadLocal(r);
    local = loaded.settings;
    add({
      area: 'local settings',
      level: 'ok',
      detail: `${loaded.hash ? LOCAL_PATH : `${LOCAL_PATH} (not there; defaults)`}: ${local.operation}, language ${local.language ?? `${profile?.language ?? 'en'} (from the profile)`}`,
    });
  });

  // The login keychain, where the person's secrets are or go (egon secret, egon app-key import).
  // Over SSH it stays locked, and nothing may ask to unlock it: nothing in it can be read or
  // stored. An unlock holds only in the SSH login it ran in: Claude Code, started in another,
  // still found it locked (second Mac, 2026-12-05). Settings with every secret in a file need none.
  if (local?.claudeToken?.source.kind !== 'file' || local.app?.key.kind === 'keychain' || local.telegram?.token.kind === 'keychain') {
    await guard('keychain', async () => {
      const state = await (options.keychain ?? new Keychain(ctx.config.env)).state();
      if (state === 'locked') {
        add({
          area: 'keychain',
          level: 'error',
          detail: 'the login keychain is locked, and this terminal cannot ask to unlock it (as over SSH): nothing in it can be read or stored',
          fix: 'security unlock-keychain in the terminal egon runs in; it asks for your login password. Each SSH login needs its own unlock: for Claude Code, /exit, unlock, then claude --continue',
        });
      } else if (state === 'open') add({ area: 'keychain', level: 'ok', detail: 'the login keychain is open' });
    });
  }

  if (profile) {
    const p: Profile = profile;
    const l = local;
    await guard('test env', async () => {
      for (const check of await testEnvChecks(ctx, p, l?.operation === 'autonomous' ? agentOf(ctx, r, l) : undefined)) add(check);
    });
    await guard('bun', async () => {
      for (const check of await bunChecks(ctx, r, p, l?.operation === 'autonomous')) add(check);
    });
    if (p.localEnv.length > 0 || p.envAllow.length > 0) {
      await guard('local env', async () => {
        for (const check of await localEnvChecks(ctx, r, agentOf(ctx, r, l), p)) add(check);
      });
    }
    // Playwright for egon render (ADR-007 §2.1): attended only, since the core user of an
    // autonomous project renders nothing and has no node_modules; and only for a project that
    // keeps a design, else every project without a UI would be told to install it.
    if (looksForPlaywright(p, l?.operation, r.main)) {
      await guard('design', async () => {
        for (const check of designChecks(r.main, ctx.config.env)) add(check);
      });
    }
    if (hasStage(p, 'remote') && p.uatSecrets.length > 0 && local) {
      const l = local;
      await guard('test env', async () => {
        const store = uatStoreOf(ctx, r, l, options.repoName ?? (await originRepoName(ctx, r)), options.keychain ?? new Keychain(ctx.config.env));
        for (const check of await uatSecretChecks(store, p.uatSecrets)) add(check);
      });
    }
  }

  if (local?.operation === 'autonomous') {
    const l = local;
    // The agent user (ADR-010 §2.5): sudo without a password, its work folder, and no secret of
    // the core's that it could read. Proven by trying, as the agent; nothing is ended here.
    await guard('agent', async () => {
      const agent = agentOf(ctx, r, l);
      const work = await agentProbe(ctx, agent, '-w', agent.workDir);
      if (work.code !== 0) {
        add(
          agent.exec
            ? { area: 'agent', level: 'error', detail: `${agent.user} cannot write to ${agent.workDir} through its wrapper ${agent.exec} (${work.stderr.trim() || `exit ${work.code}`})`, fix: `egon host install --yes, in your own terminal in the project's checkout: it writes the wrapper's sudo rule again (ADR-010 §2.13)` }
            : { area: 'agent', level: 'error', detail: `${agent.user} cannot write to ${agent.workDir} through sudo -n (${work.stderr.trim() || `exit ${work.code}`})`, fix: 'set up the agent user, its sudo rule and its folders as ADR-010 §2.2 and §2.5 describe them' },
        );
        return;
      }
      const files = [l.claudeToken?.source, l.app?.key, l.telegram?.token].flatMap((source) => (source?.kind === 'file' ? [source.path] : []));
      // The secrets of uat too: the core's alone (ADR-010 §2.3).
      if (profile && hasStage(profile, 'remote')) {
        const dir = uatSecretsDir(hostLayout(ctx.config.hostRoot, hostProject(r.main, ctx.config.hostRoot) ?? '').secrets);
        files.push(...profile.uatSecrets.map((name) => join(dir, name)).filter((path) => existsSync(path)));
      }
      const readable: string[] = [];
      for (const path of files) if ((await agentProbe(ctx, agent, '-r', path)).code === 0) readable.push(path);
      add(
        readable.length === 0
          ? { area: 'agent', level: 'ok', detail: `${agent.user} works in ${agent.workDir}; it can read none of the ${files.length} secret file(s)` }
          : { area: 'agent', level: 'error', detail: `${agent.user} can read ${readable.join(', ')}`, fix: 'chmod 600 the file and chmod 700 its folder, owned by the core user (ADR-010 §2.3)' },
      );
    });
    // Its own launchd domain (ADR-010 §2.13): a browser starts only there, and sudo keeps only
    // the names the wrapper lists.
    await guard('agent domain', async () => {
      const agent = agentOf(ctx, r, l);
      const install = `egon host install --yes, in your own terminal in the project's checkout`;
      if (!agent.exec) {
        add({ area: 'agent domain', level: 'warn', detail: `${agent.user} runs in launchd's system domain, where no browser starts: this Mac has no wrapper for it yet`, fix: install });
        return;
      }
      // Every name this release and the profile pass, not only the profile's.
      const gap = agentExecGap(agent, profile?.envPass ?? [], profile?.uatSecrets ?? []);
      if (gap) {
        add({ area: 'agent domain', level: 'error', detail: gap.line, fix: gap.kind === 'name' ? `rename it in ${PROFILE_PATH} (a person's pull request), or leave it out` : install });
        return;
      }
      const keep = agentExecKeepOf(agent);
      const domain = await agentDomain(ctx, agent);
      add(
        domain === 'Background'
          ? { area: 'agent domain', level: 'ok', detail: `${agent.user} runs in its own launchd domain (Background) through ${agent.exec}; sudo keeps ${keep.length} names` }
          : { area: 'agent domain', level: 'error', detail: `${agent.user} runs in ${domain || 'an unknown domain'} through ${agent.exec}, not in its own (Background)`, fix: install },
      );
    });
  }
  // Autonomous, the core acts as the app whatever the profile says: check it before install.
  if (profile && local && usesApp(profile, options.autonomous ? 'autonomous' : local.operation)) {
    const app = local.app;
    await guard('github app', async () => {
      const name = options.repoName ?? (await originRepoName(ctx, r));
      // A key stored before, and settings lost or made anew: name the app it belongs to, not a
      // new app or key (second Mac, 2026-12-05).
      const kept = app ? undefined : await (options.keychain ?? new Keychain(ctx.config.env)).describe(APP_KEY_SERVICE).catch(() => undefined);
      if (kept && /^[0-9]+$/.test(kept.account)) {
        add({
          area: 'github app',
          level: 'error',
          detail: `the Keychain holds the key of GitHub App ${kept.account} (${APP_KEY_SERVICE}), but ${LOCAL_PATH} names no app`,
          fix: `record it in ${LOCAL_PATH}: app_id: "${kept.account}" and app_key: keychain; /egon:setup does it after a yes`,
        });
        return;
      }
      // The person's own gh login reads who owns the repository: an organization gets the app.
      const appForm = async () => {
        const owner = await new GitHub(ctx, name, async () => undefined).call<{ owner?: { type?: string } }>('GET', `repos/${name.owner}/${name.name}`);
        const type = owner.owner?.type === 'Organization' ? 'Organization' : 'User';
        return { type, url: appFormUrl(name, type, `${name.owner}-egon`) } as const;
      };
      if (!app) {
        add({ area: 'github app', level: 'error', detail: 'identity: app, but no app_id and app_key in the local settings', fix: `register the app with ${(await appForm()).url}, then app_id: "<ID>" and app_key: keychain in ${LOCAL_PATH}; /egon:setup guides you through it` });
        return;
      }
      const keychain = options.keychain ?? new Keychain(ctx.config.env);
      const key = await readAppKey(keychain, app);
      const github = new GitHubApp(ctx, app.id, async () => key);
      const info = await github.info();
      add({ area: 'github app', level: 'ok', detail: `${info.name} (${info.slug}, ID ${info.id}); the key ${describeSecret(app.key)} has the fingerprint ${keyFingerprint(key)}; compare it on the app's page (Credentials, Key pairs): one key per machine; a key no machine uses can be deleted` });
      let token;
      try {
        token = await github.token(name);
      } catch (error) {
        if (!(error instanceof ForeignApp)) throw error;
        // Without a gh login (the core user, autonomous) the form is not known: the error's step.
        const form = await appForm().catch(() => undefined);
        // A user's form registers the app for whoever is signed in: only that user can make theirs.
        const who = form?.type === 'User' ? `${name.owner} registers an app, signed in as ${name.owner},` : `register an app that belongs to ${name.owner}`;
        const fix = form
          ? `${who} with ${form.url}, then its app_id: "<ID>" and app_key: keychain in ${LOCAL_PATH}; /egon:setup guides you through it. Only a public app can be installed on ${name.owner} as it is`
          : error.turn && stepsText(error.turn);
        add({ area: 'github app', level: 'error', detail: error.message, ...(fix ? { fix } : {}) });
        return;
      }
      // Deployments: read only with the stage remote: a project without it must not fail on a
      // permission it never uses, and an autonomous daemon loads only once doctor passes.
      const missing = missingPermissions(token.permissions, profile ? hasStage(profile, 'remote') : false);
      add(
        missing.length === 0
          ? { area: 'github app', level: 'ok', detail: `installed on ${name.owner}/${name.name}; token with ${Object.entries(token.permissions).map(([k, v]) => `${k}: ${v}`).join(', ')}` }
          : {
              area: 'github app',
              level: 'error',
              detail: `the installation token lacks ${missing.join(', ')}`,
              fix: `add ${missing.length > 1 ? 'them' : 'it'} on the app's page (Permissions & events, Repository permissions, then Save changes), then accept the new permissions on the installation (Settings, Applications, Configure)`,
            },
      );
    });
  }

  await guard('claude token', async () => {
    if (!local?.claudeToken) {
      // A token stored before, and settings lost or made anew (a fresh clone): name the lines,
      // not a new token (second Mac, 2026-12-05). Only what the Keychain says about the item.
      const user = ctx.config.env['USER'] ?? '';
      const kept = user === '' ? undefined : await (options.keychain ?? new Keychain(ctx.config.env)).describe(CLAUDE_TOKEN_SERVICE, user).catch(() => undefined);
      add(
        kept
          ? {
              area: 'claude token',
              level: 'error',
              detail: `the Keychain holds a Claude token (${CLAUDE_TOKEN_SERVICE}, account ${user}${kept.stored ? `, stored ${kept.stored}` : ''}), but ${LOCAL_PATH} does not name it`,
              fix: `record it in ${LOCAL_PATH}: claude_token: keychain and claude_token_created: "${kept.stored ?? 'YYYY-MM-DD'}" (the day the token was made); /egon:setup does it after a yes`,
            }
          : {
              area: 'claude token',
              level: 'error',
              detail: 'no long-lived token; sessions do not start without it',
              fix: `in your own terminal: claude setup-token, then egon secret claude-token; it asks for the token, hidden, and notes it in ${LOCAL_PATH}`,
            },
      );
      return;
    }
    await readClaudeToken(options.keychain ?? new Keychain(ctx.config.env), local, ctx.config.env['USER'] ?? '');
    const expiry = tokenExpiry(local, ctx.now());
    add(
      expiry?.warning
        ? { area: 'claude token', level: Date.parse(expiry.expires.toISOString()) < ctx.now().getTime() ? 'error' : 'warn', detail: expiry.warning, fix: 'in your own terminal: claude setup-token, then egon secret claude-token; it notes the new claude_token_created' }
        : { area: 'claude token', level: 'ok', detail: `${describeSecret(local.claudeToken.source)} (not shown), valid until ${expiry?.expires.toISOString().slice(0, 10) ?? '?'}` },
    );
  });

  await guard('git identity', async () => {
    const who = await gitIdentity(ctx, r);
    add({ area: 'git identity', level: 'ok', detail: `${who.name} <${who.email}>, author of the sessions' commits` });
  });

  // Drafts egon ready moved that the base has now, or whose pull request is closed (draftChecks).
  if (profile) {
    const p = profile;
    await guard('drafts', async () => {
      for (const check of await draftChecks(ctx, r, p, options.connect)) add(check);
    });
  }

  await guard('git exclude', async () => {
    const path = join(r.commonDir, 'info', 'exclude');
    const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n').map((l) => l.trim()) : [];
    const missing = EXCLUDED.filter((entry) => !lines.includes(entry));
    add(
      missing.length === 0
        ? { area: 'git exclude', level: 'ok', detail: '.egon/ and the local settings are ignored' }
        : { area: 'git exclude', level: 'warn', detail: `not ignored: ${missing.join(', ')}`, fix: `egon doctor --fix, or: printf '%s\\n' ${missing.map((m) => `'${m}'`).join(' ')} >> ${path}` },
    );
  });

  // The agent configuration is changed by a human only (ADR-003 §2.3): CODEOWNERS should say
  // so for every path of it, at any depth.
  await guard('codeowners', async () => {
    const base = profile ? `origin/${profile.base}` : undefined;
    let file: string | undefined;
    let text = '';
    for (const path of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
      const bytes = base ? await readAtRef(ctx, r, base, path) : undefined;
      if (bytes) {
        file = path;
        text = bytes.toString('utf8');
        break;
      }
    }
    const missing = codeownersGaps(text);
    add(
      missing.length === 0
        ? { area: 'codeowners', level: 'ok', detail: `${file} covers the agent configuration` }
        : {
            area: 'codeowners',
            level: 'warn',
            detail: `${file ?? 'no CODEOWNERS'}: not covered at any depth: ${missing.join(', ')}`,
            fix: `in .github/CODEOWNERS, through a pull request: ${missing.map((m) => `${m} @<owner>`).join('; ')}`,
          },
    );
  });

  // apiKeyHelper outranks the token and would bill the API (docs, Authentication).
  await guard('api key helper', async () => {
    const sources: [string, Buffer | undefined][] = [
      ['.claude/settings.json on the base', profile ? await readAtRef(ctx, r, `origin/${profile.base}`, '.claude/settings.json') : undefined],
      ['.claude/settings.json in the checkout', existsSync(join(r.main, '.claude', 'settings.json')) ? readFileSync(join(r.main, '.claude', 'settings.json')) : undefined],
    ];
    const found = sources.filter(([, bytes]) => bytes !== undefined && /"apiKeyHelper"\s*:/.test(bytes.toString('utf8'))).map(([where]) => where);
    add(
      found.length === 0
        ? { area: 'api key helper', level: 'ok', detail: 'none in the project settings' }
        : { area: 'api key helper', level: 'error', detail: `apiKeyHelper in ${found.join(', ')}: it outranks the token and bills the API`, fix: 'remove apiKeyHelper from the project settings' },
    );
  });

  // --- the plugin ------------------------------------------------------------------------
  await guard('plugin', async () => {
    const version = (JSON.parse(readFileSync(join(ctx.config.pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')) as { version?: string }).version ?? '?';
    const settings = profile ? await readAtRef(ctx, r, `origin/${profile.base}`, '.claude/settings.json') : undefined;
    const refs = settings ? [...settings.toString('utf8').matchAll(/"ref"\s*:\s*"([^"]+)"/g)].map((m) => m[1] ?? '') : [];
    const egonPinned = settings !== undefined && /egon/.test(settings.toString('utf8')) && refs.length > 0;
    if (!egonPinned) {
      add({ area: 'plugin', level: 'warn', detail: `version ${version} from ${ctx.config.pluginRoot}; the project does not pin the plugin`, fix: 'pin a tag in .claude/settings.json once the plugin is released' });
    } else {
      const pinned = refs.includes(`v${version}`);
      add({ area: 'plugin', level: pinned ? 'ok' : 'error', detail: `version ${version}; pinned: ${refs.join(', ')}`, ...(pinned ? {} : { fix: `run the plugin at the pinned tag, or raise the pin to v${version} in a PR` }) });
    }
    const userSettings = options.userSettings ?? join(ctx.config.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude'), 'settings.json');
    const userText = existsSync(userSettings) ? readFileSync(userSettings, 'utf8') : '';
    if (/"egon@[^"]*"\s*:\s*true/.test(userText)) {
      add({ area: 'plugin', level: 'error', detail: `egon is enabled in the user scope (${userSettings}); it overrides every pin`, fix: 'claude plugin disable egon --scope user (outside a repository)' });
    }
  });

  // The shortcut egon (templates/egon-shim): a run starts with `egon run` instead of the path of
  // the pinned version, which changes with every release (Boris, 2026-12-02).
  // Autonomous, the daemon and egon host do start the core by its full path.
  if (local?.operation !== 'autonomous') await guard('shortcut', async () => {
    const template = shimTemplate(ctx.config.pluginRoot);
    const found = findShortcut(ctx.config.env['PATH'] ?? '');
    // One shortcut serves every project on the machine, each with its own pin: only one older
    // than this release's counts, by its number (core/shortcut.ts).
    const has = found !== undefined ? shimNumber(readFileSync(found, 'utf8')) : 0;
    const want = shimNumber(readFileSync(template, 'utf8'));
    add(
      found && has >= want
        ? { area: 'shortcut', level: 'ok', detail: `${found} runs the version this repository pins: egon run` }
        : found
          ? { area: 'shortcut', level: 'warn', detail: `${found} is an older copy of the shortcut (egon-shim ${has}, this release's is ${want})`, fix: `egon update renews it; or copy ${template} to ${found} (/egon:setup does it after a yes)` }
          : {
            area: 'shortcut',
            level: 'warn',
            detail: 'no shortcut egon on PATH: a run starts with the full path of the pinned version, which changes with every release',
            fix: `copy ${template} to ~/.local/bin/egon and make it executable (/egon:setup does it after a yes)`,
          },
    );
  });

  // --- channels and notifications -------------------------------------------------------
  await guard('channels', async () => {
    if (local?.operation === 'autonomous' && !local.localChannel && !local.channels['telegram']) {
      add({ area: 'channels', level: 'error', detail: 'autonomous operation needs at least one channel besides the terminal (ADR-008)', fix: `channels in ${LOCAL_PATH}` });
    }
    // The settings accept the key, but there is no adapter behind it (ADR-008 §2.2).
    if (local?.channels['command'] !== undefined) {
      add({ area: 'channels', level: 'warn', detail: 'egon does not send over channels.command yet: it counts as no channel (ADR-008)', fix: `use channels.local or channels.telegram in ${LOCAL_PATH}` });
    }
    if (!local?.localChannel && !local?.telegram) {
      add({ area: 'channels', level: 'warn', detail: 'only the terminal: questions show there, but cannot be answered', fix: `channels:\\n  local: {} in ${LOCAL_PATH}` });
      return;
    }
    if (local.telegram) await telegramChecks(ctx, r, local.telegram, local.operation, options, add);
    if (!local.localChannel) return;
    const notifier = resolveNotifier(ctx, local.localChannel.notify, { group: 'egon', url: () => 'http://127.0.0.1/' });
    const tn = notifier.description.startsWith('terminal-notifier (') ? findOnPath('terminal-notifier', ctx.config.env['PATH'] ?? '') : undefined;
    if (tn) {
      add(await notifierPermission(tn, local.localChannel.notify, options.run ?? defaultRun));
      return;
    }
    // A warning only when auto found nothing better; osascript chosen on purpose is fine.
    const better = local.localChannel.notify === 'auto' && notifier.description === 'osascript';
    add({
      area: 'notifications',
      level: better ? 'warn' : 'ok',
      detail: `${notifier.description}, and the bell`,
      ...(better ? { fix: 'brew install terminal-notifier (its own icon, opens the page when clicked), then egon doctor: macOS asks for its permission once' } : {}),
    });
  });

  // --- base protection, when the core is to merge ----------------------------------------
  if (profile && profile.merge !== 'manual') {
    const p = profile;
    await guard('base protection', async () => {
      const gh = await (options.connect ?? ((x: Profile) => connect(ctx, r, x)))(p);
      const protection = await baseProtection(gh, p.base);
      const ok = isProtectedForMerge(protection);
      const checks = requiredChecksOf(protection, p);
      if (!ok && isUnprotectedMerge(p.merge)) {
        // Chosen on purpose, and still worth seeing every time (ADR-006 §2.1): a warning. The
        // review settings below hold here too: the values never weaken a protection.
        add({
          area: 'base protection',
          level: 'warn',
          detail: `${p.base} has no protection${protection.protected ? ' with a required check' : ''}; egon merges by its own gate alone, with the checks ${checks.join(', ')} (merge: ${p.merge})`,
          fix: `protect ${p.base} with at least one required check if your GitHub plan allows it; until then the profile's required_checks and egon's gate decide`,
        });
      } else {
        add({
          area: 'base protection',
          level: ok ? 'ok' : 'warn',
          detail: ok ? `${p.base} is protected; required: ${checks.join(', ')}` : `${p.base} is not protected with a required check; the core waits for a person to merge (ADR-006)`,
          ...(ok ? {} : { fix: `protect ${p.base} with at least one required check, or set merge: manual` }),
        });
      }
      if (protection.codeOwnerReview && protection.dismissStale === false) {
        add({
          area: 'base protection',
          level: 'error',
          detail: `${p.base} requires a code owner's review but keeps approvals after a push: egon's own pushes (a conflict resolution) would slip changes past an approval; egon does not merge by itself`,
          fix: 'turn on "Dismiss stale pull request approvals when new commits are pushed" (ruleset: dismiss_stale_reviews_on_push: true); /egon:setup shows the command',
        });
      } else if (protection.dismissStale === undefined) {
        add({
          area: 'base protection',
          level: 'warn',
          detail: `the review settings of the classic protection of ${p.base} are not readable with egon's identity; whether a push dismisses approvals is unknown`,
          fix: 'check "Dismiss stale pull request approvals" yourself, or move the rules into a ruleset',
        });
      }
      // Nothing at GitHub stops a push to this base: a branch's code must not get a token that
      // may write it (FR 0020).
      // Its own area, and never an error (FR 0020 R3): a check that could not run is a warning.
      if (!ok && isUnprotectedMerge(p.merge)) {
        try {
          for (const c of await ciTokenChecks(ctx, r, gh, p.base)) add(c);
        } catch (error) {
          add({ area: 'ci token', level: 'warn', detail: `could not check the workflows of ${p.base}: ${(error as Error).message}`, fix: 'run egon doctor again' });
        }
      }
    });
  }

  // --- CI logs: read one as a red check's would be (ADR-004 §2.7) ------------------------
  // Not only the permission: "CI logs are readable (Actions: read)" stood while gh kept every log
  // with escape sequences back (2026-12-14).
  if (profile) {
    const p = profile;
    await guard('ci logs', async () => {
      // Only the reading of logs is at stake: a failure here is a warning, never an error that
      // keeps a daemon from starting (code review).
      let probe: Awaited<ReturnType<typeof probeJobLog>>;
      try {
        const gh = await (options.connect ?? ((x: Profile) => connect(ctx, r, x)))(p);
        probe = await probeJobLog(gh, p.base);
      } catch (error) {
        probe = { kind: 'unreadable', reason: (error as Error).message.split('\n')[0] ?? String(error) };
      }
      add(
        probe.kind === 'none'
          ? { area: 'ci logs', level: 'ok', detail: `no finished GitHub Actions run on ${p.base} yet: no log to read` }
          : probe.kind === 'read'
            ? { area: 'ci logs', level: 'ok', detail: `read the log of job ${probe.job} on ${p.base} as egon would for a red check (${probe.lines} lines in the brief)` }
            : {
                area: 'ci logs',
                level: 'warn',
                detail: `the log of a job on ${p.base} could not be read: ${probe.reason}; for a red check egon would ask a person instead of starting a fix round`,
                fix: "gh 2.97 or later; with identity app, Actions: read on the app's page",
              },
      );
    });
  }

  // --- autonomous operation on this Mac (--autonomous) -----------------------------------
  // The person's checkout, without sudo: what `egon host install` would refuse, then how far the
  // project is. Secrets are not looked at: only root and the core user see into secrets/.
  if (options.autonomous) {
    const sys = hostSystem(options);
    await guard('autonomous', async () => {
      const pre = await prerequisites(ctx, r, sys);
      for (const m of pre.missing) add({ area: 'autonomous', level: 'error', detail: `${m.what}: ${m.why}`, fix: m.fix });
      // What install does itself; the fix is the person's own way, should they want it now.
      for (const f of pre.fixes) add({ area: 'autonomous', level: 'warn', detail: `${f.what}: ${f.why}; ${f.byInstall}`, fix: f.fix });
      const marked = await markedAccounts(sys);
      const name = markedProject(marked, pre.repoName);
      if (!name) {
        if (pre.missing.length === 0) {
          add({ area: 'autonomous', level: 'warn', detail: `${pre.repoName} is not an autonomous project on this Mac yet`, fix: `in your own terminal: ${HOST} install; it lists what it would make, and --yes makes it` });
        }
        return;
      }
      const p = project(ctx, sys, name, pre.repoName);
      const agent = marked.some((m) => m.role === 'agent' && m.name === p.agentUser && m.repoName === pre.repoName);
      if (agent && (await daemonLoaded(sys, p))) {
        add({ area: 'autonomous', level: 'ok', detail: `project ${p.project} runs here: ${p.coreUser} and ${p.agentUser}, daemon ${p.label} loaded; ${HOST} do status shows its run` });
        return;
      }
      if (agent && (await daemonStopped(sys, p))) {
        add({ area: 'autonomous', level: 'warn', detail: `project ${p.project} is stopped (${HOST} stop); it does not run, even after a restart`, fix: `in your own terminal: ${HOST} start ${p.project}` });
        return;
      }
      add({
        area: 'autonomous',
        level: 'warn',
        detail: agent ? `project ${p.project} (${p.coreUser}, ${p.agentUser}) is set up; its daemon ${p.label} is not loaded` : `project ${p.project} has no user ${p.agentUser}`,
        fix: `in your own terminal: each secret with ${HOST} secret <name> (install --yes names the commands), then ${HOST} install --yes; it loads the daemon once egon doctor passes as ${p.coreUser}`,
      });
    });
  }

  // --- the instance (ADR-013) ------------------------------------------------------------------
  // Who this checkout is among the instances on the repository, and what on origin carries its
  // name without run state here: lost, or another checkout has the same name.
  if (profile && local) {
    const base = profile.base;
    const settings = local;
    const read = profile;
    await guard('instance', async () => {
      const here = await whoIsHere(ctx, r, settings);
      const instance = here.instance;
      add({ area: 'instance', level: 'ok', detail: `this checkout is the instance ${instance}${settings.instance === undefined ? (settings.operation === 'autonomous' ? ' (autonomous operation)' : ' (your GitHub login)') : ''}` });
      // Which FRs its run takes by itself (ADR-013 §2.3), and by which login it tells.
      add({ area: 'instance', level: 'ok', detail: here.take === 'mine' ? `take: mine: its run takes the FRs ${here.login ?? ''} moved to ready/, and those without ready_by` : 'take: all: its run takes every eligible FR, whoever moved it to ready/' });
      const remote = await remoteFrBranches(ctx, r);
      // A reservation is read from the branch and the base as origin has them now.
      if (remote.size > 0) await fetchOrigin(ctx, r);
      const elsewhere = await branchesElsewhere(ctx, r, remote, base, instance);
      for (const f of elsewhere.filter((x) => x.mine)) {
        add({
          area: 'instance',
          level: 'warn',
          detail: `fr/${f.id} on origin is reserved under this instance's name${f.since ? ` since ${f.since}` : ''}, but FR ${f.id} has no run state here`,
          fix: `restore the run state, or delete the branch (git push origin --delete fr/${f.id}); if another checkout has the same name, give this one its own: instance in ${LOCAL_PATH}`,
        });
      }
      // Another instance's reservation that looks left behind (ADR-013 §2.7): older than 24 hours
      // and no open pull request. GitHub is asked only where there is an old one. A warning for
      // the people who can free it; egon never does.
      const old = elsewhere.filter((f) => !f.mine && oldReservation(f, ctx.now()));
      try {
        // Asked of the base first, which is here: one that is merged needs no question to GitHub.
        const open: typeof old = [];
        for (const f of old) if (!(await doneAt(ctx, r, `origin/${base}`, read.paths.features, f.id))) open.push(f);
        const gh = open.length > 0 ? await (options.connect ?? ((x: Profile) => connect(ctx, r, x)))(read) : undefined;
        for (const f of gh ? open : []) {
          if (!gh || !(await leftBehind(gh, f, ctx.now(), async () => false))) continue;
          add({
            area: 'instance',
            level: 'warn',
            detail: `fr/${f.id} on origin was reserved by ${f.instance ?? 'someone unknown'} on ${f.since ?? 'an unknown day'}, more than 24 hours ago, and FR ${f.id} has no open pull request: nobody may be working on it`,
            fix: `on the machine that holds it: egon resume ${f.id} --rebuild, or egon implement cancel ${f.id}; if that machine is gone: git push origin --delete fr/${f.id}, and the FR is free`,
          });
        }
      } catch (error) {
        // Nothing of this checkout's instance is wrong when GitHub does not say: a warning that
        // names what could not be asked, as the run goes on without the answer.
        if (!(error instanceof EgonError)) throw error;
        add({ area: 'instance', level: 'warn', detail: `GitHub could not be asked whether ${old.map((f) => `fr/${f.id}`).join(', ')}, reserved elsewhere more than 24 hours ago, ${old.length === 1 ? 'has' : 'have'} an open pull request: ${error.message.split('\n')[0] ?? ''}`, fix: 'run egon doctor again once GitHub answers' });
      }
    });
  }

  // --- run state -------------------------------------------------------------------------
  await guard('run state', async () => {
    const lock = readLock(r);
    const halt = readHalt(r);
    const states = frStates(r);
    const failed = states.filter((s) => s.status === 'failed');
    if (halt) add({ area: 'run state', level: 'warn', detail: `the queue is halted: ${halt.reason}`, fix: 'after fixing it: egon resume' });
    for (const s of failed) add({ area: 'run state', level: 'warn', detail: `FR ${s.id} is Failed: ${s.failure?.message ?? ''}`, fix: `after fixing it: egon resume ${s.id}` });
    if (lock) add({ area: 'run state', level: 'ok', detail: `lock held by '${lock.command}', pid ${lock.pid}, since ${lock.since}` });
    let troubled = 0;
    for (const s of states.filter((x) => IN_PROGRESS.includes(x.status))) {
      const trouble = await worktreeTrouble(ctx, r, s);
      if (!trouble) continue;
      if (trouble.finishing) {
        add({ area: 'run state', level: 'ok', detail: `FR ${s.id} (${s.status})${trouble.detail}` });
        continue;
      }
      troubled += 1;
      add({ area: 'run state', level: 'error', detail: `FR ${s.id} (${s.status})${trouble.detail}`, fix: trouble.fix });
    }
    const leftovers = (await cleanupPlan(ctx, r)).filter((i) => i.remove).length;
    if (leftovers > 0) {
      add({ area: 'run state', level: 'warn', detail: `egon cleanup would remove ${leftovers} item(s) that finished FRs left behind`, fix: 'egon cleanup lists them; egon cleanup --yes removes them' });
    }
    const unexpected = [...new Set(states.flatMap((s) => s.sessions.flatMap((x) => x.loaded?.unexpected ?? [])))];
    if (unexpected.length > 0) {
      add({ area: 'sessions', level: 'warn', detail: `sessions loaded more than egon and Claude Code's built-ins: ${unexpected.join(', ')}`, fix: 'see ADR-002 2.5; find where it comes from (project settings, plugin dir)' });
    }
    if (!halt && failed.length === 0 && unexpected.length === 0 && troubled === 0) add({ area: 'run state', level: 'ok', detail: `no halt, nothing Failed${lock ? '' : ', no lock'}` });
  });

  // --- one real session -------------------------------------------------------------------
  if (options.live && local?.claudeToken && profile) {
    const p = profile;
    const l = local;
    await guard('live session', async () => {
      const token = await readClaudeToken(options.keychain ?? new Keychain(ctx.config.env), l, ctx.config.env['USER'] ?? '');
      // As the sessions run: the agent, with its Claude configuration (ADR-010 §2.4).
      const live = await liveSession(ctx, r, p, l, token);
      if (!live.ok) {
        add({ area: 'live session', level: 'error', detail: live.detail, fix: 'check the token (claude setup-token) and the login' });
        return;
      }
      add({ area: 'live session', level: live.unexpected.length === 0 ? 'ok' : 'warn', detail: live.detail });
    });
  }
  return checks;
}

/**
 * FR 0020: the workflows on the base that run a branch's code, each job's token, and the
 * repository's default where a job relies on it. egon's GitHub App may not read the default
 * (403, live 2026-12-12); a person's `gh` login may.
 */
export async function ciTokenChecks(ctx: Ctx, r: Repo, gh: GitHub, base: string): Promise<Check[]> {
  const { workflows, unreadable } = await readWorkflows(ctx, r, `origin/${base}`, base);
  const running = workflows.filter((w) => w.runsBranchCode);
  let fallback: 'read' | 'write' | undefined;
  let unread = "egon's identity cannot read";
  if (running.some((w) => w.jobs.some((j) => j.token === 'default'))) {
    const d = await gh.request<{ default_workflow_permissions?: string }>('GET', gh.path('actions/permissions/workflow'));
    if (d.status === 200) fallback = d.data.default_workflow_permissions === 'write' ? 'write' : 'read';
    else if (d.status !== 403) unread = `egon could not read (HTTP ${d.status})`;
  }
  const checks: Check[] = unreadable.map((u) => ({
    area: 'ci token',
    level: 'warn' as const,
    detail: `${u.file} is not readable as YAML (${u.problem}); egon cannot tell what its jobs may write`,
    fix: `make ${u.file} valid YAML without anchors, then egon doctor`,
  }));
  for (const w of running) {
    const write = w.jobs.filter((j) => j.token === 'write').map((j) => j.name);
    const unknown = fallback === 'read' ? [] : w.jobs.filter((j) => j.token === 'default').map((j) => j.name);
    if (write.length === 0 && unknown.length === 0) continue;
    const parts = [
      ...(write.length > 0 ? [`job(s) ${write.join(', ')} may write the contents with the CI's token`] : []),
      ...(unknown.length > 0 ? [`job(s) ${unknown.join(', ')} take the repository's default, which ${fallback === 'write' ? 'is write' : unread}`] : []),
    ];
    checks.push({
      area: 'ci token',
      level: 'warn',
      detail: `${w.file} runs a branch's code: ${parts.join('; ')}; with no protection on ${base}, such code could push to it past egon's gate`,
      fix: `add "permissions: contents: read" at the top of ${w.file}; a job that must write goes into a workflow of its own that runs only on a push to ${base}`,
    });
  }
  if (checks.length === 0) {
    checks.push({
      area: 'ci token',
      level: 'ok',
      detail: running.length === 0 ? `no workflow on ${base} runs a branch's code` : `the workflows that run a branch's code have read-only tokens: ${running.map((w) => w.file).join(', ')}`,
    });
  }
  return checks;
}

/**
 * FR 0021: the local env files as the run copies them (an error for what keeps one out of a
 * clone), and a warning for each name the profile allows, which sessions and the code they
 * write may use within its rights.
 */
export async function localEnvChecks(ctx: Ctx, r: Repo, agent: Agent, p: Pick<Profile, 'envAllow' | 'localEnv' | 'envPass'>): Promise<Check[]> {
  const checks: Check[] = [];
  const carried = new Set<string>(p.envPass.filter((n) => p.envAllow.some((a) => a.toUpperCase() === n.toUpperCase())));
  for (const file of p.localEnv) {
    const read = readLocalEnv(r, agent, p, file);
    if ('problem' in read) {
      checks.push({ area: 'local env', level: 'error', detail: read.problem, fix: agent.user ? `fix ${file} in your checkout, then sudo egon host env` : `fix ${file}: leave the name out, or allow it in env_allow if it is a cloud or registry name` });
      continue;
    }
    for (const { name } of envFileNames(read.text)) if (p.envAllow.some((a) => a.toUpperCase() === name.toUpperCase())) carried.add(name);
    // Attended the person's checkout tells; autonomous the agent's clones are checked by the run.
    if (!agent.user && (await ctx.git.run(['check-ignore', '--quiet', '--', file], { cwd: r.main })).code !== 0) {
      checks.push({ area: 'local env', level: 'error', detail: `${file} is not ignored by git: a copy in a clone could land in a commit`, fix: `add ${file} to .gitignore through a pull request` });
      continue;
    }
    checks.push({ area: 'local env', level: 'ok', detail: `${file} goes into every clone (${envFileNames(read.text).length} name(s))` });
  }
  for (const name of [...carried].sort()) {
    checks.push({
      area: 'local env',
      level: 'warn',
      detail: `sessions and the code they write may use ${name}, a ${reservation(name)?.reason.includes('cloud') ? 'cloud' : 'registry'} credential the profile allows (env_allow)`,
      fix: 'give it only what a session may do: a project, an account or a token of its own, with a budget or a scope as small as the tests need',
    });
  }
  return checks;
}

/** The paths of the agent configuration CODEOWNERS does not cover at any depth. */
export function codeownersGaps(text: string): string[] {
  const rules = text
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim().split(/\s+/))
    .filter((parts) => parts.length >= 2 && (parts[0] ?? '') !== '')
    .map((parts) => (parts[0] ?? '').replace(/^\*\*\//, '').replace(/\/\*\*$/, '/'));
  const wanted: [string, string[]][] = [
    ['.claude/', ['.claude/', '.claude']],
    ['CLAUDE.md', ['CLAUDE.md']],
    ['AGENTS.md', ['AGENTS.md']],
    ['.mcp.json', ['.mcp.json']],
  ];
  return wanted.filter(([, forms]) => !rules.some((rule) => forms.includes(rule))).map(([name]) => name);
}

/** What `.git/info/exclude` must name: the core's folder and the local settings. */
const EXCLUDED = ['.egon/', LOCAL_PATH] as const;

interface WorktreeTrouble {
  /** For the check, after "FR <id> (<status>)". */
  readonly detail: string;
  readonly fix: string;
  /** Where --fix recreates the worktree from; absent when it cannot. */
  readonly from?: { readonly label: string; readonly origin: boolean };
  /** A folder with only macOS's own files in the way, which --fix removes first. */
  readonly clear?: boolean;
  /** Why --fix cannot repair it. */
  readonly why?: string;
  /**
   * Merged and post_merge green: finish had begun and was cut off (egon host stop, second Mac,
   * 2026-12-06). Its worktree and branches going is finish's own work; the next run ends it.
   */
  readonly finishing?: true;
}

/** Whether an FR in progress has its worktree on fr/<id>, and if not, whether --fix can help. */
async function worktreeTrouble(ctx: Ctx, repo: Repo, state: FrState): Promise<WorktreeTrouble | undefined> {
  const branch = `fr/${state.id}`;
  const path = state.worktree;
  const present = existsSync(path);
  if (present && (await isWorktree(ctx, repo, path))) {
    const on = (await ctx.git.run(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: path })).stdout.trim();
    if (on === branch) return undefined;
    const why = `worktree ${path} is on '${on}', not on ${branch}`;
    return { detail: `: ${why}`, fix: 'a person needs to look at the worktree; egon doctor --fix does not change it', why };
  }
  if (present) {
    const stray = strayFiles(path);
    if (stray.length > 0) {
      const why = `${path} is not a git worktree, but holds files: ${stray.slice(0, 10).join(', ')}`;
      return { detail: `: ${why}`, fix: 'move the files away, then egon doctor --fix', why };
    }
  }
  const source = await worktreeSource(ctx, repo, state);
  if (source.from === 'finishing') {
    return { detail: ` is merged and post_merge is green; its worktree is already gone, as finish removes it: the next run finishes it`, fix: '', finishing: true };
  }
  if (source.from === 'none') {
    const decides = "a person decides which branch holds the FR's work";
    const none = source.branchless ? ` and no branch ${branch}, here or on origin${source.kept ? `; the FR's work may be on ${source.kept}` : ''}` : `: ${source.why}`;
    return {
      detail: ` has no worktree at ${path}${none}`,
      fix: source.kept ? `${decides}; where it is ${source.kept}: git branch -m ${source.kept} ${branch}, then egon doctor --fix` : `${decides} (egon status shows the FR)`,
      why: source.why,
    };
  }
  const local = source.from === 'local';
  return {
    detail: ` has no worktree at ${path}`,
    fix: `egon doctor --fix recreates it from ${local ? branch : `origin/${branch}`}`,
    from: local ? { label: 'the local branch', origin: false } : { label: `origin/${branch}`, origin: true },
    clear: present,
  };
}

/**
 * egon doctor --fix (FR 0012): recreates the missing worktree of every FR in progress and adds
 * the missing entries of `info/exclude`. One line per repair made or not made; the caller holds
 * the lock.
 */
export async function repairRunState(ctx: Ctx, repo: Repo): Promise<string[]> {
  const lines: string[] = [];
  for (const s of frStates(repo).filter((x) => IN_PROGRESS.includes(x.status))) {
    const trouble = await worktreeTrouble(ctx, repo, s);
    // Merged and cut off in finish: nothing to repair, the next run ends it.
    if (!trouble || trouble.finishing) continue;
    if (!trouble.from) {
      lines.push(`not fixed: FR ${s.id}: ${trouble.why ?? trouble.detail}`);
      continue;
    }
    const branch = `fr/${s.id}`;
    try {
      // Only macOS's own files, checked above; git would refuse a folder that is not empty.
      if (trouble.clear) rmSync(s.worktree, { recursive: true, force: true });
      // A registration whose folder is gone would make git refuse the path.
      await ctx.git.out(['worktree', 'prune'], { cwd: repo.main });
      const add = trouble.from.origin
        ? ['worktree', 'add', '--quiet', '--no-track', '-b', branch, s.worktree, `refs/remotes/origin/${branch}`]
        : ['worktree', 'add', '--quiet', s.worktree, branch];
      await ctx.git.out(add, { cwd: repo.main });
      lines.push(`fixed: FR ${s.id}: worktree ${relative(repo.main, s.worktree)} recreated on ${branch} (from ${trouble.from.label})`);
    } catch (error) {
      lines.push(`not fixed: FR ${s.id}: ${((error as Error).message.split('\n')[0] ?? '').trim()}`);
    }
  }
  try {
    const { profile } = await loadBaseProfile(ctx, repo);
    for (const line of await settleMovedDrafts(ctx, repo, profile)) lines.push(`fixed: ${line}`);
    for (const s of (await settleAside(ctx, repo, profile, () => connect(ctx, repo, profile))).lines) lines.push(`${s.back ? 'fixed' : 'not fixed'}: ${s.line}`);
  } catch {
    // No profile on the base: no draft egon ready could have moved.
  }
  const exclude = join(repo.commonDir, 'info', 'exclude');
  const text = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  const have = text.split('\n').map((l) => l.trim());
  const missing = EXCLUDED.filter((entry) => !have.includes(entry));
  if (missing.length > 0) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `${text === '' || text.endsWith('\n') ? '' : '\n'}${missing.join('\n')}\n`);
    lines.push(`fixed: ${exclude}: added ${missing.join(', ')}`);
  }
  return lines;
}

/**
 * The findings for a person. With `turn`, errors end in the block "Your turn": /egon:setup goes
 * through them. Warnings alone leave no step, a person may keep them; and the core's doctor in an
 * autonomous project leaves the step to egon host install, which ran it.
 */
/**
 * The test stages (ADR-004 §2.2): which, with their commands, and with `local` the Docker the
 * commands get: attended the person's current context, autonomous the project's own daemon in
 * egon's VM (ADR-010 §2.12).
 */
export async function testEnvChecks(ctx: Ctx, p: Profile, autonomous: Agent | undefined): Promise<Check[]> {
  if (p.testEnv.length === 0) return [{ area: 'test env', level: 'ok', detail: 'none: no instance and no uat (test_env)' }];
  const c = p.commands;
  const local = hasStage(p, 'local');
  const checks: Check[] = [
    {
      area: 'test env',
      level: 'ok',
      detail: `stage${p.testEnv.length > 1 ? 's' : ''} ${p.testEnv.join(', ')}: ${local ? `up \`${c.up}\`, ` : ''}uat \`${c.uat}\`${local ? `, ${c.down === '' ? 'no down' : `down \`${c.down}\``}` : ''}`,
    },
  ];
  if (hasStage(p, 'remote')) {
    checks.push({
      area: 'test env',
      level: 'ok',
      detail: `remote: the deployment of a PR's head in the environment ${p.deployEnvironment}, within ${p.limits.deployMinutes} min, at a URL of ${p.deployUrl.join(', ')}; ${p.uatSecrets.length === 0 ? 'no uat secrets' : `uat gets ${p.uatSecrets.join(', ')}`}`,
    });
  }
  if (!local) return checks;
  if (autonomous) return [...checks, ...(await vmChecks(ctx, p, autonomous))];
  const host = await personDockerHost(ctx);
  checks.push({
    area: 'test env',
    level: 'ok',
    detail: host
      ? `up, uat and down get DOCKER_HOST ${host}, from your current Docker context, and egon's own DOCKER_CONFIG without a registry login`
      : 'no Docker context found: up, uat and down get no DOCKER_HOST, which is fine for an up without Docker',
  });
  return checks;
}

/**
 * Autonomous with local: egon's Docker VM (ADR-010 §2.12) as it is now, without root: launchd
 * says whether its service runs, the project's own daemon answers the agent, and one container
 * there reads the VM's mounts and disk. Nobody but the VM's owner may ask limactl. Where the
 * container cannot say, the disk is the night's report's.
 */
async function vmChecks(ctx: Ctx, p: Profile, agent: Agent): Promise<Check[]> {
  // What the project's daemon and its image answer is the agent's: no control character of it
  // reaches the terminal.
  const check = (level: Level, detail: string, fix?: string): Check => ({ area: 'test env', level, detail: detail.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '), ...(fix ? { fix } : {}) });
  if (!p.instance) return [check('ok', 'no instance in the profile: up runs as a plain process, without Docker')];
  const install = 'egon host install --yes, in your own terminal in your checkout of this repository';

  const service = await ctx.runShell(`exec /bin/launchctl print system/${VM_LABEL}`, { cwd: '/', env: { PATH: '/usr/bin:/bin' }, timeoutMs: 30_000 });
  if (service.code !== 0) {
    return [
      check(
        'error',
        `the profile has instance, and launchd does not have ${VM_LABEL}, the service of egon's Docker VM (launchctl print: ${describeEnd(service)})`,
        `sudo launchctl bootstrap system /Library/LaunchDaemons/${VM_LABEL}.plist loads it; if the VM was never set up: ${install}`,
      ),
    ];
  }
  const state = launchdState(service.stdout);
  if (state !== undefined && state !== 'running') {
    return [check('error', `${VM_LABEL}, the service of egon's Docker VM, does not run: launchd says "${state}"`, `sudo launchctl kickstart system/${VM_LABEL}`)];
  }
  const socket = (agent.dockerHost ?? '').replace(/^unix:\/\//, '');
  if (!agent.dockerHost || !existsSync(socket)) {
    return [
      check(
        'error',
        `${socket || 'the socket'} of this project's Docker daemon in egon's VM is not there: the VM still starts, or the project is not set up in it`,
        `run egon doctor again in a minute; if it stays so: ${install}`,
      ),
    ];
  }

  const { dockerHost } = agent;
  const docker = (script: string, timeoutMs: number) =>
    ctx.runShell(script, {
      cwd: '/',
      // The core's own PATH, Homebrew's first, as launchd gives the daemon: docker is Homebrew's.
      env: { PATH: ctx.config.env['PATH'] ?? '/usr/bin:/bin', HOME: agent.home ?? '/var/empty', DOCKER_HOST: dockerHost, DOCKER_CONFIG: join(agent.home ?? '/var/empty', 'tmp', 'docker-doctor'), EGON_DOCKER_BIN: ctx.config.bins.docker },
      timeoutMs,
      ...asAgent(agent),
    });
  const info = await docker(`exec "$EGON_DOCKER_BIN" info --format '{{.ServerVersion}}'`, 30_000);
  if (info.code !== 0) {
    return [
      check(
        'error',
        `${agent.user ?? 'the agent'} gets no answer from ${dockerHost}: ${(info.stderr || info.stdout).trim().split('\n').at(-1) || describeEnd(info)}`,
        `${install}; it sets up the daemon again and changes nothing that is already correct`,
      ),
    ];
  }
  const checks: Check[] = [
    check('ok', `up, uat and down get this project's own Docker daemon in egon's VM (Docker ${info.stdout.trim()}), ${p.instance.cpus} CPU, ${formatSize(p.instance.memoryMiB)}, ${formatSize(p.instance.diskMiB)}`),
  ];

  // With no config, docker takes a credential helper it finds on PATH, and its logins with it:
  // the pull of busybox goes with the system's PATH, where Homebrew's helpers are not.
  // `docker run` passes TERM on to the container and stays until that ends, and behind sudo the
  // core's KILL does not reach it: at the limit the agent's own shell ends it, after 3 s, and
  // waits until it is gone.
  const asked = await docker(
    `bin=$(command -v "$EGON_DOCKER_BIN") || exit 127
PATH=/usr/bin:/bin
"$bin" ${VM_PROBE} & run=$!
trap 'kill -TERM $run; for i in 1 2 3; do sleep 1; kill -0 $run || exit 143; done; kill -KILL $run; wait $run; exit 137' TERM
wait $run`,
    60_000,
  );
  const answer: VmAnswer | string = asked.timedOut ? 'the container did not end within a minute' : asked.code === 0 ? parseVmAnswer(asked.stdout) : dockerWhy(asked.stderr) || describeEnd(asked);
  const share = (disk: { readonly total: number; readonly free: number }) => `${Math.floor((disk.free / disk.total) * 100)} %`;
  const more = `the nightly prune removes unused images and the build cache under a tenth; for more disk: a larger instance.disk in the profile, then ${install}`;
  const l = vmLayout(ctx.config.hostRoot);
  const night = readVmStatus(l.status);
  const pruned = night ? `the prune of ${night.at.slice(0, 16).replace('T', ' ')} UTC` : '';

  if (typeof answer !== 'string') {
    const free = `${share(answer.disk)} of its disk free`;
    if (answer.macMounts.length > 0) {
      checks.push(
        check(
          'error',
          `egon's VM mounts files of the Mac, which every container of a project reaches: ${answer.macMounts.map((m) => `${m.at} (${m.type})`).join(', ')}; egon makes the VM without a mount, so it was changed outside egon`,
          `as root, set mounts: null in ${l.limaYaml}, then sudo launchctl kickstart -k system/${VM_LABEL}, which restarts the VM and ends the instances that are up in it`,
        ),
      );
    } else checks.push(check('ok', `egon's VM mounts no file of the Mac and has ${free}`));
    if (vmLow(answer)) checks.push(check('warn', `egon's VM has ${free} now, less than a tenth`, more));
  } else {
    checks.push(check('warn', `egon's VM could not be asked: ${answer}; its mounts are not checked, and its disk is the last report's`, 'run egon doctor again; it asks with a container of the image busybox, which the daemon pulls once from Docker Hub'));
    if (night?.disk) {
      const at = `${share(night.disk)} of the disk of egon's VM free after ${pruned}${hoursAgo(ctx.now(), night)}`;
      checks.push(vmLow(night) ? check('warn', at, more) : check('ok', at));
    } else checks.push(check('ok', "the free space of the VM's disk is not known"));
  }

  // Each on its own: a failed prune is often why the disk ran low. The project's folder holds its
  // work folder (agent.ts, hostLayout).
  const mine = (night?.failed ?? []).filter((f) => f.project === basename(dirname(agent.workDir)) || f.project === '*');
  if (!night) checks.push(check('ok', "the VM's nightly prune has not run yet"));
  else if (mine.length > 0) checks.push(check('warn', `${pruned} failed for this project (${mine.map((f) => f.step).join(', ')})`, `${l.log} has its output`));
  return checks;
}

/** Why `docker run` failed: its own first line, not the "Unable to find image" of a pull before it. */
function dockerWhy(stderr: string): string {
  const lines = stderr.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  return lines.find((line) => line.startsWith('docker: ')) ?? lines[0] ?? '';
}

/** `, 30 hours ago`; nothing where the report's time is none. */
function hoursAgo(now: Date, night: VmStatus): string {
  const hours = Math.floor((now.getTime() - Date.parse(night.at)) / 3_600_000);
  return Number.isNaN(hours) ? '' : `, ${Math.max(0, hours)} hour${hours === 1 ? '' : 's'} ago`;
}

/** Whether doctor looks for Playwright: a design kept in this checkout, attended (FR 0017 R6.4). */
export function looksForPlaywright(profile: Pick<Profile, 'paths'>, operation: string | undefined, main: string): boolean {
  const design = profile.paths.design;
  return design !== 'off' && operation !== 'autonomous' && [SYSTEM, SCREENS].some((sub) => existsSync(join(main, design, sub)));
}

/**
 * Playwright and its Chromium in the project, for egon render (ADR-007 §2.1), read from
 * node_modules without loading the package: its version, and the browser revision its
 * browsers.json names in Playwright's cache. A missing one is a warning.
 */
export function designChecks(top: string, env: Readonly<Record<string, string>>): Check[] {
  // The project's own package manager, by its lockfile (FR 0022).
  const pw = playwrightInstall(packageManagerAt(top));
  const install = `${pw.add} && ${pw.browser}`;
  const pkg = ['playwright', '@playwright/test'].map((name) => join(top, 'node_modules', name, 'package.json')).find((path) => existsSync(path));
  if (!pkg) return [{ area: 'design', level: 'warn', detail: 'no Playwright in node_modules: egon render renders the design with the project\'s own', fix: install }];
  const version = (JSON.parse(readFileSync(pkg, 'utf8')) as { version?: string }).version ?? '?';
  const browsers = join(top, 'node_modules', 'playwright-core', 'browsers.json');
  const revision = existsSync(browsers) ? (JSON.parse(readFileSync(browsers, 'utf8')) as { browsers?: { name: string; revision: string }[] }).browsers?.find((b) => b.name === 'chromium-headless-shell' || b.name === 'chromium')?.revision : undefined;
  const cache = env['PLAYWRIGHT_BROWSERS_PATH'] || join(env['HOME'] ?? '', 'Library', 'Caches', 'ms-playwright');
  const found = revision !== undefined && ['chromium_headless_shell', 'chromium'].some((n) => existsSync(join(cache, `${n}-${revision}`)));
  return found
    ? [{ area: 'design', level: 'ok', detail: `Playwright ${version} with its Chromium ${revision}: egon render can render the design` }]
    : [{ area: 'design', level: 'warn', detail: `Playwright ${version} has no Chromium${revision ? ` ${revision}` : ''} in ${cache}`, fix: `${pw.browser}, in the project` }];
}

/**
 * A Bun project (FR 0022): Bun on the PATH its commands run with, and, attended, the global
 * `.bunfig.toml` a session's Bun reads, warned of when it holds a registry credential as a value
 * (Boris, 2026-12-13: a warning). Autonomous, the agent's HOME is its own. Nothing for a project
 * without Bun's lockfile on the base.
 */
export async function bunChecks(ctx: Ctx, r: Repo, p: Pick<Profile, 'base' | 'envPass'>, autonomous: boolean): Promise<Check[]> {
  if (!(await isBunProject(ctx, r, `origin/${p.base}`))) return [];
  const checks: Check[] = [];
  const bun = findOnPath('bun', ctx.config.env['PATH'] ?? '');
  checks.push(
    bun
      ? { area: 'bun', level: 'ok', detail: `Bun's lockfile on origin/${p.base}; bun is ${bun}` }
      : { area: 'bun', level: 'error', detail: `origin/${p.base} has Bun's lockfile, and bun is not on the PATH: the project's commands and its sessions need it`, fix: autonomous ? 'sudo egon host install --yes gets it from Homebrew' : 'brew install bun' },
  );
  if (autonomous) return checks;
  const bunfig = sessionBunfig(ctx.config.env, p.envPass);
  let text: string | undefined;
  try {
    text = bunfig ? readFileSync(bunfig, 'utf8') : undefined;
  } catch {
    // Missing or unreadable (a folder, no rights): Bun skips such a file too (bun.com/docs, bunfig).
    text = undefined;
  }
  if (bunfig && text !== undefined) {
    const lines = bunfigCredentialLines(text);
    const home = ctx.config.env['HOME'];
    const shown = home && bunfig.startsWith(`${home}/`) ? `~/${bunfig.slice(home.length + 1)}` : bunfig;
    for (const line of lines) {
      checks.push({
        area: 'bun',
        level: 'warn',
        detail: `${shown}:${line} holds a registry credential: a session's bun install and bun publish log in with it`,
        fix: `write the value as $NAME, a variable egon does not pass to sessions, or keep it out of ${shown}`,
      });
    }
  }
  return checks;
}

/** Every secret of the remote `uat` stored (ADR-004 §2.2); a missing one is an error with its command. */
export async function uatSecretChecks(store: UatStore, names: readonly string[]): Promise<Check[]> {
  const missing: string[] = [];
  for (const name of names) if ((await readUatSecret(store, name)) === undefined) missing.push(name);
  const where = store.kind === 'files' ? `files in ${store.dir}` : `the Keychain (${UAT_SECRET_SERVICE})`;
  if (missing.length === 0) return [{ area: 'test env', level: 'ok', detail: `the uat secrets (${names.join(', ')}) are in ${where} (not shown); only the remote uat gets them` }];
  return missing.map((name) => {
    const s = storeStep(store, name);
    return { area: 'test env', level: 'error', detail: `the uat secret ${name} is not stored (${where})`, fix: `${s.say} ${s.copy.join('; ')}` };
  });
}

/** Where a check is shown, by its area; an area not named here goes to Other. */
const GROUPS: readonly (readonly [string, readonly string[]])[] = [
  ['This Mac', ['node', 'git', 'gh', 'claude', 'claude token', 'live session', 'keychain', 'shortcut']],
  ['Repository', ['repository', 'origin', 'profile', 'test env', 'design', 'areas', 'fr folders', 'specs', 'local settings', 'git identity', 'git exclude', 'drafts', 'codeowners', 'api key helper', 'plugin']],
  ['GitHub', ['github app', 'base protection']],
  ['Channels', ['channels', 'telegram', 'notifications']],
  ['Sessions', ['sessions']],
  ['Autonomous', ['agent', 'autonomous']],
  ['Run state', ['run state']],
];

/** The width doctor writes to: the terminal's, at most this. */
const MAX_WIDTH = 100;

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface FormatOptions {
  /** The block "Your turn" after errors (not for the core's own doctor). */
  readonly turn?: boolean;
  /** What is checked, for the first line: the repository's folder name. */
  readonly title?: string;
  /** The terminal's columns; MAX_WIDTH when there is none. */
  readonly width?: number;
  /** Colour for the marks and headings (a terminal, and no NO_COLOR). */
  readonly color?: boolean;
}

/**
 * The checks for a person (Boris, 2026-12-05: readable, not 25 lines of ok with an error
 * between them): what needs attention first, with its fix; then every group under a heading,
 * each check one mark and its text wrapped to the width; the sessions as a table. `--json`
 * gives the checks themselves.
 */
export function formatChecks(checks: readonly Check[], options: FormatOptions = {}): string {
  const width = Math.min(options.width ?? MAX_WIDTH, MAX_WIDTH);
  const paint = (code: string, text: string) => (options.color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const MARK: Readonly<Record<Level, string>> = { ok: paint('32', '✓'), warn: paint('33', '!'), error: paint('31', '✗') };
  const label = Math.max(...checks.filter((c) => c.area !== 'sessions' || !c.row).map((c) => c.area.length), 4);
  const pad = ' '.repeat(label + 6);
  const notes = (c: Check, withFix: boolean) => [
    ...(withFix && c.fix ? wrap(c.fix, `${pad}     `, width, `${pad}fix: `) : []),
    ...(c.hint ? wrap(c.hint, `${pad}      `, width, `${pad}hint: `) : []),
  ];
  // The mark goes in after wrapping: its colour codes have no width on the screen.
  const line = (c: Check, withFix: boolean) => {
    const [first = '', ...rest] = wrap(c.detail, pad, width, `  * ${c.area.padEnd(label)}  `);
    return [first.replace('*', MARK[c.level]), ...rest, ...notes(c, withFix)];
  };
  const errors = checks.filter((c) => c.level === 'error');
  const warnings = checks.filter((c) => c.level === 'warn');
  const summary = `${count(errors.length, 'error')}, ${count(warnings.length, 'warning')}`;

  const out = [[`egon doctor`, ...(options.title ? [options.title] : []), summary].join(' · '), ''];
  if (errors.length + warnings.length > 0) {
    out.push(paint('1', 'Needs attention'));
    for (const c of [...errors, ...warnings]) out.push(...line(c, true));
    out.push('');
  }
  const known = new Set(GROUPS.flatMap(([, areas]) => areas));
  for (const [title, areas] of [...GROUPS, ['Other', [...new Set(checks.map((c) => c.area).filter((a) => !known.has(a)))]] as const]) {
    const mine = checks.filter((c) => areas.includes(c.area));
    if (mine.length === 0) continue;
    const rows = mine.filter((c) => c.row);
    if (rows.length > 0) {
      out.push(...sessionTable(paint('1', title), rows, width));
      for (const c of rows) if (c.hint) out.push(...wrap(c.hint, '        ', width, '  hint: '));
      for (const c of mine.filter((x) => !x.row)) out.push(...line(c, false));
    } else {
      out.push(paint('1', title));
      for (const c of mine) out.push(...line(c, c.level === 'ok'));
    }
    out.push('');
  }
  out.push(summary);
  if (options.turn === true && errors.length > 0) {
    out.push(
      ...yourTurn({
        where: 'In Claude Code, in this checkout:',
        steps: [{ say: `/egon:setup goes through the ${count(errors.length, 'error')} and ${count(warnings.length, 'warning')} with you, one at a time:`, copy: ['/egon:setup'] }],
        after: 'Or fix each as its fix: line says, then check again with egon doctor',
      }),
    );
  }
  return out.join('\n');
}

/** The checks `egon doctor --json` printed, or undefined when `text` is none of its output. */
export function readChecks(text: string): Check[] | undefined {
  const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
  const isCheck = (v: unknown): v is Check =>
    isRecord(v) &&
    typeof v['area'] === 'string' &&
    typeof v['detail'] === 'string' &&
    ['ok', 'warn', 'error'].includes(v['level'] as string) &&
    ['fix', 'hint'].every((k) => v[k] === undefined || typeof v[k] === 'string') &&
    (v['row'] === undefined || (isRecord(v['row']) && ['name', 'model', 'effort', 'note'].every((k) => typeof (v['row'] as Record<string, unknown>)[k] === 'string')));
  try {
    const checks: unknown = JSON.parse(text);
    return Array.isArray(checks) && checks.length > 0 && checks.every(isCheck) ? checks : undefined;
  } catch {
    return undefined;
  }
}

/** The sessions as a table: who, model, effort, and why, the last column wrapped. */
function sessionTable(heading: string, rows: readonly Check[], width: number): string[] {
  const all = rows.map((c) => c.row).filter((r): r is SessionRow => r !== undefined);
  // Wide enough that the heading stands clear of the model column.
  const name = Math.max(...all.map((r) => r.name.length), stripAnsi(heading).length - 2);
  const model = Math.max(...all.map((r) => r.model.length), 5);
  const effort = Math.max(...all.map((r) => r.effort.length), 6);
  const lead = 2 + name + 2;
  const noteAt = lead + model + 2 + effort + 2;
  const lines = [`${heading}${' '.repeat(Math.max(1, lead - stripAnsi(heading).length))}${'model'.padEnd(model)}  effort`];
  for (const c of rows) {
    const r = c.row;
    if (!r) continue;
    const mark = c.level === 'ok' ? '' : ` (${c.level})`;
    lines.push(...wrap(`${r.note}${mark}`, ' '.repeat(noteAt), width, `  ${r.name.padEnd(name)}  ${r.model.padEnd(model)}  ${r.effort.padEnd(effort)}  `));
  }
  return lines;
}

const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '');

/** Model aliases by how much they see; full model names are not compared. */
const MODEL_RANK: Readonly<Record<string, number>> = { haiku: 1, sonnet: 2, opus: 3 };

/**
 * Which role and which FR in ready/ runs with which model and effort, and why (Boris,
 * 2026-12-05: doctor describes it, not only checks it). An FR is built with its `build`, within
 * the limit of its origin, or not at all; one without `build` with `sessions.build` (ADR-003).
 */
export function sessionChecks(p: Profile, set: FrSet): Check[] {
  const { pick, build, review } = p.sessions;
  const list = (values: readonly string[] | undefined) => (values === undefined ? 'any' : values.join(', '));
  const limit = (l: BuildLimit) => (l.model === undefined && l.effort === undefined ? 'any model and effort' : `model ${list(l.model)} and effort ${list(l.effort)}`);
  const people = limit(p.sessions.buildAllowed);
  const egon = limit(p.sessions.buildAllowedByAgent);
  const choice = `an FR may choose ${people} with build: in its frontmatter${people === egon ? '' : `; one egon writes, ${egon}`}`;
  const level = p.review.codeReview === 'auto' ? `low up to ${p.review.lowMax} changed lines, medium up to ${p.review.mediumMax}, high above` : `always ${p.review.codeReview}`;
  const checks: Check[] = [
    {
      area: 'sessions',
      level: 'ok',
      detail: `pick: ${pick.model}, effort ${pick.effort}; chooses the next FR, never chosen by an FR`,
      row: { name: 'pick', model: pick.model, effort: pick.effort, note: 'chooses the next FR; never chosen by an FR' },
    },
    {
      area: 'sessions',
      level: 'ok',
      detail: `build: ${build.model}, effort ${build.effort} for an FR without build: in its frontmatter; ${choice}`,
      row: { name: 'build', model: build.model, effort: build.effort, note: `for an FR without build: in its frontmatter; ${choice}` },
      hint: `the default and the limits are sessions.build, build_allowed and build_allowed_by_agent in ${PROFILE_PATH}, changed through a pull request; /egon:new asks each FR for its own`,
    },
  ];
  // What each FR in ready/ is built with, and where that comes from.
  const builds: { id: string; model: string }[] = [{ id: 'the default', model: build.model }];
  for (const fr of set.frs.filter((f) => f.status === 'ready').sort((a, b) => a.id.localeCompare(b.id))) {
    const asked = fr.meta.build;
    const by = fr.meta.origin === 'agent' ? ', written by egon' : '';
    const problems = (set.problems.get(fr.path) ?? []).filter((x) => /build\.(model|effort)/.test(x));
    if (asked && problems.length > 0) {
      checks.push({
        area: 'sessions',
        level: 'warn',
        detail: `FR ${fr.id}${by} asks for build: ${asked.model ?? build.model}, effort ${asked.effort ?? build.effort}, which ${fr.meta.origin === 'agent' ? 'sessions.build_allowed_by_agent' : 'sessions.build_allowed'} does not allow: egon does not take it`,
        fix: `allow it in ${fr.meta.origin === 'agent' ? 'sessions.build_allowed_by_agent' : 'sessions.build_allowed'} of ${PROFILE_PATH} (a pull request), or change build: in the FR`,
      });
      continue;
    }
    const model = asked?.model ?? build.model;
    const effort = asked?.effort ?? build.effort;
    const source = !asked
      ? "the profile's default; no build: in its frontmatter"
      : asked.model !== undefined && asked.effort !== undefined
        ? 'its frontmatter'
        : `its frontmatter, ${asked.model === undefined ? 'the model' : 'the effort'} the profile's default`;
    checks.push({
      area: 'sessions',
      level: 'ok',
      detail: `FR ${fr.id}${by} builds with ${model}, effort ${effort} (${source})`,
      row: { name: `FR ${fr.id}`, model, effort, note: `${source}${by}` },
    });
    builds.push({ id: `FR ${fr.id}`, model });
  }
  // A review that sees less than the build may miss what it did.
  const strongest = builds.filter((b) => MODEL_RANK[b.model] !== undefined).sort((a, b) => (MODEL_RANK[b.model] ?? 0) - (MODEL_RANK[a.model] ?? 0))[0];
  const weaker = strongest !== undefined && MODEL_RANK[review.model] !== undefined && (MODEL_RANK[review.model] ?? 0) < (MODEL_RANK[strongest.model] ?? 0);
  checks.splice(2, 0, {
    area: 'sessions',
    level: 'ok',
    detail: `review: ${review.model}, effort ${review.effort}, never chosen by an FR; /code-review ${level}`,
    row: { name: 'review', model: review.model, effort: review.effort, note: `never chosen by an FR; /code-review ${level}` },
    ...(weaker ? { hint: `${strongest.id} builds with ${strongest.model}, the review runs ${review.model}: a review that sees less than the build may miss what it did; sessions.review in ${PROFILE_PATH}` } : {}),
  });
  const window = p.sessions.compactWindow;
  checks.push({
    area: 'sessions',
    level: 'ok',
    detail:
      window === 'auto'
        ? "every session compacts its context where Claude Code's own default says (sessions.compact_window: auto); that default changed without notice in Claude Code 2.1.334"
        : `every session compacts its context at ${formatCompactWindow(window)} tokens at most, or at its model's window (sessions.compact_window)`,
  });
  return checks;
}

/** channels.telegram: the token, the bot it belongs to, no webhook (getUpdates needs none). */
async function telegramChecks(ctx: Ctx, repo: Repo, settings: TelegramSettings, operation: LocalSettings['operation'], options: DoctorOptions, add: (c: Check) => void): Promise<void> {
  const name = options.repoName ?? (await originRepoName(ctx, repo));
  const account = telegramAccount(name);
  if (settings.userId === undefined && settings.chatId === undefined) {
    add({ area: 'telegram', level: 'error', detail: "channels.telegram has no user_id: nobody's answers would count", fix: `egon telegram link, then user_id in ${LOCAL_PATH}` });
    return;
  }
  let api: BotApi;
  try {
    api = await botApi(ctx, repo, options.keychain ?? new Keychain(ctx.config.env), settings.token, name);
  } catch (error) {
    const message = (error as Error).message;
    const turn = error instanceof EgonError ? error.turn : undefined;
    // A file's error carries its own fix (chmod); the Keychain's gets the command that stores the token.
    add(
      settings.token.kind === 'file'
        ? { area: 'telegram', level: 'error', detail: message, ...(turn ? { fix: stepsText(turn) } : {}) }
        : { area: 'telegram', level: 'error', detail: message, fix: turn ? stepsText(turn) : 'in your own terminal: egon secret telegram-token; it asks for the token, hidden, and checks it with Telegram' },
    );
    return;
  }
  const me = await api.getMe();
  const wrong = settings.bot !== undefined && settings.bot !== me.username;
  const who = settings.chatId !== undefined ? `answers only from ${Object.keys(settings.people ?? {}).join(', ')}, in the group ${settings.chatId}` : `answers only from user ${settings.userId}, in a private chat`;
  add({
    area: 'telegram',
    level: wrong ? 'error' : 'ok',
    detail: wrong ? `the token belongs to @${me.username}, not to @${settings.bot}` : `bot @${me.username} (token ${describeSecret(settings.token)}, not shown); ${who}`,
    ...(wrong ? { fix: `one bot per repository and machine: egon secret telegram-token with the token of @${settings.bot} for ${account}, or correct bot in ${LOCAL_PATH}` } : {}),
  });
  if (settings.chatId !== undefined) {
    if (!wrong) await groupChecks(api, me, settings.chatId, Object.keys(settings.people ?? {}).length, add);
  } else if (!wrong && me.can_join_groups === true) {
    // egon takes nothing from groups; a bot nobody can add to one is one place less (Boris, 2026-12-05).
    add({ area: 'telegram', level: 'warn', detail: `@${me.username} can be added to groups; egon takes nothing from them, so no one needs to`, fix: `in Telegram, @BotFather: /setjoingroups, choose @${me.username}, then Disable` });
  }
  const hook = await api.getWebhookInfo();
  if (hook.url !== '') {
    add({ area: 'telegram', level: 'error', detail: 'the bot has a webhook; getUpdates does not work while one is set', fix: 'delete it with the Bot API method deleteWebhook (the bot belongs to this repository alone)' });
  }
  // One poller per bot (ADR-008 §2.2): an autonomous project of this repository polls it as well,
  // and two pollers take each other's answers away.
  if (operation === 'attended' && process.platform === 'darwin') {
    const marked = await markedAccounts(hostSystem(options)).catch(() => []);
    const other = marked.find((m) => m.role === 'core' && m.repoName === `${name.owner}/${name.name}`);
    if (other) {
      add({
        area: 'telegram',
        level: 'warn',
        detail: `${other.name} runs this repository autonomously on this Mac and polls the same bot; while both run, each takes the other's answers`,
        fix: 'run attended only while its daemon is not loaded (egon host list shows it), or give the attended checkout a bot of its own',
      });
    }
  }
}

/**
 * A Telegram group (ADR-008 §2.2): the bot never reads the people's talk (privacy mode on, no
 * administrator), the group is not public, and how many read against how many may answer.
 */
async function groupChecks(
  api: BotApi,
  me: { readonly id: number; readonly username?: string; readonly can_join_groups?: boolean; readonly can_read_all_group_messages?: boolean },
  chatId: string,
  answering: number,
  add: (c: Check) => void,
): Promise<void> {
  const bot = `@${me.username ?? 'the bot'}`;
  if (me.can_read_all_group_messages === true) {
    add({ area: 'telegram', level: 'error', detail: `${bot} has privacy mode off: it would get everything said in the group`, fix: `in Telegram, @BotFather: /setprivacy, choose ${bot}, then Enable; then remove the bot from the group and add it again` });
  }
  let chat: TgChat;
  try {
    chat = await api.getChat(chatId);
  } catch (error) {
    const moved = error instanceof TelegramError ? error.migrateTo : undefined;
    add(
      moved
        ? { area: 'telegram', level: 'error', detail: migratedLine(moved), fix: `chat_id: "${moved}" under channels.telegram in ${LOCAL_PATH}` }
        : { area: 'telegram', level: 'error', detail: `the group ${chatId} cannot be read: ${(error as Error).message}`, fix: `add ${bot} to the group; egon telegram link then shows its chat ID` },
    );
    return;
  }
  const title = `"${chat.title ?? chatId}"`;
  if (chat.type !== 'group' && chat.type !== 'supergroup') {
    add({ area: 'telegram', level: 'error', detail: `chat_id ${chatId} is a ${chat.type}, not a group`, fix: `the chat ID of the group, as egon telegram link shows it, or user_id for a private chat, in ${LOCAL_PATH}` });
    return;
  }
  if (chat.username) {
    add({ area: 'telegram', level: 'error', detail: `the group ${title} is public (@${chat.username}): anyone could read egon's questions there`, fix: "make it private in the group's settings (Group type: Private)" });
  }
  const member = await api.getChatMember(chatId, me.id).catch(() => undefined);
  if (member === undefined || member.status === 'left' || member.status === 'kicked') {
    add({ area: 'telegram', level: 'error', detail: `${bot} is not in the group ${title}`, fix: `add ${bot} to the group, as a member, not an administrator` });
  } else if (member.status === 'administrator' || member.status === 'creator') {
    add({ area: 'telegram', level: 'error', detail: `${bot} is an administrator of the group ${title}: it would get everything said there`, fix: "take its administrator rights away in the group's settings; a member is enough" });
  }
  const count = await api.getChatMemberCount(chatId).catch(() => undefined);
  add({
    area: 'telegram',
    level: 'ok',
    detail: `group ${title}${count === undefined ? '' : ` with ${count} members, the bot among them`}; ${answering} may answer, and everyone in it reads the questions`,
    ...(me.can_join_groups === true ? { hint: `@BotFather: /setjoingroups, choose ${bot}, then Disable, keeps others from adding it to their groups` } : {}),
  });
}

/** What `terminal-notifier -diagnose` (3.1) says about the permission macOS gave it. */
export interface NotifierDiagnosis {
  readonly authorization?: string;
  readonly alertStyle?: string;
  readonly bundlePath?: string;
  readonly bundleId?: string;
}

export function parseDiagnosis(text: string): NotifierDiagnosis {
  const field = (name: string) => new RegExp(`^\\s*${name}\\s{2,}(\\S.*?)\\s*$`, 'm').exec(text)?.[1];
  const authorization = field('authorization');
  const alertStyle = field('alert style');
  const bundlePath = field('bundle path');
  const bundleId = field('bundle id');
  return {
    ...(authorization ? { authorization } : {}),
    ...(alertStyle ? { alertStyle } : {}),
    ...(bundlePath ? { bundlePath } : {}),
    ...(bundleId ? { bundleId } : {}),
  };
}

const shellQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/**
 * Whether macOS lets terminal-notifier notify. It asks for the permission only once the app has
 * run; until then every call ends with exit 3 and nothing shows (live on macOS 15.7,
 * 2026-12-02). -diagnose only reads; launching the app is /egon:setup's, after a yes.
 */
async function notifierPermission(tn: string, method: NotifyMethod, runner: Runner): Promise<Check> {
  const way = `terminal-notifier (${tn})`;
  const r = await runner(tn, ['-diagnose'], { timeoutMs: 15_000 }).catch(() => undefined);
  // -diagnose ends with exit 3 when it found a problem (live, 2026-12-02): read its output anyway.
  const d = r ? parseDiagnosis(r.stdout) : {};
  if (!d.authorization) {
    return { area: 'notifications', level: 'ok', detail: `${way}, and the bell; egon notify-test shows whether macOS lets it notify` };
  }
  const fallback = method === 'auto' ? '; run falls back to osascript' : '';
  const banners = 'set its alert style to Banners in System Settings > Notifications > terminal-notifier';
  if (d.authorization === 'not requested yet') {
    // Registering the app with LaunchServices was what made macOS ask (live, 2026-12-02): the
    // Homebrew Cellar is not where it looks, and launching the app alone did not ask.
    const app = d.bundlePath ? shellQuote(d.bundlePath) : '"$(realpath "$(brew --prefix terminal-notifier)")/terminal-notifier.app"';
    return {
      area: 'notifications',
      level: 'warn',
      detail: `${way}: macOS has never asked for its permission, so nothing shows${fallback}`,
      fix: `register its app with LaunchServices, send one notification and allow it: ${LSREGISTER} -f ${app}, then ${shellQuote(tn)} -title egon -message 'Permission test'; then ${banners} (/egon:setup runs both after a yes); if macOS still does not ask, notify: osascript in ${LOCAL_PATH}`,
    };
  }
  if (d.authorization !== 'authorized') {
    return {
      area: 'notifications',
      level: 'warn',
      detail: `${way}: macOS answers "${d.authorization}", so nothing shows${fallback}`,
      // terminal-notifier names the reset itself when its notifications are off (live, 2026-12-02).
      fix: `allow notifications for terminal-notifier in System Settings > Notifications, and ${banners}; or let macOS ask again: tccutil reset UserNotification ${shellQuote(d.bundleId ?? 'fr.julienxx.oss.terminal-notifier')}`,
    };
  }
  if (!d.alertStyle || d.alertStyle === 'none') {
    return { area: 'notifications', level: 'warn', detail: `${way}: allowed, but its alert style is none, so nothing shows`, fix: banners };
  }
  return { area: 'notifications', level: 'ok', detail: `${way}, and the bell; macOS: authorized, alert style ${d.alertStyle}` };
}

/**
 * Drafts egon ready moved that the base has now (2026-12-06): egon doctor --fix removes the
 * unchanged ones, and puts an FR edited where it lies back to the commit (2026-12-14); a changed
 * one is the person's. And the drafts put aside (FR 0056) that a person has to know of: merged with
 * another text, closed, or GitHub does not say.
 */
export async function draftChecks(ctx: Ctx, r: Repo, p: Profile, github: (p: Profile) => Promise<GitHub> = (x) => connect(ctx, r, x)): Promise<Check[]> {
  const checks: Check[] = [];
  for (const { draft, standing } of await asideStandings(ctx, r, p, () => github(p))) {
    const trouble =
      standing.is === 'closed'
        ? { detail: `pull request #${draft.pr} of FR ${draft.id} was closed without a merge, and its draft is still aside`, fix: `egon sync puts it back at ${draft.path}, or names what lies in its place` }
        : asideTrouble(r, draft, standing);
    if (trouble) checks.push({ area: 'drafts', level: 'warn', ...trouble });
  }
  const state = await movedDraftState(ctx, r, p);
  const designWaiting = state.removable.filter((d) => d.kind === 'design');
  if (designWaiting.length > 0) {
    checks.push({ area: 'drafts', level: 'warn', detail: `${designWaiting.length} file(s) of the design are still modified in this checkout, and their pull request put them on ${p.base}; git pull refuses to overwrite them`, fix: "egon doctor --fix puts back this checkout's committed version; git pull then brings the merged one" });
  }
  for (const d of state.removable.filter((x) => x.kind !== 'design')) {
    // An FR edited where it lies (a blocked one) is a change to a file this checkout's commit has.
    const edited = !d.kind && (await headBlob(ctx, r, d.path)) !== undefined;
    checks.push(
      d.kind === 'spec'
        ? { area: 'drafts', level: 'warn', detail: `the spec ${d.path} is still modified in this checkout, and its pull request put it on ${p.base}; git pull refuses to overwrite it`, fix: "egon doctor --fix puts back this checkout's committed version; git pull then brings the merged one" }
        : edited
        ? { area: 'drafts', level: 'warn', detail: `FR ${d.id} is still modified in this checkout (${d.path}), and its pull request put your edit on ${p.base} as ${d.target}; git pull refuses to overwrite it`, fix: "egon doctor --fix puts back this checkout's committed version; git pull then brings the merged one" }
        : { area: 'drafts', level: 'warn', detail: `the draft of FR ${d.id} is still in this checkout (${d.path}), and its pull request put it on ${p.base} as ${d.target}`, fix: 'egon doctor --fix removes it' },
    );
  }
  for (const d of state.gone) {
    if (!d.kind) {
      checks.push({ area: 'drafts', level: 'warn', detail: `the draft of FR ${d.id} (${d.path}) was proposed on ${d.branch}, which is gone from origin, and ${p.base} does not have it as proposed`, fix: `if its pull request was closed, egon ready ${d.id} proposes it again; if it was merged, remove the draft once you don't need it: rm ${d.path}` });
      continue;
    }
    checks.push({
      area: 'drafts',
      level: 'warn',
      detail: `the ${d.kind === 'design' ? 'design file' : 'spec'} ${d.path} was proposed on ${d.branch}, which is gone from origin, and ${p.base} does not have it as proposed`,
      fix: `if its pull request was merged, drop your copy (git checkout -- ${d.path}, or remove a new file) and git pull; if it was closed, ${d.kind === 'design' ? (d.id === 'system' ? 'egon design' : `egon ready ${d.id}`) : 'egon specs'} proposes it again`,
    });
  }
  for (const d of state.changed) {
    const edited = !d.kind && (await headBlob(ctx, r, d.path)) !== undefined;
    checks.push(
      d.kind === 'design'
        ? { area: 'drafts', level: 'warn', detail: `the design file ${d.path} has changed in this checkout since its pull request put the earlier version on ${p.base}`, fix: 'your changes are yours: render and propose them again once the checkout has the merged version, or drop them' }
        : d.kind === 'spec'
        ? { area: 'drafts', level: 'warn', detail: `the spec ${d.path} has changed in this checkout since egon specs, and its pull request put the earlier version on ${p.base}`, fix: 'your changes are yours: propose them with egon specs once the checkout has the merged version, or drop them' }
        : edited
        ? { area: 'drafts', level: 'warn', detail: `FR ${d.id} (${d.path}) has changed in this checkout since egon ready, and its pull request put the earlier edit on ${p.base} as ${d.target}; egon sync and git pull refuse to overwrite it`, fix: `drop your changes once you don't need them: git checkout -- ${d.path}` }
        : { area: 'drafts', level: 'warn', detail: `the draft of FR ${d.id} (${d.path}) has changed in this checkout since egon ready, and its pull request put the FR on ${p.base} as ${d.target}`, fix: `remove it once you don't need your changes: rm ${d.path}` },
    );
  }
  return checks;
}
