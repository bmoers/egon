// install.sh (Boris, 2026-12-05): egon's start on a Mac, through curl | sh. It installs node, gh
// and Claude Code from Homebrew where they are missing, logs gh in, and names the next step.
// Every tool it calls is a stand-in here; nothing reaches Homebrew, GitHub or the network.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { yourTurn } from '../core/text.ts';
import { run } from '../core/wrap/proc.ts';
import { tempDir } from './helpers/ctx.ts';
import { makeRepo } from './helpers/repo.ts';

const SCRIPT = join(loadConfig({}).pluginRoot, 'install.sh');

/** What install.sh leaves to the person, as the core's block "Your turn" puts it. */
function turn(tag: string, pinned: boolean, locked = false): string {
  const steps = [
    ...(pinned ? [] : [{ say: 'Pin egon at the release below in .claude/settings.json, through a pull request; the README shows how: https://github.com/bmoers/egon#installation' }]),
    { say: 'Make egon known to Claude Code there:', copy: [`claude plugin marketplace add bmoers/egon@${tag} --scope project`, 'claude plugin install egon@egon --scope project'] },
    ...(locked ? [{ say: 'Unlock the login keychain: over SSH it stays locked, and egon keeps your secrets there. It asks for your login password; nothing shows while you type:', copy: ['security unlock-keychain'] }] : []),
    {
      say: 'Start Claude Code there and trust the folder:',
      copy: ['claude'],
      then: 'Then type /egon:setup. It goes through the rest with you: the GitHub App (or a key of its own for an app you have), a Claude token, and Telegram for questions on your phone.',
    },
  ];
  return `${yourTurn({ where: "In your own terminal, at the root of a clone of your project's repository from GitHub:", steps }).join('\n')}\n`;
}

/** A PATH of its own: the real tools the script needs, and stand-ins for the rest. */
function machine(t: TestContext, options: { os?: string; node?: boolean; gh?: boolean; claude?: boolean; ghLoggedIn?: boolean; keychain?: number } = {}) {
  const bin = tempDir(t);
  const log = join(tempDir(t), 'calls.log');
  writeFileSync(log, '');
  for (const tool of ['git', 'sed', 'head', 'grep', 'sort', 'tail', 'tr', 'cat', 'chmod']) {
    const real = execFileSync('/bin/sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
    symlinkSync(real, join(bin, tool));
  }
  const fake = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  fake('uname', `echo ${options.os ?? 'Darwin'}`);
  // brew installs what it is asked for as a stand-in next to itself.
  fake('brew', `for a in "$@"; do case "$a" in install|--cask) ;; claude-code) printf '#!/bin/sh\\n' > "${bin}/claude"; chmod +x "${bin}/claude" ;; *) printf '#!/bin/sh\\n' > "${bin}/$a"; chmod +x "${bin}/$a" ;; esac; done`);
  if (options.node !== false) symlinkSync(process.execPath, join(bin, 'node'));
  if (options.gh !== false) fake('gh', `[ "$1 $2" = "auth status" ] && exit ${options.ghLoggedIn === false ? 1 : 0}; exit 0`);
  if (options.claude !== false) fake('claude', '');
  if (options.keychain !== undefined) fake('security', `exit ${options.keychain}`);
  const calls = () => readFileSync(log, 'utf8').split('\n').filter((l) => l !== '' && !l.startsWith('uname'));
  return { bin, calls, env: { PATH: bin, HOME: tempDir(t) } };
}

/** A bare repository with release tags, in place of github.com/bmoers/egon. */
async function releases(t: TestContext, tags: readonly string[]): Promise<string> {
  const repo = await makeRepo(t);
  for (const tag of tags) await repo.git.out(['tag', tag], { cwd: repo.work });
  await repo.git.out(['push', '--quiet', 'origin', '--tags'], { cwd: repo.work });
  return repo.origin;
}

test('install.sh: with everything there, it installs nothing and names the release the repository pins', async (t) => {
  const m = machine(t);
  const repo = await makeRepo(t);
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'settings.json'), '{ "extraKnownMarketplaces": { "egon": { "source": { "source": "github", "repo": "bmoers/egon", "ref": "v0.9.9" } } } }\n');
  const r = await run('/bin/sh', [SCRIPT], { cwd: repo.work, env: m.env });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(m.calls().filter((c) => c.startsWith('brew')), []);
  // What is left stands apart, last, as egon's own commands print it; the pin is there already.
  assert.ok(r.stdout.endsWith(`Homebrew, node, gh and Claude Code are there, and gh is logged in.\n${turn('v0.9.9', true)}`), r.stdout);
});

