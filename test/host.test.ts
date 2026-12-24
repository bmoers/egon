// egon host (ADR-010 §2.2): install, list, absent, do and secret against a stand-in for macOS.
// dscl keeps its directory in memory, launchctl its loaded jobs; the folders, the core's
// repository, the sudoers file and the plist are real files below the test's own root.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { main } from '../core/cli.ts';
import { hostCommand } from '../core/commands/host.ts';
import { doctor, formatChecks, type Check } from '../core/doctor.ts';
import { frBranches } from '../core/host/absent.ts';
import { vmRetry } from '../core/host/vm.ts';
import { EgonError, EXIT, type ErrorTurn } from '../core/errors.ts';
import { parseLocal } from '../core/local.ts';
import { yourTurn } from '../core/text.ts';
import { vmLayout } from '../core/vm.ts';
import type { HostSystem } from '../core/host/system.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { run, type RunOptions, type RunResult } from '../core/wrap/proc.ts';
import { fakeRunner, result, screen, tempDir, testCtx } from './helpers/ctx.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

const PIN = '{\n  "extraKnownMarketplaces": { "egon": { "source": { "source": "github", "repo": "bmoers/egon", "ref": "v0.9.0" } } },\n  "enabledPlugins": { "egon@egon": true }\n}\n';
const MINE = [
  '---',
  'operation: attended',
  'language: de',
  'claude_token: keychain',
  'claude_token_created: 2026-12-01',
  'app_id: "6011685"',
  'app_key: keychain',
  'channels:',
  '  local:',
  '    notify: "off"',
  '  telegram:',
  '    user_id: "9166362226"',
  '    bot: egon_codes_bot',
  '---',
  '',
].join('\n');

interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: RunOptions;
}

/** macOS as `egon host` sees it, in memory. */
class FakeMac {
  readonly users = new Map<string, Map<string, string>>([
    ['root', new Map([['UniqueID', '0']])],
    ['taken', new Map([['UniqueID', '450']])],
  ]);
  readonly groups = new Map<string, Map<string, string>>([['wheel', new Map([['PrimaryGroupID', '0']])]]);
  readonly loaded = new Set<string>();
  /** What launchd keeps disabled: egon host stop. */
  readonly disabled = new Set<string>();
  readonly calls: Call[] = [];
  doctorCode = 0;
  /** What the core's doctor prints, on stdout and on stderr; without, a line that is no data. */
  doctorOut: string | undefined;
  doctorErr = '';
  brewCode = 0;
  /** The release the core's marketplace points at, from its last marketplace add. */
  marketplace = '';
  /** claude plugin update that leaves the version as it was. */
  updateStale = false;
  /** Whom Homebrew's prefix belongs to: the nightly job of the tools runs as that user. */
  brewOwner = 'bo';
  /** What visudo -c says of all of sudo's files; fine when unset. */
  visudoAll: RunResult | undefined;
  /** What visudo -c says from its second call on, after egon's rule is in place; fine when unset. */
  visudoAfterRule: RunResult | undefined;
  visudoChecks = 0;
  /** Folders with an ACL from chmod +a, and what it says. */
  readonly acls = new Map<string, string>();
  /** The users egon-vm.sh set up in the VM. */
  readonly vmUsers = new Set<string>();
  /** limactl edit fails (Lima refuses a size or a forward). */
  editFails = false;
  /** The Mac's CPUs (sysctl hw.ncpu); its memory is 16 GiB. */
  macCpus = 8;
  /** How often the VM's ssh still refuses while Lima says Running (it boots). */
  sshRefusals = 0;
  /** How often setup's ssh session drops with 255 (the first boot's provision). */
  setupDrops = 0;
  /** The same for check, right after setup. */
  checkDrops = 0;
  /** setup in the VM ends with an error of its own. */
  setupFails = false;
  /** Runs before each command: a step takes time, or the test looks at the output so far. */
  during: ((command: string, args: readonly string[]) => void) | undefined;

  readonly coreHomeOf: (user: string) => string | undefined;

  constructor(coreHomeOf: (user: string) => string | undefined) {
    this.coreHomeOf = coreHomeOf;
  }

  runner = async (command: string, args: readonly string[], options: RunOptions = {}) => {
    this.calls.push({ command, args, options });
    this.during?.(command, args);
    const kind = (path: string) => (path.startsWith('/Users/') ? this.users : this.groups);
    if (command === 'dscl') {
      const [, verb, path = '', key, value] = args;
      const name = path.split('/')[2] ?? '';
      if (verb === '-list') {
        const map = path === '/Users' ? this.users : this.groups;
        return result([...map].filter(([, a]) => a.has(key ?? '')).map(([n, a]) => `${n}    ${a.get(key ?? '')}`).join('\n'));
      }
      if (verb === '-create') {
        const map = kind(path);
        if (!map.has(name)) map.set(name, new Map());
        if (key !== undefined) map.get(name)?.set(key, value ?? '');
        return result();
      }
      if (verb === '-read') return result(`${key}: ${kind(path).get(name)?.get(key ?? '') ?? ''}\n`);
      if (verb === '-delete') return result('', kind(path).delete(name) ? 0 : 1);
    }
    if (command === 'launchctl') {
      const [verb, a, b] = args;
      if (verb === 'print') return result('', this.loaded.has(a ?? '') ? 0 : 113);
      if (verb === 'bootstrap') {
        const label = (b ?? '').split('/').pop()?.replace(/\.plist$/, '') ?? '';
        this.loaded.add(`system/${label}`);
        return result();
      }
      if (verb === 'bootout') return result('', this.loaded.delete(a ?? '') ? 0 : 3);
      if (verb === 'disable') return (this.disabled.add(a ?? ''), result());
      if (verb === 'enable') return (this.disabled.delete(a ?? ''), result());
      if (verb === 'print-disabled') return result(`disabled services = {\n${[...this.disabled].map((l) => `\t"${l.replace(/^system\//, '')}" => disabled\n`).join('')}}\n`);
    }
    if (command.endsWith('/brew')) {
      // Homebrew as its owner: what it installs lands next to brew, as in /opt/homebrew/bin.
      const formula = args.at(-1) ?? '';
      if (this.brewCode === 0) writeFileSync(join(dirname(command), formula === 'claude-code' ? 'claude' : formula === 'lima' ? 'limactl' : formula), '#!/bin/sh\n', { mode: 0o755 });
      return result(`==> Installing ${formula}\n`, this.brewCode, this.brewCode === 0 ? '' : 'Error: Unknown command: as-brew-user');
    }
    if (command.endsWith('/bin/egon')) {
      // The core's own egon, through sudo: doctor, or a command for `host do`, its output as it
      // comes where the caller follows it.
      const doctor = args[0] === 'doctor';
      const out = (doctor ? this.doctorOut : undefined) ?? `egon ${args.join(' ')} as ${options.asUser?.user}\n`;
      options.onStdout?.(Buffer.from(out));
      return result(out, doctor ? this.doctorCode : 0, doctor ? this.doctorErr : '');
    }
    if (command.endsWith('/claude') && (args[1] === 'install' || args[1] === 'update')) {
      // What Claude Code records for the project's install. plugin install does nothing where
      // the plugin is installed already; plugin update takes what the marketplace points at.
      const home = this.coreHomeOf(options.asUser?.user ?? '');
      const file = home ? join(home, '.claude', 'plugins', 'installed_plugins.json') : '';
      if (!home || (args[1] === 'install' && existsSync(file)) || (args[1] === 'update' && this.updateStale)) return result();
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ plugins: { 'egon@egon': [{ scope: 'project', projectPath: options.cwd, version: this.marketplace }] } }));
      return result();
    }
    if (command.endsWith('/claude') && args[1] === 'marketplace') {
      this.marketplace = (args[3] ?? '').split('@v')[1] ?? '';
      // marketplace add re-sorts the project's settings (CLAUDE.md): install puts them back.
      writeFileSync(join(options.cwd ?? '', '.claude', 'settings.json'), '{"enabledPlugins":{}}\n');
      return result();
    }
    // A secret written as the core user (writeSecretAs): its script runs, as the test's own user.
    if (command === '/bin/sh' && options.asUser) return run(command, args, { ...(options.input === undefined ? {} : { input: options.input }), env: { PATH: '/usr/bin:/bin' } });
    if (command === 'visudo' && args[0] === '-c') {
      this.visudoChecks += 1;
      if (this.visudoAfterRule && this.visudoChecks > 1) return this.visudoAfterRule;
      if (this.visudoAll) return this.visudoAll;
    }
    // Homebrew's prefix belongs to the person, as on a Mac Homebrew was installed on (§2.10).
    if (command === 'stat' && args[0] === '-f' && args[1] === '%Su') return result(`${this.brewOwner}\n`);
    if (command === 'sysctl') return result(`${this.macCpus}\n${16 * 1024 ** 3}\n`);
    if (command === 'chmod' && args[0] === '+a') return (this.acls.set(args[2] ?? '', args[1] ?? ''), result());
    if (command === 'ls' && args[0] === '-led') return result(`drwxr-x---  2 _egon_vm  g  64 ${args[1]}\n${this.acls.has(args[1] ?? '') ? ` 0: ${this.acls.get(args[1] ?? '')}\n` : ''}`);
    if (command.endsWith('/limactl')) return this.lima(args, options);
    // As the VM's owner, in its home: what root never does there itself.
    if (command === '/bin/cat' && options.asUser) return result(readFileSync(args[0] ?? '', 'utf8'));
    if (command === '/bin/mkdir' && options.asUser) return (mkdirSync(args.at(-1) ?? '', { recursive: true }), result());
    // chown, visudo, plutil, dscacheutil, dseditgroup, pkill: recorded, fine.
    return result();
  };

  /** Lima as the VM's owner: lima.yaml as JSON (which is YAML), the VM running while launchd has its daemon. */
  lima(args: readonly string[], options: RunOptions): RunResult {
    const yaml = join(options.env?.['LIMA_HOME'] ?? '', 'egon', 'lima.yaml');
    const read = (): Record<string, unknown> => (existsSync(yaml) ? (JSON.parse(readFileSync(yaml, 'utf8')) as Record<string, unknown>) : {});
    const [verb] = args;
    if (verb === 'edit' && this.editFails) return result('', 1, 'FATA[0000] refused');
    if (verb === 'create' || verb === 'edit') {
      const vm = verb === 'create' ? { mounts: null } : read();
      args.forEach((a, i) => {
        if (args[i - 1] !== '--set') return;
        const m = /^\.(\w+) = (.*)$/.exec(a);
        if (m?.[1]) (vm as Record<string, unknown>)[m[1]] = JSON.parse(m[2] ?? 'null');
        else if (a === '.provision |= map(select(.mode != "user"))') (vm as Record<string, unknown>)['provision'] = 'no user mode';
      });
      mkdirSync(dirname(yaml), { recursive: true });
      writeFileSync(yaml, JSON.stringify(vm));
      return result();
    }
    if (verb === 'list') return result(this.loaded.has('system/works.egon.vm') ? 'Running\n' : 'Stopped\n');
    if (verb === 'shell' && args.at(-1) === 'true') {
      if (this.loaded.has('system/works.egon.vm') && this.sshRefusals > 0) return (this.sshRefusals--, result('', 255, 'ssh: connect to host 127.0.0.1 port 54224: Connection refused'));
      return result('', this.loaded.has('system/works.egon.vm') ? 0 : 255);
    }
    if (verb === 'shell') {
      // The script comes on stdin, never as a file in the VM.
      assert.match(options.input?.toString() ?? '', /^# egon-vm [0-9]+$/m);
      const [mode, user, uid] = args.slice(args.indexOf('-s') + 2);
      if (mode === 'setup' && this.setupDrops > 0) return (this.setupDrops--, result('', 255));
      if (mode === 'setup' && this.setupFails) return result('', 1, 'egon-vm: no space left');
      if (mode === 'check' && this.checkDrops > 0) return (this.checkDrops--, result('', 255));
      // Lima forwards the daemon's socket once it is up: a stand-in file where the forward points.
      const forwards = (read()['portForwards'] ?? []) as { guestSocket: string; hostSocket: string }[];
      for (const f of forwards) if (mode === 'setup' && f.guestSocket === `/run/egon/${(user ?? '').replace(/^egon-/, '')}/docker.sock`) writeFileSync(f.hostSocket, '');
      if (mode === 'setup') this.vmUsers.add(user ?? '');
      if (mode === 'remove') this.vmUsers.delete(user ?? '');
      if (mode === 'check') return result(this.vmUsers.has(user ?? '') ? `ok ${user}\n` : `missing ${user}\n`);
      return result(mode === 'setup' ? `ok ${user} ${uid}\n` : `gone ${user}\n`);
    }
    return result();
  }

  ran(command: string): Call[] {
    return this.calls.filter((c) => c.command === command || c.command.endsWith(`/${command}`));
  }
}

/** The tests whose clock stands. */
const still = new WeakSet<TestContext>();

/**
 * A step says how long it took from one second on (`✓ <title> (1 s)`), and on a busy machine a
 * git clone takes that long: the clock stands, so a report reads the same however fast the machine
 * is. A test of the durations moves a clock of its own (R3.1, with t.mock.timers).
 */
function clockStands(t: TestContext): void {
  // Once per test, however many worlds it makes: mocked twice, it would not be restored.
  if (still.has(t)) return;
  still.add(t);
  const at = Date.now();
  t.mock.method(Date, 'now', () => at);
}

