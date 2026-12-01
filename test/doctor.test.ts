import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { codeownersGaps, doctor, formatChecks, type Check } from '../core/doctor.ts';
import { GitHub } from '../core/github/client.ts';
import type { Fetch } from '../core/wrap/http.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import { fakeRunner, result, tempDir, testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';

const LOCAL_OK = '---\nclaude_token: keychain\nclaude_token_created: 2026-12-01\nchannels:\n  local:\n    notify: "off"\n---\n';

async function setup(t: TestContext, options: { local?: string; profile?: string; files?: Record<string, string>; exclude?: boolean; token?: string; http?: Fetch } = {}) {
  const repo = await makeRepo(t);
  repo.write({
    '.claude/egon.md': options.profile ?? profileText('commands:\n  verify: "true"'),
    '.github/CODEOWNERS': '.claude/ @bo\nCLAUDE.md @bo\nAGENTS.md @bo\n.mcp.json @bo\n',
    ...options.files,
  });
  await repo.commit('docs: profile');
  await repo.push();
  if (options.exclude !== false) appendFileSync(join(repo.work, '.git', 'info', 'exclude'), '.egon/\n.claude/egon.local.md\n');
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), options.local ?? LOCAL_OK);
  const fake = new FakeGitHub(repo.origin, repo.env);
  fake.protection = { protected: true, requiredChecks: ['test'] };
  const gh = fakeRunner(async (call) => {
    if (call.args[0] === '--version') return result('gh version 2.106.0\n');
    if (call.args[0] === 'auth') return result('');
    return fake.runner(call.command, call.args, call.options);
  });
  const claude = fakeRunner(async () => result('2.1.333 (Claude Code)\n'));
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris' }, gh: gh.runner, claude: claude.runner, ...(options.http ? { http: options.http } : {}) });
  const keychain = new Keychain({}, fakeRunner(async () => (options.token === '' ? result('', 44) : result('sk-ant-oat01-x\n'))).runner);
  const userSettings = join(tempDir(t), 'settings.json');
  writeFileSync(userSettings, '{}');
  const github = async () => new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined);
  const rules = (list: { type: string; parameters?: unknown }[]) => {
    fake.rules = list;
  };
  return { repo, ctx, keychain, userSettings, connect: github, rules };
}

const find = (checks: readonly Check[], area: string) => checks.filter((c) => c.area === area);

test('a sound setup: no errors; the missing pin is a warning with its fix', async (t) => {
  const s = await setup(t);
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.deepEqual(checks.filter((c) => c.level === 'error'), []);
  assert.match(find(checks, 'claude token')[0]?.detail ?? '', /in the Keychain \(not shown\), valid until 2027-12-01/);
  assert.match(find(checks, 'gh')[0]?.detail ?? '', /logged in/);
  assert.equal(find(checks, 'notifications')[0]?.detail, 'off, and the bell');
  assert.equal(find(checks, 'base protection')[0]?.level, 'ok');
  assert.equal(find(checks, 'plugin')[0]?.level, 'warn');
  assert.ok(!JSON.stringify(checks).includes('sk-ant'), 'the token is never shown');
  assert.match(formatChecks(checks), /0 error\(s\), 1 warning\(s\)$/);
});

test('no token, no channel, nothing excluded: an error and warnings, each with its fix', async (t) => {
  const s = await setup(t, { local: '---\noperation: attended\n---\n', exclude: false });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  const token = find(checks, 'claude token')[0];
  assert.equal(token?.level, 'error');
  assert.match(token?.fix ?? '', /claude setup-token.*security add-generic-password -U -a "\$USER" -s egon-claude-token -w/);
  assert.equal(find(checks, 'channels')[0]?.level, 'warn');
  const exclude = find(checks, 'git exclude')[0];
  assert.equal(exclude?.level, 'warn');
  assert.match(exclude?.fix ?? '', /printf '%s\\n' '\.egon\/' '\.claude\/egon\.local\.md' >> .*info\/exclude/);
});

test('a token named but not in the Keychain is an error', async (t) => {
  const s = await setup(t, { token: '' });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.match(find(checks, 'claude token')[0]?.detail ?? '', /the Keychain has no item egon-claude-token for boris/);
});

test('a user-scope install, an apiKeyHelper and a wrong pin are errors', async (t) => {
  const pin = JSON.stringify({ extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'bmoers/egon', ref: 'v0.0.9' } } }, enabledPlugins: { 'egon@egon': true } });
  const s = await setup(t, { files: { '.claude/settings.json': pin } });
  writeFileSync(s.userSettings, JSON.stringify({ enabledPlugins: { 'egon@egon': true } }));
  writeFileSync(join(s.repo.work, '.claude', 'settings.json'), JSON.stringify({ apiKeyHelper: '/bin/key' }));
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  const plugin = find(checks, 'plugin');
  assert.deepEqual(plugin.map((c) => c.level), ['error', 'error']);
  assert.match(plugin[0]?.detail ?? '', /pinned: v0\.0\.9/);
  assert.match(plugin[1]?.detail ?? '', /enabled in the user scope/);
  assert.match(find(checks, 'api key helper')[0]?.detail ?? '', /apiKeyHelper in \.claude\/settings\.json in the checkout/);
});