test('install.sh: what is missing comes from Homebrew; outside a pinning repository, the newest release and the pin first', async (t) => {
  const m = machine(t, { gh: false, claude: false });
  const tags = await releases(t, ['v0.1.9', 'v0.1.10', 'v0.2.0-rc.1', 'latest']);
  const r = await run('/bin/sh', [SCRIPT], { cwd: tempDir(t), env: { ...m.env, EGON_RELEASES: tags } });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(m.calls().filter((c) => c.startsWith('brew')), ['brew install gh', 'brew install --cask claude-code']);
  assert.ok(existsSync(join(m.bin, 'gh')) && existsSync(join(m.bin, 'claude')));
  assert.ok(r.stdout.endsWith(turn('v0.1.10', false)), r.stdout);
});

test('install.sh: an old node or none is installed; gh without a login is logged in', async (t) => {
  const m = machine(t, { node: false, ghLoggedIn: false });
  const tags = await releases(t, ['v0.1.0']);
  const r = await run('/bin/sh', [SCRIPT], { cwd: tempDir(t), env: { ...m.env, EGON_RELEASES: tags } });
  assert.equal(r.code, 0, r.stderr);
  const calls = m.calls();
  assert.ok(calls.includes('brew install node'), calls.join('\n'));
  assert.ok(calls.includes('gh auth login --hostname github.com'), calls.join('\n'));
});

test('install.sh: not on macOS it stops at once and changes nothing', async (t) => {
  const m = machine(t, { os: 'Linux', gh: false });
  const r = await run('/bin/sh', [SCRIPT], { cwd: tempDir(t), env: m.env });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /egon runs on macOS/);
  assert.deepEqual(m.calls(), []);
});

test('install.sh: plain POSIX sh, so curl | sh runs it anywhere a Mac has sh', () => {
  const text = readFileSync(SCRIPT, 'utf8');
  assert.match(text, /^#!\/bin\/sh\n/);
  assert.match(text, /curl -fsSL https:\/\/raw\.githubusercontent\.com\/bmoers\/egon\/main\/install\.sh \| sh/);
  // A download cut off midway runs nothing: the work is one function, called on the last line.
  assert.match(text, /\nmain\(\) \{\n[\s\S]*\n\}\n\nmain "\$@"\n$/);
  assert.ok(dirname(SCRIPT) === loadConfig({}).pluginRoot);
});

test('install.sh: over SSH, a locked login keychain is unlocked before Claude Code starts; an open one is left alone', async (t) => {
  const settings = '{ "extraKnownMarketplaces": { "egon": { "source": { "source": "github", "repo": "bmoers/egon", "ref": "v0.9.9" } } } }\n';
  for (const [code, locked] of [[36, true], [0, false], [50, false]] as const) {
    const m = machine(t, { keychain: code });
    const repo = await makeRepo(t);
    mkdirSync(join(repo.work, '.claude'), { recursive: true });
    writeFileSync(join(repo.work, '.claude', 'settings.json'), settings);
    const r = await run('/bin/sh', [SCRIPT], { cwd: repo.work, env: m.env });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.endsWith(turn('v0.9.9', true, locked)), `exit ${code}:\n${r.stdout}`);
    assert.deepEqual(m.calls().filter((c) => c.startsWith('security')), ['security show-keychain-info'], 'read only');
  }
});