async function world(t: TestContext, mine = MINE, profile = 'base: main') {
  clockStands(t);
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText(profile), '.claude/settings.json': PIN });
  await repo.commit('chore: profile and pin');
  await repo.push();
  await repo.git.out(['fetch', '--quiet', 'origin'], { cwd: repo.work });
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), mine);
  // The person's checkout of a GitHub repository; install reads only what it has locally.
  await repo.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: repo.work });

  const root = join(repo.root, 'sys');
  const bin = join(root, 'opt-bin');
  const users = join(root, 'Users');
  for (const dir of [bin, users, join(root, 'LaunchDaemons'), join(root, 'sudoers.d'), join(users, 'bo')]) mkdirSync(dir, { recursive: true });
  chmodSync(join(users, 'bo'), 0o750);
  for (const tool of ['node', 'claude', 'brew', 'git', 'limactl', 'docker', 'docker-compose', 'docker-buildx']) writeFileSync(join(bin, tool), '#!/bin/sh\n', { mode: 0o755 });
  const hostRoot = join(repo.root, 'host');
  // The core user of any project: _egon_<project>, its home where install puts it.
  const mac = new FakeMac((user) => (/^_egon_[a-z0-9-]+$/.test(user) ? join(hostRoot, user.slice('_egon_'.length), 'home', 'core') : undefined));
  let uid = 0;
  const system: HostSystem = { runner: mac.runner, launchDaemons: join(root, 'LaunchDaemons'), sudoersDir: join(root, 'sudoers.d'), usersDir: users, path: `${bin}:/usr/bin:/bin`, uid: () => uid, rootUid: process.getuid?.() ?? 0 };
  let stdin = Buffer.from('');
  let tty = false;
  // The person's egon as an installed release, a copy in Claude Code's plugin cache; without,
  // the working tree of egon runs, as a person who develops it.
  // stdout is a terminal of this many columns; undefined, none.
  let columns: number | undefined;
  let env: Record<string, string> = {};
  // All of the last command's stdout, as one stream.
  let written = '';
  let release: { configDir: string; pluginRoot: string } | undefined;
  const command = hostCommand({ system, stdin: () => stdin, stdinIsTTY: () => tty });
  const hostIn = async (cwd: string, ...args: string[]) => {
    const ctx = testCtx({ cwd, env: { ...repo.env, SUDO_USER: 'bo', ...env, ...(release ? { CLAUDE_CONFIG_DIR: release.configDir } : {}) } });
    Object.assign(ctx.config, { hostRoot, ...(release ? { pluginRoot: release.pluginRoot } : {}) });
    written = '';
    const { out } = ctx;
    Object.assign(ctx, { out: { print: (x: string) => (out.print(x), (written += `${x}\n`)), raw: (x: string) => (out.raw(x), (written += x)), error: out.error, ...(columns === undefined ? {} : { columns }) } });
    let turn: ErrorTurn | undefined;
    const code = await command.run(ctx, args).catch(async (e: unknown) => {
      // As the command line would: a refusal by exception is a usage error with its message,
      // and the person's steps it carries.
      ctx.captured.stderr.push((e as Error).message);
      turn = e instanceof EgonError ? e.turn : undefined;
      return EXIT.usage;
    });
    return { code, out: ctx.captured.stdout.join('\n'), err: ctx.captured.stderr.join('\n'), raw: ctx.captured.raw.join(''), turn };
  };
  const host = (...args: string[]) => hostIn(repo.work, ...args);
  const p = join(hostRoot, 'o-r');
  return {
    repo,
    mac,
    system,
    host,
    hostIn,
    p,
    hostRoot,
    users,
    setUid: (n: number) => (uid = n),
    /** stdout is a terminal of `n` columns from now on; `more` goes into the env. */
    setTerminal: (n: number | undefined, more: Record<string, string> = {}) => ((columns = n), (env = more)),
    /** What the last command wrote to stdout so far. */
    written: () => written,
    /** The person runs egon `version` from the plugin cache. */
    setRelease: (version: string) => {
      const configDir = join(repo.root, 'person-claude');
      const pluginRoot = join(configDir, 'plugins', 'cache', 'egon', 'egon', version);
      mkdirSync(join(pluginRoot, '.claude-plugin'), { recursive: true });
      writeFileSync(join(pluginRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'egon', version }));
      release = { configDir, pluginRoot };
    },
    setStdin: (text: string, isTty = false) => ((stdin = Buffer.from(text)), (tty = isTty)),
  };
}

/** The report without its line breaks and indents: a sentence as it reads, wherever it wrapped. */
const flat = (out: string) => out.replace(/\s+/g, ' ');

/** The lines of steps: `[1/5] title`, `[1/5] ✓ title`. */
const stepLines = (out: string) => out.split('\n').filter((l) => /^\[ *\d+\/\d+\] /.test(l));

/** Everything from a heading to the next empty line. */
const under = (out: string, title: string) => {
  const lines = out.split('\n');
  const at = lines.indexOf(title);
  assert.notEqual(at, -1, `no heading ${title} in\n${out}`);
  const end = lines.indexOf('', at);
  return lines.slice(at + 1, end === -1 ? undefined : end);
};