test('the pin of this version is fine', async (t) => {
  const { version } = JSON.parse(readFileSync(join(loadConfig({}).pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')) as { version: string };
  const pin = JSON.stringify({ extraKnownMarketplaces: { egon: { source: { source: 'github', repo: 'bmoers/egon', ref: `v${version}` } } } });
  const s = await setup(t, { files: { '.claude/settings.json': pin } });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.equal(find(checks, 'plugin')[0]?.level, 'ok');
});

test('autonomous needs a channel besides the terminal, and is not built yet', async (t) => {
  const s = await setup(t, { local: '---\noperation: autonomous\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n' });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.equal(find(checks, 'identity')[0]?.level, 'error');
  assert.match(find(checks, 'channels').find((c) => c.level === 'error')?.detail ?? '', /needs at least one channel besides the terminal/);
});

test('codeowners: the agent configuration at any depth; a rule at the root only does not cover', () => {
  assert.deepEqual(codeownersGaps(''), ['.claude/', 'CLAUDE.md', 'AGENTS.md', '.mcp.json']);
  assert.deepEqual(codeownersGaps('.claude/ @bo\nCLAUDE.md @bo\n**/AGENTS.md @bo\n.mcp.json @bo # mine\n'), []);
  assert.deepEqual(codeownersGaps('/.claude/ @bo\n**/.claude/** @bo'), ['CLAUDE.md', 'AGENTS.md', '.mcp.json']);
  assert.deepEqual(codeownersGaps('/.claude/ @bo'), ['.claude/', 'CLAUDE.md', 'AGENTS.md', '.mcp.json']);
  assert.deepEqual(codeownersGaps('CLAUDE.md\n'), ['.claude/', 'CLAUDE.md', 'AGENTS.md', '.mcp.json'], 'a rule without an owner covers nothing');
});

test('telegram: the bot of the token, no webhook; a wrong bot and a webhook are errors; the token is never shown', async (t) => {
  const answers = { username: 'sandbox_bot', url: '' };
  const urls: string[] = [];
  const http: Fetch = async (url) => {
    urls.push(url);
    const method = url.split('/').pop();
    const result = method === 'getMe' ? { id: 1, is_bot: true, username: answers.username } : { url: answers.url };
    return { status: 200, text: async () => JSON.stringify({ ok: true, result }) };
  };
  const local = LOCAL_OK.replace('channels:\n', 'channels:\n  telegram:\n    user_id: "4242"\n    bot: sandbox_bot\n');
  const s = await setup(t, { local, http });
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect, repoName: { owner: 'o', name: 'r' } };
  const ok = find(await doctor(s.ctx, opts), 'telegram');
  assert.deepEqual(ok.map((c) => c.level), ['ok']);
  assert.match(ok[0]?.detail ?? '', /bot @sandbox_bot \(token in the Keychain, not shown\); answers only from user 4242/);
  assert.ok(urls.every((u) => u.startsWith('https://api.telegram.org/bot')));

  answers.username = 'other_bot';
  answers.url = 'https://example.test/hook';
  const bad = find(await doctor(s.ctx, opts), 'telegram');
  assert.deepEqual(bad.map((c) => c.level), ['error', 'error']);
  assert.match(bad[0]?.detail ?? '', /the token belongs to @other_bot, not to @sandbox_bot/);
  assert.match(bad[1]?.detail ?? '', /webhook/);
  assert.ok(!JSON.stringify(bad).includes('sk-ant'));
});

test('telegram: no token in the Keychain is an error with the command to store it', async (t) => {
  const local = LOCAL_OK.replace('channels:\n', 'channels:\n  telegram:\n    user_id: "4242"\n');
  const s = await setup(t, { local });
  const keychain = new Keychain({}, fakeRunner(async (call) => (call.args.includes('egon-telegram-token') ? result('', 44) : result('sk-ant-oat01-x\n'))).runner);
  const checks = await doctor(s.ctx, { keychain, userSettings: s.userSettings, connect: s.connect, repoName: { owner: 'o', name: 'r' } });
  const telegram = find(checks, 'telegram')[0];
  assert.equal(telegram?.level, 'error');
  assert.equal(telegram?.fix, 'security add-generic-password -U -a o/r -s egon-telegram-token -w');
});

test('base protection: a code owner review that survives a push is an error; dismissed on push is fine', async (t) => {
  const s = await setup(t);
  const opts = { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect };
  s.rules([{ type: 'pull_request', parameters: { require_code_owner_review: true, dismiss_stale_reviews_on_push: false } }]);
  const bad = find(await doctor(s.ctx, opts), 'base protection');
  assert.ok(bad.some((c) => c.level === 'error' && /keeps approvals after a push/.test(c.detail) && /dismiss_stale_reviews_on_push: true/.test(c.fix ?? '')));
  s.rules([{ type: 'pull_request', parameters: { require_code_owner_review: true, dismiss_stale_reviews_on_push: true } }]);
  assert.deepEqual(find(await doctor(s.ctx, opts), 'base protection').map((c) => c.level), ['ok']);
});

test('notifications: osascript chosen on purpose is no warning', async (t) => {
  const s = await setup(t, { local: '---\nclaude_token: keychain\nclaude_token_created: 2026-12-01\nchannels:\n  local:\n    notify: osascript\n---\n' });
  const checks = await doctor(s.ctx, { keychain: s.keychain, userSettings: s.userSettings, connect: s.connect });
  assert.deepEqual(find(checks, 'notifications').map((c) => [c.level, c.detail, c.fix]), [['ok', 'osascript, and the bell', undefined]]);
});