test('install lists first and changes nothing without --yes; it says which secrets go where', async (t) => {
  const w = await world(t);
  w.setUid(501);
  // Only root sees into /var/egon/<project>/: the list too needs sudo.
  // Not as root: the line says so, the turn runs the same command through sudo (2026-12-06).
  const notRoot = await w.host('install', '--name', 'a b');
  assert.match(notRoot.err, /^egon host install changes the system and runs only as root; the shortcut egon calls sudo itself/);
  assert.deepEqual(notRoot.turn?.steps.map((s) => s.copy), [[`sudo "$(command -v egon)" host install --name 'a b'`], ['egon doctor']]);
  w.setUid(0);
  const r = await w.host('install');
  assert.equal(r.code, EXIT.ok, r.err);
  assert.match(r.out, /^\[ *\d+\/\d+\] group _egon_o-r\n +.*ID 451$/m);
  assert.match(flat(r.out), /\] user _egon_o-r_agent the agent, [^\[]*hidden, no login, ID 452 \[/);
  assert.match(flat(r.out), /\] the core's repository \S*\/host\/o-r\/repo a clone of \S+ at origin\/main, origin https:\/\/github\.com\/o\/r\.git \[/);
  assert.match(under(r.out, 'Secrets')[0] ?? '', /^  ! missing: \S*\/secrets\/claude-token$/);
  // What the person runs next stands apart, in the block "Your turn", as it is to be copied, in
  // the checkout it reads: the shortcut calls sudo itself.
  const turn = yourTurn({ where: `In your own terminal, in ${realpathSync(w.repo.work)}:`, steps: [{ say: 'Make all of it; sudo may ask for your password:', copy: ['egon host install --yes'] }] });
  assert.ok(r.out.endsWith(turn.join('\n')), r.out);
  assert.doesNotMatch(r.out, /host secret/, 'a secret\'s command only once its folder is there');
  assert.equal(w.mac.ran('dscl').filter((c) => c.args[1] !== '-list').length, 0, 'nothing created');
  assert.ok(!existsSync(w.p));
});

test('install refuses before anything: another\'s open home, a tool without Homebrew, no app or Telegram, a name without the marker', async (t) => {
  const w = await world(t, MINE.replace(/app_id.*\napp_key.*\n/, '').replace(/  telegram:\n.*\n.*\n/, ''));
  mkdirSync(join(w.users, 'eve'), { mode: 0o755 });
  chmodSync(join(w.users, 'eve'), 0o755);
  chmodSync(join(w.users, 'bo'), 0o755);
  rmTool(w.system, 'claude');
  rmTool(w.system, 'brew');
  w.mac.users.set('_egon_o-r', new Map([['UniqueID', '470'], ['Comment', 'someone else']]));
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.refused);
  assert.match(flat(r.out), /Refused ✗ an open home folder \S*\/Users\/eve others can read or enter it, and so could the agent: chmod o-rx \S*\/Users\/eve ✗/);
  assert.doesNotMatch(r.out, /Users\/bo/, 'the person\'s own home install closes itself');
  assert.match(flat(r.out), /✗ claude not on \S+, and neither is Homebrew there \(egon uses Apple silicon's Homebrew, in \/opt\/homebrew\): install Homebrew \(https:\/\/brew\.sh\), then brew install --cask claude-code ✗/);
  assert.match(r.out, /^  ✗ app_id and app_key$/m);
  assert.match(r.out, /^  ✗ channels\.telegram$/m);
  assert.match(flat(r.out), /✗ _egon_o-r the name exists without egon's marker for o\/r; egon never touches it: pick another project with --name Nothing/);
  assert.match(r.out, /^Nothing was changed\.$/m);
  const turn = yourTurn({ where: `In your own terminal, in ${realpathSync(w.repo.work)}:`, steps: [{ say: 'Fix what is refused above; each line says how. Then check again:', copy: ['egon host install'] }] });
  assert.ok(r.out.endsWith(turn.join('\n')), r.out);
  assert.ok(!existsSync(w.p));
  assert.equal((statSync(join(w.users, 'bo')).mode & 0o777).toString(8), '755', 'nothing was changed');
  assert.equal(w.mac.ran('brew').length, 0);
});

// FR 0022, R3.1: a Bun project, known by Bun's lockfile on the base, gets bun from Homebrew too.
test('install gets bun from Homebrew for a Bun project, and only for one', async (t) => {
  const w = await world(t);
  const none = await w.host('install');
  assert.doesNotMatch(none.out, /bun from Homebrew/);
  w.repo.write({ 'bun.lock': '{\n  "lockfileVersion": 1\n}\n' });
  await w.repo.commit('chore: bun');
  // origin is GitHub's address by now: push to the local one and take its main as origin/main.
  await w.repo.git.out(['push', '--quiet', w.repo.origin, 'HEAD:main'], { cwd: w.repo.work });
  await w.repo.git.out(['fetch', '--quiet', w.repo.origin, '+refs/heads/main:refs/remotes/origin/main'], { cwd: w.repo.work });
  const plan = await w.host('install');
  assert.equal(plan.code, EXIT.ok, plan.err);
  assert.match(flat(plan.out), /\] bun from Homebrew brew as-brew-user install --yes bun, as the owner of Homebrew: not on \S+ \[/);
  assert.equal(w.mac.ran('brew').length, 0, 'the list changes nothing');
});

test('install closes the person\'s own home and gets node and claude from Homebrew as its owner, before the plugin needs claude', async (t) => {
  const w = await world(t);
  chmodSync(join(w.users, 'bo'), 0o755);
  rmTool(w.system, 'node');
  rmTool(w.system, 'claude');
  const plan = await w.host('install');
  assert.equal(plan.code, EXIT.ok, plan.err);
  assert.match(flat(plan.out), /\] your own home, closed to others \S*\/Users\/bo chmod o-rx: others can read or enter it, and so could the agent \[/);
  assert.match(flat(plan.out), /\] node from Homebrew brew as-brew-user install --yes node, as the owner of Homebrew: not on \S+ \[/);
  assert.match(flat(plan.out), /\] claude from Homebrew brew as-brew-user install --yes --cask claude-code, as the owner of Homebrew: not on \S+ \[/);
  assert.equal(w.mac.ran('brew').length, 0, 'the list changes nothing');

  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, `${r.out}\n${r.err}`);
  assert.equal((statSync(join(w.users, 'bo')).mode & 0o777).toString(8), '750');
  const brew = w.mac.ran('brew');
  assert.deepEqual(brew.map((c) => c.args.join(' ')), ['as-brew-user install --yes node', 'as-brew-user install --yes --cask claude-code']);
  // As root: Homebrew itself switches to its owner, with that owner's home and a clean environment.
  assert.ok(brew.every((c) => c.options.asUser === undefined && c.options.env?.['PATH'] === w.system.path));
  const first = (pred: (c: { command: string; args: readonly string[] }) => boolean) => w.mac.calls.findIndex(pred);
  assert.ok(first((c) => c.command.endsWith('/brew')) < first((c) => c.command.endsWith('/claude')), 'Homebrew before the plugin install');
  assert.match(r.out, /^\[ *\d+\/\d+\] ✓ claude from Homebrew$/m);
  assert.doesNotMatch(w.written(), /==> Installing/, 'brew\'s own output is not passed on');

  // Homebrew without as-brew-user: the failure says how to go on.
  const old = await world(t);
  chmodSync(join(old.users, 'bo'), 0o755);
  rmTool(old.system, 'claude');
  old.mac.brewCode = 1;
  const failed = await old.host('install', '--yes');
  assert.notEqual(failed.code, EXIT.ok);
  assert.match(failed.out, /^install stopped: brew as-brew-user install --yes --cask claude-code failed \(exit 1\): .*as-brew-user$/m);
  // Its own steps stand apart in the block, before install again.
  assert.match(failed.out, /install gets the tool itself:\n\n {7}brew update\n\n  2  Or install claude yourself:\n\n {7}brew install --cask claude-code\n\n  3  Then run install again:\n\n {7}egon host install --yes\n/);
  // What was made before it failed is said, not lost with the error.
  assert.match(failed.out, /^\[ *1\/\d+\] ✓ your own home, closed to others$/m);
});

test("sudo's files (second Mac): one only too readable install sets to 0440; one others can write it refuses; visudo -c first", async (t) => {
  const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
  // Colima's file, 0644 and root's: visudo -c refuses it, install sets it right, first.
  const w = await world(t);
  const colima = join(w.system.sudoersDir, 'colima');
  writeFileSync(colima, '%admin ALL=(root) NOPASSWD: /opt/colima/bin/socket_vmnet\n', { mode: 0o644 });
  chmodSync(colima, 0o644);
  writeFileSync(join(w.system.sudoersDir, '.skipped.by.includedir'), 'x', { mode: 0o666 });
  const look = await w.host('install');
  assert.equal(look.code, EXIT.ok, look.out + look.err);
  assert.match(flat(look.out), /\] a file of sudo's, set to mode 0440 \S*\/sudoers\.d\/colima visudo -c refuses its mode 0644; sudo wants 0440\. It is root's, and no one else may write it \[/);
  const made = await w.host('install', '--yes');
  assert.equal(made.code, EXIT.ok, made.out + made.err);
  assert.equal(mode(colima), '440');
  assert.equal(readFileSync(colima, 'utf8'), '%admin ALL=(root) NOPASSWD: /opt/colima/bin/socket_vmnet\n', 'its content as it was');

  // Writable by others: whoever changes it gets sudo; egon never touches it.
  const open = await world(t);
  const other = join(open.system.sudoersDir, 'other');
  writeFileSync(other, 'x\n');
  chmodSync(other, 0o666);
  const refused = await open.host('install', '--yes');
  assert.equal(refused.code, EXIT.refused);
  assert.match(flat(refused.out), /✗ a file of sudo's that egon does not trust \S*\/sudoers\.d\/other mode 0666: others can write it, so whoever can change it could give themselves sudo; egon does not touch it: look at it \(sudo cat \S*\/other\); if it is right: sudo chown root:wheel \S*\/other && sudo chmod 0440 \S*\/other Nothing/);
  assert.equal(mode(other), '666');

  // sudo's own files fail visudo -c for a reason egon cannot see: it adds no rule, and says how on.
  const broken = await world(t);
  broken.mac.visudoAll = result('', 1, '/private/etc/sudoers.d/someone: syntax error near line 3');
  const stopped = await broken.host('install', '--yes');
  assert.notEqual(stopped.code, EXIT.ok);
  assert.match(stopped.out, /^install stopped: sudo's own files fail visudo -c before egon adds its rule, so it adds none: \/private\/etc\/sudoers\.d\/someone: syntax error near line 3$/m);
  assert.match(stopped.out, /  1  Fix the file named there; this names it again:\n\n {7}sudo visudo -c\n\n  2  Then run install again:\n/);
  assert.ok(!existsSync(join(broken.system.sudoersDir, 'egon-o-r')), 'no rule added');
  assert.match(stopped.out, /^\[ *\d+\/\d+\] ✓ the core's repository\n +\S*\/host\/o-r\/repo$/m, 'what was made before is said');
});

function rmTool(sys: HostSystem, tool: string): void {
  // onPath looks for the file: gone means not installed.
  rmSync(join(sys.path.split(':')[0] ?? '', tool), { force: true });
}

/** egon doctor --autonomous in the person's checkout, as the person: no Keychain, no GitHub. */
async function doctorAutonomous(t: TestContext, w: Awaited<ReturnType<typeof world>>): Promise<{ all: Check[]; mine: Check[] }> {
  const ctx = testCtx({ cwd: w.repo.work, env: { ...w.repo.env, USER: 'bo' } });
  // origin's URL is GitHub's, the repository is not: the base is named, so nothing asks GitHub.
  Object.assign(ctx.config, { hostRoot: w.hostRoot, base: 'main' });
  const userSettings = join(tempDir(t), 'settings.json');
  writeFileSync(userSettings, '{}');
  const keychain = new Keychain({}, fakeRunner(async () => result('', 44)).runner);
  const all = await doctor(ctx, { autonomous: true, system: w.system, keychain, userSettings, repoName: { owner: 'o', name: 'r' } });
  return { all, mine: all.filter((c) => c.area === 'autonomous') };
}

test("doctor --autonomous: sudo's files, as install sees them, without sudo: one too readable a warning, one others can write an error", async (t) => {
  const w = await world(t);
  w.setUid(501);
  const colima = join(w.system.sudoersDir, 'colima');
  writeFileSync(colima, 'x\n');
  chmodSync(colima, 0o644);
  const other = join(w.system.sudoersDir, 'other');
  writeFileSync(other, 'x\n');
  chmodSync(other, 0o666);
  const { mine } = await doctorAutonomous(t, w);
  const about = (path: string) => mine.filter((c) => c.detail.startsWith(path));
  assert.deepEqual(about(colima).map((c) => [c.level, c.detail]), [['warn', `${colima}: visudo -c refuses its mode 0644; sudo wants 0440; install --yes sets it to 0440 itself`]]);
  assert.deepEqual(about(other).map((c) => c.level), ['error']);
  assert.match(about(other)[0]?.detail ?? '', /mode 0666: others can write it, so whoever can change it could give themselves sudo/);
  assert.match(about(other)[0]?.fix ?? '', /sudo chown root:wheel .*\/other && sudo chmod 0440 .*\/other/);
});

test('doctor --autonomous: what install would refuse is an error with its fix, found without sudo', async (t) => {
  const w = await world(t, MINE.replace(/app_id.*\napp_key.*\n/, '').replace(/  telegram:\n.*\n.*\n/, ''));
  w.setUid(501);
  mkdirSync(join(w.users, 'eve'));
  chmodSync(join(w.users, 'eve'), 0o755);
  chmodSync(join(w.users, 'bo'), 0o755);
  rmTool(w.system, 'claude');
  const { mine } = await doctorAutonomous(t, w);
  const errors = mine.filter((c) => c.level === 'error');
  assert.deepEqual(
    errors.map((c) => c.detail.split(': ')[0]),
    [join(w.users, 'eve'), 'app_id and app_key', 'channels.telegram'],
  );
  assert.match(errors[0]?.detail ?? '', /others can read or enter it, and so could the agent$/);
  assert.equal(errors[0]?.fix, `chmod o-rx ${join(w.users, 'eve')}`);
  assert.match(errors[1]?.fix ?? '', /\/egon:setup/);
  assert.match(errors[2]?.fix ?? '', /egon telegram link/);
  // What install does itself: a warning, with the person's own way as the fix.
  assert.deepEqual(
    mine.filter((c) => c.level === 'warn').map((c) => [c.detail, c.fix]),
    [
      [`${join(w.users, 'bo')}: others can read or enter it, and so could the agent; install --yes closes it, as bo's own home`, `chmod o-rx ${join(w.users, 'bo')}`],
      [`claude: not on ${w.system.path}; install --yes gets it from Homebrew`, 'brew install --cask claude-code'],
    ],
  );
  assert.ok(!mine.some((c) => /host install/.test(c.fix ?? '')), 'install is named only once nothing refuses it');
  assert.equal(w.mac.ran('dscl').filter((c) => c.args[1] !== '-list').length, 0, 'it only reads');
});

test('doctor --autonomous: ready names install; set up names the secrets and install --yes; loaded is fine', async (t) => {
  const w = await world(t);
  w.setUid(501);
  const ready = await doctorAutonomous(t, w);
  assert.deepEqual(ready.mine.map((c) => [c.level, c.detail]), [['warn', 'o/r is not an autonomous project on this Mac yet']]);
  assert.match(ready.mine[0]?.fix ?? '', /^in your own terminal: egon host install; /);
  // Autonomous, the core acts as the app whatever the profile says: its checks run here too.
  assert.ok(ready.all.some((c) => c.area === 'github app'), 'the app is checked');

  w.setUid(0);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  w.setUid(501);
  const set = await doctorAutonomous(t, w);
  assert.deepEqual(set.mine.map((c) => c.level), ['warn']);
  assert.equal(set.mine[0]?.detail, 'project o-r (_egon_o-r, _egon_o-r_agent) is set up; its daemon works.egon.o-r is not loaded');
  assert.match(set.mine[0]?.fix ?? '', /host secret <name>.*host install --yes/);

  w.mac.loaded.add('system/works.egon.o-r');
  const runs = await doctorAutonomous(t, w);
  assert.deepEqual(runs.mine.map((c) => c.level), ['ok']);
  assert.match(runs.mine[0]?.detail ?? '', /^project o-r runs here: _egon_o-r and _egon_o-r_agent, daemon works\.egon\.o-r loaded/);
});

test('install --yes: the users with the marker, the folders, the core\'s repository and settings, sudo and the daemon', async (t) => {
  const w = await world(t);
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, `${r.out}\n${r.err}`);

  // Accounts, hidden and marked; the core's ID is the group's.
  const core = w.mac.users.get('_egon_o-r');
  const agent = w.mac.users.get('_egon_o-r_agent');
  assert.deepEqual([core?.get('Comment'), core?.get('UniqueID'), core?.get('UserShell'), core?.get('IsHidden'), core?.get('Password')], ['egon:o/r:core', '451', '/usr/bin/false', '1', '*']);
  assert.deepEqual([agent?.get('Comment'), agent?.get('UniqueID'), agent?.get('PrimaryGroupID'), agent?.get('NFSHomeDirectory')], ['egon:o/r:agent', '452', '451', join(w.p, 'home', 'agent')]);
  assert.equal(w.mac.groups.get('_egon_o-r')?.get('Comment'), 'egon:o/r:group');

  // Folders and their modes; owners through chown.
  const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
  assert.deepEqual(['', 'secrets', 'work', 'logs', 'home/agent', 'home/core', 'bin'].map((d) => mode(join(w.p, d))), ['750', '700', '750', '750', '700', '750', '755']);
  const owners = w.mac.ran('chown').map((c) => `${c.args.at(-2)} ${c.args.at(-1)}`);
  assert.ok(owners.includes(`_egon_o-r_agent:_egon_o-r ${join(w.p, 'work')}`));
  assert.ok(owners.includes(`_egon_o-r:_egon_o-r ${join(w.p, 'secrets')}`));
  assert.ok(owners.includes(`root:_egon_o-r ${w.p}`));

  // The core's repository: at origin/main, origin on GitHub, the person's identity, excludes.
  const repo = join(w.p, 'repo');
  const git = (args: string[]) => w.repo.git.out(args, { cwd: repo });
  assert.equal(await git(['rev-parse', 'HEAD']), await w.repo.git.out(['rev-parse', 'origin/main'], { cwd: w.repo.work }));
  assert.equal(await git(['remote', 'get-url', 'origin']), 'https://github.com/o/r.git');
  assert.equal(await git(['config', 'user.name']), 'Test Owner');
  assert.match(readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8'), /^\.egon\/\n\.claude\/egon\.local\.md$/m);
  // The settings marketplace add rewrote are back as committed.
  assert.equal(readFileSync(join(repo, '.claude', 'settings.json'), 'utf8'), PIN);

  // The core's settings: autonomous, the secrets as files, Telegram only.
  const local = parseLocal(readFileSync(join(repo, '.claude', 'egon.local.md'), 'utf8'));
  assert.equal(local.operation, 'autonomous');
  assert.deepEqual(local.claudeToken, { source: { kind: 'file', path: join(w.p, 'secrets', 'claude-token') }, created: '2026-12-01' });
  assert.deepEqual(local.app, { id: '6011685', key: { kind: 'file', path: join(w.p, 'secrets', 'app.pem') } });
  assert.deepEqual(local.telegram, { userId: '9166362226', bot: 'egon_codes_bot', token: { kind: 'file', path: join(w.p, 'secrets', 'telegram-token') } });
  assert.equal(local.localChannel, undefined);

  // The plugin, installed by the core user at the pin.
  const claude = w.mac.ran('claude');
  assert.deepEqual(claude.map((c) => c.args.join(' ')), ['plugin marketplace add bmoers/egon@v0.9.0 --scope project', 'plugin install egon@egon --scope project']);
  assert.ok(claude.every((c) => c.options.asUser?.user === '_egon_o-r' && c.options.env?.['HOME'] === join(w.p, 'home', 'core')));

  // sudo: the agent's rule and the wrapper's (ADR-010 §2.13), checked before they are in place;
  // the daemon written and linted, not loaded.
  const sudoers = join(w.system.sudoersDir, 'egon-o-r');
  const exec = join(w.p, 'bin', 'agent-exec');
  const rules = readFileSync(sudoers, 'utf8').split('\n');
  assert.deepEqual(rules.slice(0, 2), ['# egon:o/r (egon host install; egon host absent removes it)', '_egon_o-r ALL=(_egon_o-r_agent) NOPASSWD: ALL']);
  assert.match(rules[2] ?? '', new RegExp(`^Defaults!${exec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} env_keep = "[A-Z0-9_* ]+"$`));
  assert.ok((rules[2] ?? '').includes(' CLAUDE_CODE_OAUTH_TOKEN ') && (rules[2] ?? '').includes(' EGON_* '), rules[2]);
  assert.equal(rules[3], `_egon_o-r ALL=(root) NOPASSWD: ${exec}`, 'as root only the wrapper, without SETENV');
  assert.equal(mode(sudoers), '440');
  const execText = readFileSync(exec, 'utf8');
  assert.equal(mode(exec), '755');
  assert.match(execText, /^#!\/bin\/bash -p\n/);
  assert.match(execText, /^agent='_egon_o-r_agent'$/m);
  assert.ok(execText.includes(`keep='${(/env_keep = "([^"]*)"/.exec(rules[2] ?? '') ?? [])[1]}'`), 'the wrapper keeps the names sudo keeps');
  // All of sudo's files before egon's rule, the rule alone, all of them with it.
  assert.deepEqual(w.mac.ran('visudo').map((c) => c.args[0]), ['-c', '-cf', '-c']);
  const plist = readFileSync(join(w.system.launchDaemons, 'works.egon.o-r.plist'), 'utf8');
  assert.match(plist, /<key>UserName<\/key><string>_egon_o-r<\/string>/);
  assert.match(plist, /<key>ProgramArguments<\/key><array><string>.*\/o-r\/bin\/egon<\/string><string>run<\/string><\/array>/);
  assert.match(plist, /<key>ThrottleInterval<\/key><integer>300<\/integer>/);
  assert.match(plist, /<key>Umask<\/key><string>027<\/string>/);
  assert.equal(readFileSync(join(w.p, 'bin', 'egon'), 'utf8'), readFileSync(join(import.meta.dirname, '..', 'templates', 'egon-shim'), 'utf8'));
  // Only the nightly job of the tools (ADR-010 §2.10): the daemon waits for the secrets.
  assert.deepEqual([...w.mac.loaded], ['system/works.egon.tools']);
  assert.match(r.out, /^Secrets\n  ! missing: \S*\/secrets\/claude-token$/m);
  const turn = yourTurn({
    where: `In your own terminal, in ${realpathSync(w.repo.work)}, one command at a time:`,
    steps: [
      {
        say: 'Put the secrets in place for the daemon. Each command takes the value from where .claude/egon.local.md keeps it and shows nothing; sudo may ask for your password.',
        copy: [
          'security find-generic-password -s egon-claude-token -a "bo" -w | egon host secret claude-token',
          'security find-generic-password -s egon-github-app-key -a "6011685" -w | base64 -D | egon host secret app-key',
          'security find-generic-password -s egon-telegram-token -a "o/r" -w | egon host secret telegram-token',
        ],
      },
      { say: 'Then load the daemon. install runs egon doctor as _egon_o-r first and loads it only when that passes:', copy: ['egon host install --yes'] },
    ],
    after: 'After that, egon host do status shows the run.',
  });
  assert.ok(r.out.endsWith(turn.join('\n')), r.out);
});

test('the secrets from stdin, then install again: doctor as the core passes, the daemon loads; once more, all kept', async (t) => {
  const w = await world(t);
  await w.host('install', '--yes');

  w.setStdin('sk-ant-oat01-x', true);
  assert.match((await w.host('secret', 'claude-token')).err, /reads the value from stdin/);
  w.setStdin('\n');
  assert.match((await w.host('secret', 'claude-token')).err, /stdin was empty/);
  w.setStdin('not a key');
  assert.match((await w.host('secret', 'app-key')).err, /not a private key in PEM form/);
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  for (const [name, value] of [['claude-token', 'sk-ant-oat01-secret\n'], ['app-key', pem], ['telegram-token', '123:abc']] as const) {
    w.setStdin(value);
    const r = await w.host('secret', name);
    assert.equal(r.code, EXIT.ok, r.err);
    assert.doesNotMatch(r.out, /sk-ant-oat01-secret|123:abc|PRIVATE KEY/, 'the value is never shown');
  }
  const token = join(w.p, 'secrets', 'claude-token');
  assert.equal(readFileSync(token, 'utf8'), 'sk-ant-oat01-secret\n');
  assert.equal(statSync(token).mode & 0o777, 0o600);
  // Written as the core user, never as root; the value only on stdin, never an argument.
  const writes = w.mac.ran('/bin/sh');
  assert.ok(writes.length >= 3 && writes.every((c) => c.options.asUser?.user === '_egon_o-r'), 'as the core user');
  assert.ok(writes.every((c) => !c.args.join(' ').includes('sk-ant-oat01-secret') && !c.args.join(' ').includes('123:abc')), 'never an argument');
  assert.ok(!w.mac.ran('chown').some((c) => c.args.join(' ').includes(token)), 'nothing chowned by root');

  // A link the core user placed is replaced, never written through.
  const outside = join(w.p, '..', 'outside.txt');
  writeFileSync(outside, 'root\'s file\n');
  rmSync(token);
  symlinkSync(outside, token);
  symlinkSync(outside, join(w.p, 'secrets', '.claude-token.egon-tmp'));
  w.setStdin('sk-ant-oat01-again');
  assert.equal((await w.host('secret', 'claude-token')).code, EXIT.ok);
  assert.equal(readFileSync(outside, 'utf8'), 'root\'s file\n');
  assert.ok(lstatSync(token).isFile());
  assert.equal(readFileSync(token, 'utf8'), 'sk-ant-oat01-again\n');

  // FR 0015 R2.4, R2.5: a secret of uat, in secrets/uat/ of its own; a name that is no name never.
  // A link in place of the folder is refused, never followed (security review).
  const elsewhere = join(w.p, '..', 'elsewhere');
  mkdirSync(elsewhere, { mode: 0o755 });
  symlinkSync(elsewhere, join(w.p, 'secrets', 'uat'));
  w.setStdin('a test password');
  assert.match((await w.host('secret', 'uat', 'TEST_PASSWORD')).err, /is not a folder; egon writes a secret only into a folder of its own/);
  assert.equal(statSync(elsewhere).mode & 0o777, 0o755, 'the link\'s target is untouched');
  assert.deepEqual(readdirSync(elsewhere), []);
  rmSync(join(w.p, 'secrets', 'uat'));
  // A folder made before with other rights gets the core's own (review).
  mkdirSync(join(w.p, 'secrets', 'uat'), { mode: 0o750 });
  chmodSync(join(w.p, 'secrets', 'uat'), 0o750);
  w.setStdin('a test password');
  assert.match((await w.host('secret', 'uat', '../claude-token')).err, /not a name of a uat secret/);
  assert.deepEqual(readdirSync(join(w.p, 'secrets', 'uat')), [], 'no file written');
  w.setStdin('short');
  assert.match((await w.host('secret', 'uat', 'TEST_PASSWORD')).err, /fewer than 8 characters/);
  w.setStdin('a test password\n');
  const uat = await w.host('secret', 'uat', 'TEST_PASSWORD');
  assert.equal(uat.code, EXIT.ok, uat.err);
  assert.doesNotMatch(uat.out, /a test password/);
  const uatFile = join(w.p, 'secrets', 'uat', 'TEST_PASSWORD');
  assert.equal(readFileSync(uatFile, 'utf8'), 'a test password\n');
  assert.equal(statSync(uatFile).mode & 0o777, 0o600);
  assert.equal(statSync(join(w.p, 'secrets', 'uat')).mode & 0o777, 0o700, 'the folder made before has 0700 now');
  assert.equal(w.mac.ran('/bin/sh').at(-1)?.options.asUser?.user, '_egon_o-r', 'written as the core user');

  w.mac.doctorCode = 1;
  const failed = await w.host('install', '--yes');
  assert.equal(failed.code, EXIT.refused);
  assert.match(failed.out, /^Daemon\n  ✗ egon doctor as _egon_o-r found errors; the daemon is not loaded\n\negon doctor as _egon_o-r\negon doctor --json as _egon_o-r\n/m);
  const fix = yourTurn({ where: `In your own terminal, in ${realpathSync(w.repo.work)}:`, steps: [{ say: 'Fix what egon doctor found above, then run install again; it loads the daemon once doctor passes:', copy: ['egon host install --yes'] }] });
  assert.ok(failed.out.endsWith(fix.join('\n')), failed.out);
  assert.deepEqual([...w.mac.loaded], ['system/works.egon.tools'], 'the daemon is not loaded');

  w.mac.doctorCode = 0;
  const ok = await w.host('install', '--yes');
  assert.equal(ok.code, EXIT.ok, ok.out);
  assert.match(ok.out, /^Daemon\n  ✓ works\.egon\.o-r is loaded; it runs egon run as _egon_o-r from now on, also after a restart$/m);
  const doctor = w.mac.calls.filter((c) => c.command.endsWith('/bin/egon')).at(-1);
  assert.deepEqual([doctor?.args[0], doctor?.options.asUser?.user, doctor?.options.cwd], ['doctor', '_egon_o-r', join(w.p, 'repo')]);

  const again = await w.host('install', '--yes');
  assert.equal(again.code, EXIT.ok);
  assert.deepEqual(stepLines(again.out), [], 'what exists and is right stays');
  assert.match(again.out, /^  ✓ works\.egon\.o-r is loaded$/m);

  // A daemon install did not stop runs on, and install says so (live, 2026-12-11).
  w.mac.doctorCode = 1;
  const runsOn = await w.host('install', '--yes');
  assert.equal(runsOn.code, EXIT.refused);
  assert.match(runsOn.out, /^  ✗ egon doctor as _egon_o-r found errors; the daemon keeps running as before; install loads nothing$/m);
  assert.ok(w.mac.loaded.has('system/works.egon.o-r'));
});

/** A project of o/r installed with its secrets and its daemon loaded. */
async function running(t: TestContext, profile?: string) {
  const w = await world(t, MINE, profile);
  w.setUid(0);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
  for (const [name, value] of [['claude-token', 'sk-ant-oat01-secret\n'], ['app-key', pem], ['telegram-token', '123:abc']] as const) {
    w.setStdin(value);
    assert.equal((await w.host('secret', name)).code, EXIT.ok);
  }
  const loaded = await w.host('install', '--yes');
  assert.match(loaded.out, /^  ✓ works\.egon\.o-r is loaded/m, loaded.out);
  return w;
}

test('stop and start one project (Boris, 2026-12-05): it stays stopped after a restart; start checks with doctor first', async (t) => {
  const w = await running(t);
  // Another project of this Mac runs on.
  w.mac.loaded.add('system/works.egon.other');

  const stop = await w.host('stop');
  assert.equal(stop.code, EXIT.ok, stop.out + stop.err);
  assert.match(stop.out, /^✓ stopped works\.egon\.o-r; the run ended\n  It stays stopped, even after this Mac restarts\.\n  Users, folders, secrets and an FR in progress stay as they are; the other projects of this Mac\n  keep running\.\n\n── Your turn/);
  assert.match(stop.out, /^ {6}egon host start o-r$/m);
  assert.deepEqual([...w.mac.loaded], ['system/works.egon.tools', 'system/works.egon.other']);
  assert.ok(w.mac.disabled.has('system/works.egon.o-r'));
  assert.ok(existsSync(w.p), 'everything of the project stays');
  assert.equal((await w.host('stop')).out, '✓ o-r is already stopped (egon host start o-r)', 'R2.2');
  assert.match((await w.host('list')).out, /^o-r · o\/r\n  ! daemon stopped \(egon host start o-r\)$/m);

  // install leaves a stopped daemon stopped.
  const install = await w.host('install', '--yes');
  assert.match(install.out, /^Daemon\n  ! works\.egon\.o-r is stopped \(egon host stop\)$/m);
  assert.match(install.out, /^ {6}egon host start o-r$/m);
  assert.ok(!w.mac.loaded.has('system/works.egon.o-r'));

  // doctor --autonomous names it, as the person.
  w.setUid(501);
  const { mine } = await doctorAutonomous(t, w);
  assert.ok(mine.some((c) => c.level === 'warn' && /project o-r is stopped \(egon host stop\)/.test(c.detail) && c.fix === 'in your own terminal: egon host start o-r'), JSON.stringify(mine));
  w.setUid(0);

  // start: the core's doctor first; failing, it stays stopped, also after a restart.
  w.mac.doctorCode = 1;
  const refused = await w.host('start');
  assert.equal(refused.code, EXIT.refused);
  assert.match(refused.out, /^✗ works\.egon\.o-r stays stopped; egon doctor found errors\n\negon doctor as _egon_o-r\n/);
  assert.ok(w.mac.disabled.has('system/works.egon.o-r'));
  w.mac.doctorCode = 0;
  const start = await w.host('start');
  assert.equal(start.code, EXIT.ok, start.out);
  assert.match(start.out, /^✓ started works\.egon\.o-r\n  It runs egon run as _egon_o-r again, even after a restart\. egon host do status shows its run\.$/);
  assert.ok(w.mac.loaded.has('system/works.egon.o-r') && !w.mac.disabled.has('system/works.egon.o-r'));
  assert.equal((await w.host('start')).out, '✓ o-r is already running (egon host do status)', 'R2.2');

  // A project whose install never got as far as the daemon: start names install, never a raw launchctl error.
  const half = await world(t);
  half.setUid(0);
  assert.equal((await half.host('install', '--yes')).code, EXIT.ok);
  rmSync(join(half.system.launchDaemons, 'works.egon.o-r.plist'));
  const early = await half.host('start');
  assert.equal(early.code, EXIT.refused);
  assert.match(early.out, /^! works\.egon\.o-r has no LaunchDaemon yet\n  \S*works\.egon\.o-r\.plist\n  egon host install did not get that far\.\n/);
  assert.match(early.out, /^ {6}egon host install --yes$/m);

  // absent clears a stop as well: a project of the same name later would start stopped.
  assert.equal((await w.host('stop')).code, EXIT.ok);
  const gone = await w.host('absent', '--yes');
  assert.equal(gone.code, EXIT.ok, gone.out);
  assert.match(gone.out, /^\[ *\d+\/\d+\] ✓ the daemon's stop in launchd$/m);
  assert.ok(!w.mac.disabled.has('system/works.egon.o-r'));
});

test('install --name: every install command it names for later carries the name', async (t) => {
  const w = await world(t);
  const plan = await w.host('install', '--name', 'sandbox');
  assert.equal(plan.code, EXIT.ok, plan.err);
  assert.match(plan.out, /^ {6}egon host install --yes --name sandbox$/m);
  assert.doesNotMatch(plan.out, /install --yes$/m);
  const r = await w.host('install', '--yes', '--name', 'sandbox');
  assert.equal(r.code, EXIT.ok, r.err);
  assert.match(r.out, /^ {7}egon host install --yes --name sandbox$/m);
  assert.doesNotMatch(r.out, /install --yes$/m);
});

test('install with a new pin updates the core\'s plugin, and says made only once the core runs the pinned release', async (t) => {
  const w = await world(t);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  const pin = async (ref: string) => {
    writeFileSync(join(w.repo.work, '.claude', 'settings.json'), PIN.replace('v0.9.0', ref));
    await w.repo.git.out(['commit', '--quiet', '-m', `chore: pin egon ${ref}`, '--', '.claude/settings.json'], { cwd: w.repo.work });
    await w.repo.git.out(['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.repo.work });
  };
  await pin('v0.10.0');
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, `${r.out}\n${r.err}`);
  // plugin install does nothing where egon is installed already (live, 2026-12-04).
  assert.deepEqual(w.mac.ran('claude').slice(2).map((c) => c.args.join(' ')), ['plugin marketplace add bmoers/egon@v0.10.0 --scope project', 'plugin update egon@egon --scope project']);
  assert.match(flat(r.out), /\] ✓ the pinned egon for the core egon v0\.10\.0 for _egon_o-r: claude plugin marketplace add, then update Secrets/);

  await pin('v0.11.0');
  w.mac.updateStale = true;
  const stale = await w.host('install', '--yes');
  assert.notEqual(stale.code, EXIT.ok);
  assert.match(stale.out, /^install stopped: .*after claude plugin update, _egon_o-r runs egon 0\.10\.0, not v0\.11\.0/m);
  assert.match(stale.out, /^\[ *\d+\/\d+\] ✗ the pinned egon for the core$/m);
});

test('install never sets the Mac back: a checkout behind GitHub, or the person\'s egon another release than the pin (live, 2026-12-11)', async (t) => {
  const w = await world(t);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  // The daemon followed a newer pin itself; this checkout has not fetched since.
  const installed = join(w.p, 'home', 'core', '.claude', 'plugins', 'installed_plugins.json');
  const core = (version: string) => writeFileSync(installed, JSON.stringify({ plugins: { 'egon@egon': [{ scope: 'project', projectPath: join(w.p, 'repo'), version }] } }));
  core('0.28.0');
  const calls = w.mac.calls.length;
  const behind = await w.host('install', '--yes');
  assert.equal(behind.code, EXIT.refused);
  assert.match(flat(behind.out), /Refused ✗ the pinned egon for the core origin\/main of this checkout pins v0\.9\.0, and _egon_o-r already runs v0\.28\.0: the checkout is behind GitHub\. egon update fetches it and installs the pinned release here; then run install again Nothing/);
  assert.match(behind.out, /^Nothing was changed\.$/m);
  const since = w.mac.calls.slice(calls);
  assert.ok(!since.some((c) => c.command.endsWith('/claude')), 'no plugin command');
  assert.ok(!since.some((c) => c.command === 'launchctl' && ['bootout', 'bootstrap'].includes(c.args[0] ?? '')), 'the daemon left alone');
  assert.match(readFileSync(installed, 'utf8'), /"version":"0\.28\.0"/);

  // The person's egon, which only egon update raises, is older than the pin: install would set
  // up what that release writes, at its level.
  core('0.9.0');
  w.setRelease('0.8.0');
  const older = await w.host('install', '--yes');
  assert.equal(older.code, EXIT.refused);
  assert.match(flat(older.out), /✗ egon v0\.8\.0 origin\/main pins v0\.9\.0, and install sets up the Mac for the egon release that runs it: egon update installs the pinned release here; then run install again Nothing/);
  assert.deepEqual(stepLines(older.out), []);
});

test('list: every project with its users and daemon', async (t) => {
  const w = await world(t);
  assert.match((await w.host('list')).out, /No autonomous egon project/);
  await w.host('install', '--yes');
  const r = await w.host('list');
  assert.match(r.out, /^egon host list · 1 project\(s\)\n\no-r · o\/r\n  ! daemon not loaded\n  users _egon_o-r, _egon_o-r_agent\n  egon v0\.9\.0\n  no events yet\n\nTools\n/);
  w.setUid(501);
  assert.match((await w.host('list')).out, /^o-r · o\/r\n  ! daemon not loaded\n  users _egon_o-r, _egon_o-r_agent\n  more with sudo\n\n/m);
});

test('do: a reading command as the core; a writing one stops the daemon and starts it again; run is refused, watch streams', async (t) => {
  const w = await world(t);
  await w.host('install', '--yes');
  w.mac.loaded.add('system/works.egon.o-r');
  const status = await w.host('do', 'status');
  assert.equal(status.code, EXIT.ok);
  assert.match(status.raw, /egon status as _egon_o-r/, 'as it comes');
  assert.equal(w.mac.ran('launchctl').filter((c) => c.args[0] === 'bootout').length, 0);

  const resume = await w.host('do', 'resume', '0003');
  assert.equal(resume.code, EXIT.ok);
  const daemon = (c: Call) => c.args[0] !== 'print' && !c.args.some((a) => a.includes('works.egon.tools'));
  assert.deepEqual(w.mac.ran('launchctl').filter(daemon).map((c) => c.args[0]), ['bootout', 'bootstrap']);
  assert.match(resume.err, /^! The daemon for o-r was paused while egon resume runs\.\n(?:.*\n)*✓ The daemon for o-r is running again\.$/);
  assert.ok(w.mac.loaded.has('system/works.egon.o-r'));

  // doctor --fix writes the run state and takes the lock the daemon holds.
  await w.host('do', 'doctor', '--fix');
  assert.equal(w.mac.ran('launchctl').filter((c) => c.args[0] === 'bootout').length, 2);
  for (const cmd of ['run', 'host']) assert.equal((await w.host('do', cmd)).code, EXIT.usage, cmd);
  // watch only reads and ends with Ctrl-C: it runs, its output as it comes, without a time limit.
  const watch = await w.host('do', 'watch', '0003');
  assert.equal(watch.code, EXIT.ok);
  assert.equal(watch.raw, 'egon watch 0003 as _egon_o-r\n');
  assert.equal(watch.out, '', 'not printed twice');
  const call = w.mac.calls.filter((c) => c.command.endsWith('/bin/egon')).at(-1);
  assert.equal(call?.options.timeoutMs, undefined);
  // A project that is not there: the line says so, the turn lists the ones there are.
  const none = await w.host('do', '--project', 'nope', 'status');
  assert.equal(none.err, 'egon has no project nope on this Mac');
  assert.deepEqual(none.turn?.steps[0]?.copy, ['egon host list']);
  // Outside a repository: the one project of this Mac (Boris, 2026-12-10).
  const home = tempDir(t);
  const anywhere = await w.hostIn(home, 'do', 'status');
  assert.equal(anywhere.code, EXIT.ok, anywhere.err);
  assert.match(anywhere.raw, /egon status as _egon_o-r/);
  w.setUid(501);
  const notRoot = await w.host('do', 'status');
  assert.match(notRoot.err, /^egon host do changes the system and runs only as root/);
  assert.equal(notRoot.turn?.steps[0]?.copy?.[0], 'sudo "$(command -v egon)" host do status');
});

test('outside a repository: no project, the one project, or several to name', async (t) => {
  const w = await world(t);
  const home = tempDir(t);
  const none = await w.hostIn(home, 'do', 'status');
  assert.equal(none.err, 'no autonomous egon project on this Mac');
  await w.host('install', '--yes');
  assert.match((await w.hostIn(home, 'list')).out, /^o-r · o\/r$/m);
  assert.equal((await w.hostIn(home, 'do', 'status')).code, EXIT.ok);
  // A second project: a folder outside them names both, and --project picks one.
  w.mac.users.set('_egon_x-y', new Map([['UniqueID', '460'], ['Comment', 'egon:x/y:core']]));
  const two = await w.hostIn(home, 'do', 'status');
  assert.equal(two.code, EXIT.usage);
  assert.match(two.err, /^2 autonomous projects on this Mac, and this folder is in none: name one of o-r \(o\/r\), x-y \(x\/y\)$/);
  assert.deepEqual(two.turn?.steps[0]?.copy, ['egon host list']);
  assert.equal((await w.hostIn(home, 'do', '--project', 'o-r', 'status')).code, EXIT.ok);
});

test('absent: names the work first, removes only what carries the marker, with --yes', async (t) => {
  const w = await world(t);
  await w.host('install', '--yes');
  w.mac.loaded.add('system/works.egon.o-r');
  await w.repo.git.out(['branch', 'fr/0003'], { cwd: join(w.p, 'repo') });
  mkdirSync(join(w.p, 'work', '0003'), { recursive: true });
  mkdirSync(join(w.p, 'work', 'base'), { recursive: true });

  const dry = await w.host('absent');
  assert.equal(dry.code, EXIT.ok);
  assert.match(dry.out, /^Work that may exist nowhere else\n(?:  ! .*\n)*  ! branch fr\/0003 in /m);
  assert.match(dry.out, /^  ! the agent's clone .*\/work\/0003$/m);
  assert.doesNotMatch(dry.out, /work\/base/);
  assert.match(dry.out, /^\[ *\d+\/\d+\] user _egon_o-r_agent$/m);
  const turn = yourTurn({ where: 'In your own terminal:', steps: [{ say: 'Push or copy the work above first, then remove all of it:', copy: ['egon host absent o-r --yes'] }] });
  assert.ok(dry.out.endsWith(turn.join('\n')), dry.out);
  assert.ok(existsSync(w.p));

  const r = await w.host('absent', 'o-r', '--yes');
  assert.equal(r.code, EXIT.ok, r.out);
  assert.ok(!existsSync(w.p));
  assert.ok(!existsSync(join(w.system.sudoersDir, 'egon-o-r')));
  assert.ok(!existsSync(join(w.system.launchDaemons, 'works.egon.o-r.plist')));
  // The Mac's last project takes the nightly job of the tools with it (ADR-010 §2.10).
  assert.match(flat(r.out), /\] ✓ the folder of the tools' nightly job \S*\/_tools with the job's script and its reports \[/);
  assert.ok(!existsSync(join(w.hostRoot, '_tools')));
  assert.ok(!existsSync(join(w.system.launchDaemons, 'works.egon.tools.plist')));
  assert.equal(w.mac.loaded.size, 0);
  assert.ok(!w.mac.users.has('_egon_o-r') && !w.mac.users.has('_egon_o-r_agent') && !w.mac.groups.has('_egon_o-r'));
  assert.ok(w.mac.users.has('taken'), 'nobody else is touched');
  assert.deepEqual(w.mac.ran('pkill').map((c) => c.args.at(-1)), ['_egon_o-r_agent', '_egon_o-r']);
});

test('install sets up the nightly job of the tools once per Mac: its script root\'s, its reports Homebrew\'s owner\'s, as that owner every night (ADR-010 §2.10)', async (t) => {
  const w = await world(t);
  w.setUid(0);
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, r.err);
  const dir = join(w.hostRoot, '_tools');
  const script = join(dir, 'egon-tools.mjs');
  assert.equal(readFileSync(script, 'utf8'), readFileSync(join(import.meta.dirname, '..', 'templates', 'egon-tools.mjs'), 'utf8'));
  assert.equal(statSync(script).mode & 0o777, 0o755);
  assert.ok(w.mac.ran('chown').some((c) => c.args.join(' ') === `-h root:wheel ${script}`), 'root\'s');
  assert.ok(w.mac.ran('chown').some((c) => c.args.join(' ') === `bo ${join(dir, 'state')}`), 'the reports Homebrew\'s owner\'s');
  const plist = readFileSync(join(w.system.launchDaemons, 'works.egon.tools.plist'), 'utf8');
  assert.match(plist, /<key>UserName<\/key><string>bo<\/string>/);
  assert.match(plist, /<key>ProgramArguments<\/key><array><string>.*\/opt-bin\/node<\/string><string>.*\/_tools\/egon-tools\.mjs<\/string><string>.*\/_tools\/state<\/string><\/array>/);
  assert.match(plist, /<key>StartCalendarInterval<\/key><dict><key>Hour<\/key><integer>3<\/integer><key>Minute<\/key><integer>30<\/integer><\/dict>/);
  assert.doesNotMatch(plist, /RunAtLoad|KeepAlive|GroupName/);
  assert.ok(w.mac.loaded.has('system/works.egon.tools'));
  assert.match(flat(r.out), /\] ✓ the tools' nightly job \S*works\.egon\.tools\.plist every night at 03:30, brew as bo updates claude, git, node within its major, and bun within its major where it is installed /);

  // Again: all kept; a newer release's script stays.
  writeFileSync(script, '// egon-tools 99\n');
  const again = await w.host('install');
  assert.ok(under(again.out, 'Kept').includes("  the script of the tools' nightly job (a newer release's, egon-tools 99)"), again.out);
  assert.ok(under(again.out, 'Kept').includes("  the tools' nightly job"));

  // Homebrew that belongs to root: brew refuses root, so there is no job to make.
  w.mac.brewOwner = 'root';
  const refused = await w.host('install');
  assert.equal(refused.code, EXIT.refused);
  assert.match(flat(refused.out), /✗ the tools' nightly job Homebrew's prefix \S+ belongs to root, and brew runs only as a user of its own Nothing/);
});

test('the tools: absent leaves the job while another project runs on; list shows it, and what waits for a person comes first at every egon host command', async (t) => {
  const w = await world(t);
  w.setUid(0);
  await w.host('install', '--yes');
  w.mac.users.set('_egon_o-other', new Map([['Comment', 'egon:o/other:core'], ['UniqueID', '460']]));
  const state = join(w.hostRoot, '_tools', 'state');
  writeFileSync(
    join(state, 'status.json'),
    JSON.stringify({
      format: 1,
      at: '2026-12-08T02:30:11.000Z',
      owner: 'bo',
      tools: { claude: { before: '2.1.332', after: '2.1.339' }, git: { before: '2.56.0', after: '2.56.0' }, node: { before: '26.14.0', after: '26.14.0' } },
      failed: [{ tool: 'git', step: 'upgrade' }],
      held: [],
      major: { node: { version: '27.0.0', running: '26.14.0' } },
    }),
  );
  w.setUid(501);
  const list = await w.host('list');
  assert.match(list.out, /^attention: node 27\.0\.0 is available; egon's tools stay on node 26\.14\.0 until a person upgrades them\. Once every project on this Mac supports it .* run as bo: brew upgrade node\n/, 'first');
  assert.match(list.out, /^attention: the nightly update of egon's tools failed \(2026-12-08 02:30 UTC\): git \(brew upgrade\); brew's output is in .*\/_tools\/state\/update\.log, and it tries again the next night$/m);
  assert.deepEqual(under(list.out, 'Tools'), ['  works.egon.tools loaded, every night at 03:30', '  last run 2026-12-08 02:30 UTC as bo: failed', '  claude 2.1.339, git 2.56.0, node 26.14.0']);
  // bun where a Bun project had install get it (FR 0022).
  const report = JSON.parse(readFileSync(join(state, 'status.json'), 'utf8')) as { tools: Record<string, unknown> };
  writeFileSync(join(state, 'status.json'), JSON.stringify({ ...report, tools: { ...report.tools, bun: { before: '1.4.4', after: '1.4.5' } } }));
  assert.match((await w.host('list')).out, /^  claude 2\.1\.339, git 2\.56\.0, node 26\.14\.0, bun 1\.4\.5$/m);

  w.setUid(0);
  const r = await w.host('absent', 'o-r', '--yes');
  assert.equal(r.code, EXIT.ok, r.out);
  assert.match(r.out, /^attention: node 27\.0\.0 is available/, 'at every egon host command');
  assert.ok(existsSync(join(w.hostRoot, '_tools', 'egon-tools.mjs')), 'the other project still needs it');
  assert.ok(w.mac.loaded.has('system/works.egon.tools'));
});

// FR 0048
test('R4.1: list says of a night that waited that nothing was upgraded, who was busy, how long and which tools wait; it comes first nowhere', async (t) => {
  const w = await world(t);
  w.setUid(0);
  await w.host('install', '--yes');
  const state = join(w.hostRoot, '_tools', 'state');
  const same = (v: string) => ({ before: v, after: v });
  writeFileSync(
    join(state, 'status.json'),
    JSON.stringify({
      format: 1,
      at: '2026-12-23T05:31:11.000Z',
      owner: 'bo',
      tools: { claude: same('2.1.332'), git: same('2.56.0'), node: same('26.14.0') },
      failed: [],
      held: [],
      major: {},
      waited: { minutes: 180, projects: ['o-r', 'x-y'], tools: ['git'] },
    }),
  );
  const list = (await w.host('list')).out;
  assert.deepEqual(under(list, 'Tools'), [
    '  works.egon.tools loaded, every night at 03:30',
    '  last run 2026-12-23 05:31 UTC as bo: nothing upgraded',
    '  busy: o-r, x-y; the job waited 180 minutes',
    '  left to the next night: git',
    '  claude 2.1.332, git 2.56.0, node 26.14.0',
  ]);
  assert.doesNotMatch(list, /^attention:/m);
});

// FR 0044 R2.1
test('install gives the project its claim file: the folder root\'s, the file the core user\'s, empty (ADR-010 §2.10)', async (t) => {
  const w = await world(t);
  const busy = join(w.hostRoot, '_tools', 'busy');
  const plan = await w.host('install');
  assert.match(flat(plan.out), /\] the folder of the projects' claims \S*\/_tools\/busy owner root:wheel, mode 0755 \[/);
  assert.match(flat(plan.out), /\] the project's claim file \S*\/_tools\/busy\/o-r owner _egon_o-r:_egon_o-r, mode 0644; /);
  assert.ok(!existsSync(busy), 'the plan makes nothing');

  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, r.err);
  const file = join(busy, 'o-r');
  assert.ok(statSync(busy).isDirectory());
  assert.equal(statSync(busy).mode & 0o777, 0o755);
  assert.ok(lstatSync(file).isFile());
  assert.equal(statSync(file).mode & 0o777, 0o644);
  assert.equal(readFileSync(file, 'utf8'), '');
  const owners = w.mac.ran('chown').map((c) => c.args.filter((a) => a !== '-h').join(' '));
  assert.ok(owners.includes(`root:wheel ${busy}`), owners.join('\n'));
  assert.ok(owners.includes(`_egon_o-r:_egon_o-r ${file}`), owners.join('\n'));
  assert.deepEqual(readdirSync(busy), ['o-r'], 'nothing else is left in it');
});

// FR 0044 R2.2
test('install again keeps the claim of a run that is busy, and sets the file\'s owner and mode again', async (t) => {
  const w = await world(t);
  await w.host('install', '--yes');
  const file = join(w.hostRoot, '_tools', 'busy', 'o-r');
  const claim = '{"pid":4711,"since":"2026-12-22T02:28:06.000Z"}\n';
  writeFileSync(file, claim);
  chmodSync(file, 0o666);
  const inode = statSync(file).ino;
  const before = w.mac.calls.length;
  const kept = under((await w.host('install')).out, 'Kept');
  assert.ok(kept.includes("  the project's claim file (already there; owner and mode are set again)"), kept.join('\n'));
  assert.ok(kept.includes("  the folder of the projects' claims (already there; owner and mode are set again)"), kept.join('\n'));
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, r.err);
  assert.equal(readFileSync(file, 'utf8'), claim);
  assert.equal(statSync(file).ino, inode, 'the same file, not one in its place');
  assert.equal(statSync(file).mode & 0o777, 0o644);
  assert.ok(w.mac.calls.slice(before).some((c) => c.command === 'chown' && c.args.at(-1) === file && c.args.at(-2) === '_egon_o-r:_egon_o-r'));
});

// FR 0044 R2.3
test('absent of one of two projects removes its claim file and leaves the folder and the other\'s', async (t) => {
  const w = await world(t);
  await w.host('install', '--yes');
  w.mac.users.set('_egon_o-other', new Map([['Comment', 'egon:o/other:core'], ['UniqueID', '460']]));
  const busy = join(w.hostRoot, '_tools', 'busy');
  writeFileSync(join(busy, 'o-other'), '{"pid":1,"since":"2026-12-22T02:28:06.000Z"}\n');
  const r = await w.host('absent', 'o-r', '--yes');
  assert.equal(r.code, EXIT.ok, r.out);
  assert.match(flat(r.out), /\] ✓ the project's claim file \S*\/_tools\/busy\/o-r \[/);
  assert.deepEqual(readdirSync(busy), ['o-other']);
  assert.match(readFileSync(join(busy, 'o-other'), 'utf8'), /"pid":1/);
});

test('the tools: a Mac set up before the job existed is told how to get it; the daemon cannot make it without root', async (t) => {
  const w = await world(t);
  w.setUid(0);
  await w.host('install', '--yes');
  rmSync(join(w.hostRoot, '_tools'), { recursive: true });
  w.mac.loaded.delete('system/works.egon.tools');
  assert.deepEqual(under((await w.host('list')).out, 'Tools'), ['  no nightly job on this Mac yet', '  egon host install --yes sets it up and keeps everything else']);
});

test('the level (ADR-010 §2.11): install writes it into both LaunchDaemons; a Mac below it is told first at every egon host command but install', async (t) => {
  const w = await world(t);
  w.setUid(0);
  await w.host('install', '--yes');
  const project = join(w.system.launchDaemons, 'works.egon.o-r.plist');
  for (const plist of [project, join(w.system.launchDaemons, 'works.egon.tools.plist')]) assert.match(readFileSync(plist, 'utf8'), /^<!-- egon:\S+ \(egon host install, level 10; /m, plist);
  assert.doesNotMatch((await w.host('list')).out, /^attention:/m);

  // As a release before levels left it.
  writeFileSync(project, readFileSync(project, 'utf8').replace('egon host install, level 10;', 'egon host install;'));
  w.setUid(501);
  assert.match((await w.host('list')).out, /^attention: this Mac is set up at level 1, and this egon needs level 10: egon host install --yes, in your own terminal in the checkout of o-r \(if it pins an older egon, run egon update there first\); it keeps everything else\n/);
  w.setUid(0);
  const plan = await w.host('install');
  assert.doesNotMatch(plan.out, /^attention:/m, 'install is the way');
  assert.match(flat(plan.out), /\] the project's LaunchDaemon \S*works\.egon\.o-r\.plist egon run as _egon_o-r/, 'it writes the plist with its level again');
});

test('absent refuses a plist or sudoers file without the marker', async (t) => {
  const w = await world(t);
  await w.host('install', '--yes');
  writeFileSync(join(w.system.launchDaemons, 'works.egon.o-r.plist'), '<plist>someone else</plist>');
  const r = await w.host('absent', '--yes');
  assert.equal(r.code, EXIT.refused);
  assert.match(flat(r.out), /Refused ✗ the project's LaunchDaemon \S*works\.egon\.o-r\.plist it carries no marker of o\/r; egon leaves it Nothing/);
  assert.ok(existsSync(w.p));
});

test('egon host is refused inside a session, like every writing command', async (t) => {
  const repo = await makeRepo(t);
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, EGON_SESSION: 'build' } });
  assert.equal(await main(['host', 'list'], ctx), EXIT.refused);
});

test('frBranches: the fr/ branches of a git directory, loose and packed, without git', async (t) => {
  const repo = await makeRepo(t);
  await repo.git.out(['branch', 'fr/0001'], { cwd: repo.work });
  await repo.git.out(['branch', 'fr/0002'], { cwd: repo.work });
  await repo.git.out(['pack-refs', '--all'], { cwd: repo.work });
  await repo.git.out(['branch', 'fr/0003-blocked-1'], { cwd: repo.work });
  await repo.git.out(['branch', 'other'], { cwd: repo.work });
  assert.deepEqual(frBranches(join(repo.work, '.git')), ['fr/0001', 'fr/0002', 'fr/0003-blocked-1']);
});

test("git (second Mac): only Apple's on the PATH, install gets Homebrew's, as Homebrew's owner; doctor names it first", async (t) => {
  const w = await world(t);
  rmTool(w.system, 'git');
  const look = await w.host('install');
  assert.equal(look.code, EXIT.ok, look.out + look.err);
  assert.match(flat(look.out), /\] git from Homebrew brew as-brew-user install --yes git, as the owner of Homebrew: only Apple's git is on \S+, and it refuses the agent's clone of the core's repository \(dubious ownership\); Homebrew's does not \[/);
  w.setUid(501);
  const { mine } = await doctorAutonomous(t, w);
  assert.ok(mine.some((c) => c.level === 'warn' && /^git: only Apple's git is on .*; install --yes gets it from Homebrew$/.test(c.detail)), JSON.stringify(mine));
});

const DOCKER_PROFILE = 'base: main\ntest_env: [local]\ninstance: { cpus: 1 }\ncommands:\n  up: docker compose up\n  uat: npm run uat';

// FR 0016 R2.1, R6.1, R6.2, R6.3
test("install with instance sets up egon's Docker VM, sized from every project in it; absent shrinks it, its disk stays", async (t) => {
  const w = await world(t, MINE, DOCKER_PROFILE);
  w.setUid(0);
  const vm = join(w.hostRoot, '_vm');
  // Lima says Running while the VM still boots and its ssh refuses (Mac mini, 2026-12-12).
  w.mac.sshRefusals = 1;
  // ... and the first boot's provision drops the session of setup (Mac Studio, 2026-12-12).
  w.mac.setupDrops = 1;
  w.mac.checkDrops = 1;
  vmRetry.pauseMs = 0;
  t.after(() => (vmRetry.pauseMs = 10_000));
  const plan = await w.host('install');
  assert.match(flat(plan.out), /\] _egon_vm, the owner of egon's Docker VM user \(ID 453\) and group \(ID 453\), hidden and without login \[/);
  assert.match(flat(plan.out), /\] the VM egon Lima's rootless docker template, no mounts, 1 CPU, 2GiB memory, 20GiB disk/);
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, r.err);
  assert.equal(w.mac.users.get('_egon_vm')?.get('Comment'), 'egon:vm');
  assert.equal(w.mac.users.get('_egon_vm')?.get('IsHidden'), '1');
  const create = w.mac.ran('limactl').find((c) => c.args[0] === 'create');
  assert.equal(create?.options.asUser?.user, '_egon_vm', 'limactl refuses root: everything of the VM as its owner');
  assert.ok(create?.args.includes('--mount-none') && create.args.at(-1) === 'template://docker');
  const yaml = () => JSON.parse(readFileSync(join(vm, 'home', 'lima', 'egon', 'lima.yaml'), 'utf8')) as Record<string, unknown>;
  const sock = join(vm, 'sock', 'o-r', 'docker.sock');
  assert.deepEqual(yaml(), { mounts: null, cpus: 1, memory: '2GiB', disk: '20GiB', portForwards: [{ guestSocket: '/run/egon/o-r/docker.sock', hostSocket: sock }], provision: 'no user mode', probes: [] });
  assert.match(w.mac.acls.get(join(vm, 'sock', 'o-r')) ?? '', /^group:_egon_o-r allow read,write,append,file_inherit,only_inherit$/);
  assert.equal(w.mac.sshRefusals, 0, 'install waited until the VM took a command');
  assert.equal(w.mac.setupDrops + w.mac.checkDrops, 0, 'setup and check ran again after their sessions dropped');
  const setup = w.mac.ran('limactl').find((c) => c.args.includes('setup'));
  assert.deepEqual(setup?.args.slice(-4), ['setup', 'egon-o-r', '10451', '2560MB']);
  assert.ok(existsSync(sock));
  assert.ok(w.mac.loaded.has('system/works.egon.vm') && w.mac.loaded.has('system/works.egon.vm-night'));
  assert.match(readFileSync(join(w.system.launchDaemons, 'works.egon.vm.plist'), 'utf8'), /<string>start<\/string><string>--foreground<\/string><string>--tty=false<\/string><string>egon<\/string>/);
  assert.deepEqual(JSON.parse(readFileSync(join(vm, 'projects', 'o-r.json'), 'utf8')), { project: 'o-r', uid: 10451, instance: { cpus: 1, memoryMiB: 1024, diskMiB: 10240 } });

  // Install again: nothing to change, no restart; the daemon is there because the VM says so.
  assert.match((await w.host('install')).out, /^  the project's Docker daemon \(it answers; set up again/m);
  const again = await w.host('install', '--yes');
  assert.equal(again.code, EXIT.ok, again.err);
  assert.equal(w.mac.ran('limactl').filter((c) => c.args[0] === 'edit').length, 0);

  // A second project in the VM: install restarts it with the size of both.
  writeFileSync(join(vm, 'projects', 'x-y.json'), JSON.stringify({ project: 'x-y', uid: 10460, instance: { cpus: 2, memoryMiB: 2048, diskMiB: 10240 } }));
  const grown = await w.host('install');
  assert.match(flat(grown.out), /\] the VM egon, restarted 1 CPU, 2GiB memory, 20GiB disk → 2 CPUs, 4GiB memory, 30GiB disk, 2 project socket\(s\); the instances that are up in it stop /);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  assert.deepEqual([yaml()['cpus'], yaml()['memory'], yaml()['disk']], [2, '4GiB', '30GiB']);
  assert.ok(w.mac.loaded.has('system/works.egon.vm'), 'started again after the change');

  // absent: the project's user leaves the VM, which shrinks; its disk does not. A VM that is down
  // is started first, or the user's daemon would stay and hold its ID (review, 2026-12-11).
  w.mac.loaded.delete('system/works.egon.vm');
  const gone = await w.host('absent', 'o-r', '--yes');
  assert.equal(gone.code, EXIT.ok, gone.err);
  assert.ok(w.mac.ran('limactl').some((c) => c.args.includes('remove') && c.args.includes('egon-o-r')));
  assert.deepEqual([yaml()['cpus'], yaml()['memory'], yaml()['disk']], [2, '3GiB', '30GiB']);
  assert.deepEqual(yaml()['portForwards'], [{ guestSocket: '/run/egon/x-y/docker.sock', hostSocket: join(vm, 'sock', 'x-y', 'docker.sock') }]);
  assert.ok(!existsSync(join(vm, 'projects', 'o-r.json')) && !existsSync(join(vm, 'sock', 'o-r')));
  assert.ok(w.mac.users.has('_egon_vm'), 'the VM stays for the other project');
});

// FR 0016 R2.2
test('install without instance sets up no VM, even with local', async (t) => {
  const w = await world(t, MINE, 'base: main\ntest_env: [local]\ncommands:\n  up: npm start\n  uat: npm run uat');
  w.setUid(0);
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, r.err);
  assert.equal(w.mac.ran('limactl').length, 0);
  assert.ok(!w.mac.users.has('_egon_vm'));
  assert.ok(!existsSync(join(w.hostRoot, '_vm')));
});

// FR 0016, review 2026-12-11
test("install finishes a half-made owner of the VM, and refuses a record of the VM it cannot read", async (t) => {
  const w = await world(t, MINE, DOCKER_PROFILE);
  w.setUid(0);
  w.mac.groups.set('_egon_vm', new Map([['PrimaryGroupID', '460'], ['Comment', 'egon:vm']]));
  const half = await w.host('install');
  assert.match(flat(half.out), /\] _egon_vm, the owner of egon's Docker VM user \(ID 460\), hidden and without login \[/);
  mkdirSync(join(w.hostRoot, '_vm', 'projects'), { recursive: true });
  writeFileSync(join(w.hostRoot, '_vm', 'projects', 'x-y.json'), '{');
  const broken = await w.host('install', '--yes');
  assert.equal(broken.code, EXIT.refused);
  assert.match(flat(broken.out), /✗ a record of the VM \S*\/_vm\/projects\/x-y\.json egon cannot read it as one of its records/);
  assert.equal(w.mac.ran('limactl').length, 0);
});

// FR 0016, review 2026-12-12
test('install refuses a VM larger than the Mac: its CPUs, or its memory less 2 GiB for macOS', async (t) => {
  const w = await world(t, MINE, DOCKER_PROFILE.replace('instance: { cpus: 1 }', 'instance: { cpus: 16, memory: 15GiB }'));
  w.setUid(0);
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.refused);
  assert.match(flat(r.out), /✗ the VM egon with 16 CPUs this Mac has 8: set a smaller instance\.cpus in the profile ✗/);
  assert.match(flat(r.out), /✗ the VM egon with 16GiB memory this Mac has 16GiB, and macOS keeps 2GiB/);
  assert.equal(w.mac.ran('limactl').filter((c) => c.args[0] === 'create').length, 0);
});

// FR 0016, review 2026-12-12
test("a failed limactl edit starts the VM again; a newer release's plist of the VM stays", async (t) => {
  const w = await world(t, MINE, DOCKER_PROFILE);
  w.setUid(0);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  const vm = join(w.hostRoot, '_vm');
  writeFileSync(join(vm, 'projects', 'x-y.json'), JSON.stringify({ project: 'x-y', uid: 10460, instance: { cpus: 1, memoryMiB: 1024, diskMiB: 10240 } }));
  w.mac.editFails = true;
  const failed = await w.host('install', '--yes');
  assert.notEqual(failed.code, EXIT.ok);
  assert.match(`${failed.out}\n${failed.err}`, /limactl edit --tty=false egon .* failed \(exit 1\)/);
  assert.ok(w.mac.loaded.has('system/works.egon.vm'), "every project's Docker back, the VM as it was");
  w.mac.editFails = false;
  rmSync(join(vm, 'projects', 'x-y.json'));
  const plist = join(w.system.launchDaemons, 'works.egon.vm.plist');
  writeFileSync(plist, readFileSync(plist, 'utf8').replace(/level [0-9]+;/, 'level 99;'));
  assert.match((await w.host('install')).out, /^  the service that keeps the VM running \(a newer release's, level 99\)$/m);
});

// ADR-010 §2.13
test('install refuses env_pass and uat_secrets names an autonomous agent cannot get: not capital letters, or read by a shell', async (t) => {
  const w = await world(t, MINE, 'base: main\nenv_pass: [XDG_CONFIG_HOME, MallocLogFile]');
  w.setUid(0);
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.refused);
  assert.match(flat(r.out), /✗ a name in env_pass MallocLogFile is not a name of capital letters, digits and single _/);
  assert.doesNotMatch(r.out, /XDG_CONFIG_HOME/);
  assert.equal(existsSync(join(w.system.sudoersDir, 'egon-o-r')), false, 'nothing made');
});

// ADR-010 §2.13, code review of the build
test('install writes the agent\'s wrapper only after its sudo rule, and removes it when it removes the rule', async (t) => {
  const w = await world(t);
  w.setUid(0);
  const exec = join(w.p, 'bin', 'agent-exec');
  const sudoers = join(w.system.sudoersDir, 'egon-o-r');
  // The rule fails the check of all of sudo's files: no rule, and no wrapper the core would use.
  w.mac.visudoAfterRule = result('', 1, '/private/etc/sudoers.d/egon-o-r: syntax error');
  const failed = await w.host('install', '--yes');
  assert.notEqual(failed.code, EXIT.ok);
  assert.match(failed.out, /visudo -c failed after egon's rule was added/);
  assert.ok(!existsSync(sudoers), 'the rule is removed again');
  assert.ok(!existsSync(exec), 'the wrapper was never written');
  // Installed once, then a rule written anew fails: both go, and the core goes back to sudo -u.
  w.mac.visudoAfterRule = undefined;
  await w.host('install', '--yes');
  assert.ok(existsSync(exec) && existsSync(sudoers), 'installed: rule and wrapper');
  rmSync(sudoers);
  w.mac.visudoChecks = 0;
  w.mac.visudoAfterRule = result('', 1, 'syntax error');
  await w.host('install', '--yes');
  assert.ok(!existsSync(sudoers) && !existsSync(exec), 'no wrapper without its rule');
});

// FR 0041: the form of install and absent (spec terminal/form). test/form.test.ts has the steps'
// timing in every detail; here the two commands print it.

/** The titles of a plan's or a run's steps, of what it keeps and of what it refuses. */
const titles = (out: string) => [
  ...stepLines(out).map((l) => l.replace(/^\[ *\d+\/\d+\] (?:[✓✗] )?/, '')),
  ...[...out.matchAll(/^  ✗ (.*)$/gm)].map((m) => m[1] ?? ''),
  ...(/^Kept$/m.test(out) ? under(out, 'Kept').map((l) => l.trim().replace(/ \(.*$/, '')) : []),
];

test('R1.1: every title of install and absent has at most 48 characters, with the longest project name too', async (t) => {
  const outs: string[] = [];
  const longest = ['--name', 'a'.repeat(20)];
  for (const name of [[], longest]) {
    const w = await world(t, MINE, DOCKER_PROFILE);
    const project = name[1] ?? 'o-r';
    chmodSync(join(w.users, 'bo'), 0o755);
    for (const tool of ['node', 'claude', 'git', 'limactl', 'docker', 'docker-compose', 'docker-buildx']) rmTool(w.system, tool);
    outs.push((await w.host('install', ...name)).out);
    const made = await w.host('install', '--yes', ...name);
    assert.equal(made.code, EXIT.ok, made.out);
    outs.push((await w.host('install', ...name)).out);
    w.mac.loaded.add(`system/works.egon.${project}`);
    w.mac.disabled.add(`system/works.egon.${project}`);
    outs.push((await w.host('absent', project)).out);
    // With another project in the VM, absent shrinks it instead.
    writeFileSync(join(w.hostRoot, '_vm', 'projects', 'x-y.json'), JSON.stringify({ project: 'x-y', uid: 10460, instance: { cpus: 2, memoryMiB: 2048, diskMiB: 10240 } }));
    outs.push((await w.host('install', ...name)).out, (await w.host('absent', project)).out);
  }
  const refusing = await world(t, MINE, 'base: main\nenv_pass: [A__NAME_THAT_IS_MUCH_LONGER_THAN_A_TITLE_OF_FORTY_EIGHT_MAY_BE]');
  outs.push((await refusing.host('install', '--name', 'x'.repeat(60))).out);
  for (const out of outs) {
    assert.ok(titles(out).length > 0, out);
    for (const title of titles(out)) assert.ok(title !== '' && title.length <= 48, `${title.length}: ${title}`);
  }
});

test('R1.2: below the title of a step that writes a file stands its path alone', async (t) => {
  const w = await world(t);
  const lines = (await w.host('install', '--yes')).out.split('\n');
  for (const [title, path] of [
    ['the sudo rule', join(w.system.sudoersDir, 'egon-o-r')],
    ["the agent's wrapper", join(w.p, 'bin', 'agent-exec')],
    ["the project's LaunchDaemon", join(w.system.launchDaemons, 'works.egon.o-r.plist')],
  ] as const) {
    const at = lines.findIndex((l) => l.startsWith('[') && l.endsWith(`✓ ${title}`));
    assert.notEqual(at, -1, title);
    const start = (lines[at] ?? '').indexOf(title);
    assert.equal(lines[at + 1], `${' '.repeat(start)}${path}`);
    assert.match(lines[at + 2] ?? '', new RegExp(`^ {${start}}\\S`));
  }
});

test('R1.3, R2, R5.3, R5.5: install on a terminal: colour and the indicator, and the lines of a run without one', async (t) => {
  const run = async (columns?: number, env: Record<string, string> = {}) => {
    const w = await world(t);
    w.setTerminal(columns, env);
    // Below a folder with another name each time: the paths differ, the lines do not.
    const own = (text: string) => text.replaceAll(realpathSync(w.repo.root), '/r').replaceAll(w.repo.root, '/r');
    const plan = await w.host('install');
    const made = await w.host('install', '--yes');
    assert.equal(made.code, EXIT.ok, made.out);
    return { plan: plan.out, stream: own(w.written()), raw: w.written() };
  };
  const plain = await run();
  assert.doesNotMatch(plain.raw, /[\x1b\r]/, 'R2.1');
  const on = await run(120);
  assert.match(on.stream, /\] \x1b\[32m✓\x1b\[0m group _egon_o-r/, 'R2.2');
  assert.match(on.stream, /^\x1b\[1mSecrets\x1b\[0m$/m, 'R2.2');
  assert.match(on.plan, /^\x1b\[1mKept\x1b\[0m$/m);
  // Descriptions with a path in them wrap by its length, which differs: compared as they read.
  assert.equal(flat(screen(on.stream).join('\n')), flat(screen(plain.stream).join('\n')), 'R5.3');
  assert.doesNotMatch((await run(120, { NO_COLOR: '1' })).stream, /\x1b\[[0-9;]*m/, 'R2.3');
  const narrow = await run(72);
  for (const l of screen(narrow.raw)) assert.ok(l.length <= 72 || /\S{40}/.test(l) || /security find-generic-password/.test(l), l);
});

test('R3.1, R3.2, R3.3: install shows each step as it ends, with its duration; nothing to make, no step', async (t) => {
  const w = await world(t);
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  let meanwhile = '';
  w.mac.during = (command) => {
    if (command !== 'dscacheutil') return;
    meanwhile = w.written();
    t.mock.timers.tick(12_000);
  };
  const r = await w.host('install', '--yes');
  const n = stepLines(r.out).length;
  assert.match(meanwhile, new RegExp(`^egon host install · o-r · ${n} to make, 0 kept\\n\\n\\[ 1/${n}\\] ✓ group _egon_o-r\\n`));
  assert.equal(stepLines(meanwhile).length, 3, 'the three before it');
  assert.equal(stepLines(r.out)[3], `[ 4/${n}] ✓ the directory cache (12 s)`);
  const again = await w.host('install', '--yes');
  assert.match(again.out, /^egon host install · o-r · 0 to make, \d+ kept\n\nSecrets\n/);
  assert.deepEqual(stepLines(again.out), []);
});

test('R6.1: a step that fails ends the list; what stopped it and "Your turn" follow, with the exit code of the error', async (t) => {
  const w = await world(t);
  w.mac.visudoAll = result('', 1, 'someone: syntax error');
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.failed);
  const lines = stepLines(r.out);
  assert.match(lines.at(-1) ?? '', /✗ the sudo rule$/);
  assert.ok(lines.length > 5 && lines.slice(0, -1).every((l) => l.includes('] ✓ ')));
  assert.doesNotMatch(r.out, /LaunchDaemon/);
  assert.match(r.out, /\n\ninstall stopped: sudo's own files fail visudo -c .*\n\n── Your turn/);
  assert.match(r.out, /^ {7}egon host install --yes$/m);
});

test('R7.1, R7.2: the plan names the steps the run makes, in its order, without marks; then Kept and Secrets', async (t) => {
  const w = await world(t);
  const plan = await w.host('install');
  const n = stepLines(plan.out).length;
  assert.ok(plan.out.startsWith(`egon host install · o-r · ${n} to make, 0 kept\n\n[ 1/${n}] group _egon_o-r\n`), plan.out);
  assert.doesNotMatch(plan.out, /[✓✗]/);
  assert.deepEqual(under(plan.out, 'Kept'), ['  nothing']);
  assert.equal(under(plan.out, 'Secrets').length, 3);
  const run = await w.host('install', '--yes');
  // From the first step to the first heading after them.
  const steps = (out: string, end: string) => flat(out.slice(out.indexOf('['), out.indexOf(`\n${end}\n`)).replace(/^(\[[^\]]*\]) ✓/gm, '$1'));
  assert.equal(steps(run.out, 'Secrets'), steps(plan.out, 'Kept'));
});

test('R7.3: a refused item: its block, no step, nothing changed', async (t) => {
  const w = await world(t);
  mkdirSync(join(w.users, 'eve'));
  chmodSync(join(w.users, 'eve'), 0o755);
  for (const args of [['install'], ['install', '--yes']]) {
    const r = await w.host(...args);
    assert.equal(r.code, EXIT.refused);
    assert.match(r.out, /\n\nRefused\n  ✗ an open home folder\n    \S*\/Users\/eve\n    others can read/);
    assert.match(r.out, /\n\nNothing was changed\.\n\n── Your turn/);
    assert.deepEqual(stepLines(r.out), []);
  }
});

test('R7.4, R8.5: absent: the work first, then its steps; with --yes every step with ✓ and the project gone', async (t) => {
  const w = await world(t);
  await w.host('install', '--yes');
  await w.repo.git.out(['branch', 'fr/0003'], { cwd: join(w.p, 'repo') });
  const plan = await w.host('absent', 'o-r');
  const n = stepLines(plan.out).length;
  assert.match(plan.out, new RegExp(`^egon host absent · o-r · ${n} to remove\\n\\nWork that may exist nowhere else\\n  ! branch fr/0003 in \\S+\\n\\n\\[ *1/${n}\\] [^✓]`));
  assert.match(plan.out, /^ {6}egon host absent o-r --yes$/m);
  const r = await w.host('absent', 'o-r', '--yes');
  assert.equal(r.code, EXIT.ok, r.out);
  assert.equal(stepLines(r.out).length, n);
  assert.ok(stepLines(r.out).every((l) => l.includes('] ✓ ')));
  assert.ok(r.out.endsWith('\n\n✓ Project o-r is gone.'), r.out);
});

test('R8.1, R8.2, R8.4: the end of install: the secrets, or the daemon', async (t) => {
  const fresh = await world(t);
  const missing = await fresh.host('install', '--yes');
  assert.deepEqual(under(missing.out, 'Secrets'), ['claude-token', 'app.pem', 'telegram-token'].map((f) => `  ! missing: ${join(fresh.p, 'secrets', f)}`));
  assert.doesNotMatch(missing.out, /^Daemon$/m);
  const w = await running(t);
  const loaded = await w.host('install', '--yes');
  assert.deepEqual(under(loaded.out, 'Daemon'), ['  ✓ works.egon.o-r is loaded']);
  assert.doesNotMatch(loaded.out, /^Secrets$/m);
  await w.host('stop');
  const stopped = await w.host('install', '--yes');
  assert.deepEqual(under(stopped.out, 'Daemon'), ['  ! works.egon.o-r is stopped (egon host stop)']);
  assert.ok(!w.mac.loaded.has('system/works.egon.o-r'));
});

test('install for a project that has no instance any more says that it removes what it had in the VM', async (t) => {
  const w = await world(t, MINE, DOCKER_PROFILE);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  w.repo.write({ '.claude/egon.md': profileText('base: main') });
  await w.repo.commit('chore: no instance');
  await w.repo.git.out(['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: w.repo.work });
  assert.match(flat((await w.host('install')).out), /\] the VM egon removed, since the profile has no instance any more: with everything in it \[/);

  // Another project is in the VM: it is not removed, and nothing says so (review of FR 0041).
  writeFileSync(join(w.hostRoot, '_vm', 'projects', 'x-y.json'), JSON.stringify({ project: 'x-y', uid: 10460, instance: { cpus: 2, memoryMiB: 2048, diskMiB: 10240 } }));
  const shared = flat((await w.host('install')).out);
  assert.match(shared, /\] the project's Docker daemon removed, since the profile has no instance any more: egon-o-r in the VM/);
  assert.match(shared, /\] the VM egon, restarted 1 CPU, [^\[]* → 2 CPUs, [^\[]*\(the disk stays\); the instances that are up in it stop /);
});

test('R10.2: absent refuses a record of the VM it cannot read, names it and runs nothing of the VM', async (t) => {
  const w = await world(t, MINE, DOCKER_PROFILE);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  writeFileSync(join(w.hostRoot, '_vm', 'projects', 'x-y.json'), '{');
  w.mac.calls.length = 0;
  const r = await w.host('absent', 'o-r', '--yes');
  assert.equal(r.code, EXIT.refused);
  assert.match(flat(r.out), /Refused ✗ a record of the VM \S*\/_vm\/projects\/x-y\.json egon cannot read it as one of its records.* Nothing was changed\./);
  assert.deepEqual(stepLines(r.out), []);
  assert.equal(w.mac.ran('limactl').length, 0);
  assert.ok(existsSync(w.p));
});

test('R1: a command in the daemon\'s line is not broken on a narrow terminal', async (t) => {
  const w = await running(t);
  w.setTerminal(43, { NO_COLOR: '1' });
  w.mac.loaded.delete('system/works.egon.o-r');
  const daemon = () => under(screen(w.written()).join('\n'), 'Daemon');
  await w.host('install', '--yes');
  assert.ok(daemon().some((l) => l.includes('egon run')), daemon().join('\n'));
  await w.host('stop');
  await w.host('install', '--yes');
  assert.ok(daemon().some((l) => l.includes('(egon host stop)')), daemon().join('\n'));
});

// FR 0042: the other commands of egon host in the same form.

test('R1.1, R1.2: list: a block per project, the daemon first with its mark; the events and the release only as root', async (t) => {
  const w = await running(t);
  const git = join(w.p, 'repo', '.git', 'egon');
  mkdirSync(git, { recursive: true });
  writeFileSync(join(git, 'events.jsonl'), '{"at":"2026-12-20T10:00:00.000Z","event":"reserved"}\n{"at":"2026-12-20T10:05:00.000Z","event":"merged"}\n');
  w.mac.users.set('_egon_x-y', new Map([['UniqueID', '460'], ['Comment', 'egon:x/y:core']]));
  w.mac.disabled.add('system/works.egon.x-y');
  const { out } = await w.host('list');
  assert.ok(out.startsWith('egon host list · 2 project(s)\n\no-r · o/r\n'), out);
  assert.deepEqual(under(out, 'o-r · o/r'), ['  ✓ daemon loaded', '  users _egon_o-r, _egon_o-r_agent', '  egon v0.9.0', '  last: merged at 2026-12-20T10:05:00.000Z']);
  assert.deepEqual(under(out, 'x-y · x/y'), ['  ! daemon stopped (egon host start x-y)', '  users _egon_x-y (no _egon_x-y_agent)', '  egon not installed', '  no events yet']);
  assert.doesNotMatch(out, /; /);
  assert.doesNotMatch(out, /^Docker VM$/m, 'R8: no VM, no heading');
  w.setUid(501);
  const person = (await w.host('list')).out;
  assert.deepEqual(under(person, 'o-r · o/r'), ['  ✓ daemon loaded', '  users _egon_o-r, _egon_o-r_agent', '  more with sudo']);
  assert.deepEqual(under(person, 'x-y · x/y').at(-1), '  more with sudo');
  w.setTerminal(80);
  const colour = (await w.host('list')).out;
  assert.match(colour, /^\x1b\[1mo-r · o\/r\x1b\[0m\n  \x1b\[32m✓\x1b\[0m daemon loaded$/m);
});

test('R1.3, R8.1: list: the tools and the Docker VM below the projects, one fact per line', async (t) => {
  const w = await world(t, MINE, DOCKER_PROFILE);
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  const first = (await w.host('list')).out;
  assert.deepEqual(under(first, 'Tools'), ['  works.egon.tools loaded, every night at 03:30', '  no nightly run yet']);
  assert.deepEqual(under(first, 'Docker VM'), ['  works.egon.vm loaded', '  sized for o-r', '  1 CPU, 2GiB memory, 20GiB disk', '  no nightly prune yet']);
  assert.ok(first.indexOf('\no-r · ') < first.indexOf('\nTools\n') && first.indexOf('\nTools\n') < first.indexOf('\nDocker VM\n'));
  const status = vmLayout(w.hostRoot).status;
  mkdirSync(dirname(status), { recursive: true });
  const night = { format: 1, at: '2026-12-12T03:15:09.000Z', failed: [] as object[], disk: { free: 113, total: 141 } };
  writeFileSync(status, JSON.stringify(night));
  assert.deepEqual(under((await w.host('list')).out, 'Docker VM').slice(3), ['  last prune 2026-12-12 03:15 UTC: ok', '  80 % of the disk free']);
  writeFileSync(status, JSON.stringify({ ...night, failed: [{ project: 'o-r', step: 'volumes' }] }));
  assert.match(flat((await w.host('list')).out), /last prune 2026-12-12 03:15 UTC: failed for o-r \(volumes\) see \S+ 80 % of the disk free$/);
});

test('R2.1, R2.2: stop fits a terminal of 60 columns, coloured; stopped already is one line', async (t) => {
  const w = await running(t);
  w.setTerminal(60);
  const { out } = await w.host('stop');
  assert.ok(out.startsWith('\x1b[32m✓\x1b[0m stopped works.egon.o-r; the run ended\n  It stays stopped'), out);
  for (const l of screen(out.slice(0, out.indexOf('── Your turn')))) assert.ok(l.length <= 60, l);
  assert.match(out, /^ {6}egon host start o-r$/m);
  assert.equal(screen((await w.host('stop')).out).length, 1);
});

test('R2.4: a stored secret: its path behind the mark, for whom below it, never the value', async (t) => {
  const w = await world(t);
  await w.host('install', '--yes');
  w.setStdin('sk-ant-oat01-secret\n');
  assert.equal((await w.host('secret', 'claude-token')).out, `✓ stored ${join(w.p, 'secrets', 'claude-token')}\n  not shown, for _egon_o-r only`);
  w.setStdin('a test password');
  assert.equal((await w.host('secret', 'uat', 'TEST_PASSWORD')).out, `✓ stored ${join(w.p, 'secrets', 'uat', 'TEST_PASSWORD')}\n  not shown, for _egon_o-r only\n  only the remote uat gets it`);
});

test('R3.1: do resume: its own lines on stderr around the command, the command\'s output byte for byte on stdout', async (t) => {
  const w = await running(t);
  // Characters of several bytes, cut in the middle by the pipe.
  const bytes = Buffer.from('  ✓ größer …\n\n');
  const real = w.system.runner;
  const order: string[] = [];
  Object.assign(w.system, {
    runner: async (command: string, args: readonly string[], options: RunOptions = {}) => {
      if (command === 'launchctl' && args[0] !== 'print') order.push(args[0] ?? '');
      if (!command.endsWith('/bin/egon')) return real(command, args, options);
      order.push('command');
      for (const byte of bytes) options.onStdout?.(Buffer.from([byte]));
      return { ...result(bytes.toString()), stderr: 'a word of the command\n' };
    },
  });
  const r = await w.host('do', 'resume', '0001');
  assert.equal(r.raw, bytes.toString());
  assert.equal(r.out, '');
  assert.equal(r.err, '! The daemon for o-r was paused while egon resume runs.\na word of the command\n✓ The daemon for o-r is running again.');
  assert.deepEqual(order, ['bootout', 'command', 'bootstrap']);
});

const LONG_DETAIL = 'the token of the project cannot be read by the core user, and without it no session of egon starts on this Mac at all';
const CORE_CHECKS: Check[] = [
  { area: 'node', level: 'ok', detail: 'Node 26.14.0' },
  { area: 'claude token', level: 'error', detail: LONG_DETAIL, fix: 'egon host secret claude-token' },
  { area: 'origin', level: 'warn', detail: 'something to look at' },
];
const ESCAPES = /\x1b/;

test('R2.3, R6.1, R6.2: the core\'s doctor report in start and install has the width and colour of the person\'s terminal', async (t) => {
  const w = await running(t);
  await w.host('stop');
  w.mac.doctorCode = 1;
  w.mac.doctorOut = JSON.stringify(CORE_CHECKS, null, 2);
  const report = (out: string) => out.slice(out.indexOf('egon doctor · '), out.indexOf('\n\n── Your turn'));

  w.setTerminal(80);
  const on = await w.host('start');
  assert.equal(on.code, EXIT.refused);
  assert.match(on.out, /^\x1b\[31m✗\x1b\[0m works\.egon\.o-r stays stopped; egon doctor found errors\n\n\x1b\[1megon doctor as _egon_o-r\x1b\[0m\n/);
  assert.match(report(on.out), /^  \x1b\[31m✗\x1b\[0m claude token  the token/m);
  for (const l of screen(report(on.out))) assert.ok(l.length <= 80, l);
  assert.ok(flat(screen(report(on.out)).join('\n')).includes(LONG_DETAIL));
  assert.match(on.out, /── Your turn[^]*^ {6}egon host start o-r$/m);
  assert.ok(!w.mac.loaded.has('system/works.egon.o-r'));

  w.setTerminal(80, { NO_COLOR: '1' });
  assert.doesNotMatch((await w.host('start')).out, ESCAPES);
  w.setTerminal(undefined);
  const off = await w.host('start');
  assert.doesNotMatch(off.out, ESCAPES);
  assert.ok(report(off.out).split('\n').some((l) => l.length > 80));
  for (const l of report(off.out).split('\n')) assert.ok(l.length <= 100, l);
  assert.equal(report(off.out), formatChecks(CORE_CHECKS, { title: 'o-r' }), 'the same checks in the same order');

  // install shows it the same way.
  w.mac.disabled.delete('system/works.egon.o-r');
  w.setTerminal(80);
  const install = await w.host('install', '--yes');
  assert.equal(install.code, EXIT.refused);
  assert.match(install.out, /^  \x1b\[31m✗\x1b\[0m claude token  the token/m);
  for (const l of screen(report(install.out))) assert.ok(l.length <= 80, l);
});

test('R6.3: a core\'s doctor without checks that can be read: what it printed as it came, and refused as before', async (t) => {
  const w = await running(t);
  await w.host('stop');
  w.mac.doctorCode = 1;
  w.mac.doctorErr = '  TypeError: it crashed\n    at doctor.ts:1\n';
  for (const text of ['half a line of ' + 'x'.repeat(120), '[{"area":"node"', '{"checks":1}', '[]', '[{"area":"node","level":"fine","detail":"x"}]', '[{"area":"sessions","level":"ok","detail":"x","row":{}}]']) {
    w.mac.doctorOut = `${text}\n`;
    const r = await w.host('start');
    assert.equal(r.code, EXIT.refused, text);
    assert.ok(r.out.includes(`\negon doctor as _egon_o-r\n${text}\n  TypeError: it crashed\n    at doctor.ts:1\n\n── Your turn`), r.out);
    assert.ok(!w.mac.loaded.has('system/works.egon.o-r'));
  }
});

// FR 0047: what install does for a kept thing, and the core's doctor, show from one second on.
const DOCKER = "the project's Docker daemon";
const DOCKER_WHY = 'it answers; set up again, which changes nothing that is right';

/** A project with the Docker VM that is all in place, and a clock the test moves: `slow` seconds for setup in the VM, `doctor` for the core's. */
async function inPlace(t: TestContext) {
  const w = await running(t, DOCKER_PROFILE);
  t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
  const takes = { setup: 0, doctor: 0 };
  w.mac.during = (command, args) => {
    if (command.endsWith('/limactl') && args.includes('setup')) t.mock.timers.tick(takes.setup * 1000);
    if (command.endsWith('/bin/egon') && args[0] === 'doctor') t.mock.timers.tick(takes.doctor * 1000);
  };
  return { ...w, takes, tick: (seconds: number) => t.mock.timers.tick(seconds * 1000) };
}

/** Takes a LaunchDaemon away, so install makes it again. */
function unmake(w: Awaited<ReturnType<typeof world>>, label: string): void {
  rmSync(join(w.system.launchDaemons, `${label}.plist`));
  w.mac.loaded.delete(`system/${label}`);
}

test('FR 0047 R1.1: while the second of three steps runs, the output holds the first line, the checks so far and the first step', async (t) => {
  const w = await inPlace(t);
  w.takes.setup = 12;
  for (const label of ['works.egon.o-r', 'works.egon.tools', 'works.egon.vm-night']) unmake(w, label);
  const during = w.mac.during;
  let meanwhile = '';
  w.mac.during = (command, args) => {
    during?.(command, args);
    if (command === 'launchctl' && args[0] === 'bootstrap' && args[2]?.includes('works.egon.tools')) meanwhile = w.written();
  };
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, r.out);
  assert.match(meanwhile, /^egon host install · o-r · 3 to make, \d+ kept\n\n\[1\/3\] ✓ the project's LaunchDaemon\n/);
  assert.equal(stepLines(meanwhile).length, 1);
  // The check stands in its place between the steps, without a counter.
  const lines = r.out.split('\n').filter((l) => /✓/.test(l)).slice(0, 4);
  assert.match(lines[1] ?? '', /^\[2\/3\] ✓ /);
  assert.deepEqual([lines[2], lines[3]], [`  ✓ ${DOCKER} (12 s)`, '[3/3] ✓ the nightly prune of the VM']);
});

test('FR 0047 R1.3, R2.1: nothing to make: no counter; the kept Docker daemon that takes 12 seconds shows with why, and counts as kept', async (t) => {
  const w = await inPlace(t);
  const quick = await w.host('install', '--yes');
  assert.match(quick.out, /^egon host install · o-r · 0 to make, \d+ kept\n\nDaemon\n/, 'R2.2: a quick check has no line');
  w.takes.setup = 12;
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.ok, r.out);
  assert.equal(r.out.split('\n')[0], quick.out.split('\n')[0]);
  assert.ok(r.out.includes(`kept\n\n  ✓ ${DOCKER} (12 s)\n    ${DOCKER_WHY}\n\nDaemon\n`), r.out);
  assert.deepEqual(stepLines(r.out), []);
});

test('FR 0047 R2.3: the core\'s doctor of 72 seconds says so as a step does, before the heading Daemon', async (t) => {
  const w = await inPlace(t);
  w.takes.doctor = 72;
  const r = await w.host('install', '--yes');
  assert.ok(r.out.includes('kept\n\n  egon doctor as _egon_o-r\n  running, 30 s\n  running, 1 min\n  ✓ done, 1 min 12 s\n\nDaemon\n  ✓ works.egon.o-r is loaded'), r.out);
});

test('FR 0047 R2.4, R2.5: on a terminal the check carries the indicator while it runs, and its lines are those of a run without one', async (t) => {
  const w = await inPlace(t);
  w.takes.doctor = 12;
  const during = w.mac.during;
  w.setTerminal(120);
  let looked = 0;
  w.mac.during = (command, args) => {
    if (!command.endsWith('/limactl') || !args.includes('setup')) return during?.(command, args);
    const before = w.written();
    w.tick(0.5);
    assert.equal(w.written(), before, 'nothing after half a second');
    w.tick(1.5);
    assert.match(w.written().slice(before.length), new RegExp(`\\r\\x1b\\[K  ${DOCKER} [^\\s\\w]$`));
    w.tick(10);
    looked += 1;
  };
  assert.equal((await w.host('install', '--yes')).code, EXIT.ok);
  assert.equal(looked, 1);
  const on = w.written();
  w.setTerminal(undefined);
  w.mac.during = during;
  w.takes.setup = 12;
  await w.host('install', '--yes');
  const off = w.written();
  assert.ok(off.includes(`  ✓ ${DOCKER} (12 s)\n    ${DOCKER_WHY}\n  ✓ egon doctor as _egon_o-r (12 s)\n\nDaemon\n`), off);
  assert.deepEqual(screen(on), screen(off));
});

test('FR 0047 R3.1: a kept thing that fails shows with ✗, no later step, then what stopped install', async (t) => {
  const w = await inPlace(t);
  unmake(w, 'works.egon.vm-night');
  w.mac.setupFails = true;
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.failed);
  assert.match(r.out, new RegExp(`· 1 to make, \\d+ kept\\n\\n  ✗ ${DOCKER}\\n    ${DOCKER_WHY}\\n\\ninstall stopped: .*no space left.*\\n\\n── Your turn`));
  assert.deepEqual(stepLines(r.out), []);
});

test('FR 0047 R3.2: the core\'s doctor that finds errors shows with ✗ however quick; from Daemon on all is as before', async (t) => {
  const w = await inPlace(t);
  w.mac.doctorCode = 1;
  const r = await w.host('install', '--yes');
  assert.equal(r.code, EXIT.refused);
  assert.ok(r.out.includes('kept\n\n  ✗ egon doctor as _egon_o-r\n\nDaemon\n  ✗ egon doctor as _egon_o-r found errors; the daemon keeps running as before; install loads nothing\n\negon doctor as _egon_o-r\negon doctor --json as _egon_o-r\n\n── Your turn'), r.out);
});

test('FR 0047: no doctor runs, and no check of it shows, while a secret is missing or a person stopped the daemon', async (t) => {
  const w = await inPlace(t);
  w.takes.doctor = 12;
  await w.host('stop');
  const doctors = () => w.mac.ran('egon').filter((c) => c.args[0] === 'doctor').length;
  const before = doctors();
  assert.match((await w.host('install', '--yes')).out, /kept\n\nDaemon\n  ! works\.egon\.o-r is stopped/);
  rmSync(join(w.p, 'secrets', 'claude-token'));
  assert.match((await w.host('install', '--yes')).out, /kept\n\nSecrets\n/);
  assert.equal(doctors(), before);
});
