import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main, type Command } from '../core/cli.ts';
import { appKeyCommand } from '../core/commands/app-key.ts';
import { doctor } from '../core/doctor.ts';
import { EXIT, UsageError } from '../core/errors.ts';
import { appFormUrl, appJwt, ForeignApp, GitHubApp, keyFingerprint, missingPermissions, privateKey, readAppKey } from '../core/github/app.ts';
import { GitHub } from '../core/github/client.ts';
import { botLogin, clientFor } from '../core/github/identity.ts';
import { parseLocal } from '../core/local.ts';
import { parseProfile } from '../core/profile.ts';
import { KEYCHAIN } from '../core/secret.ts';
import { Git } from '../core/wrap/git.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import type { Fetch } from '../core/wrap/http.ts';
import { run as realRun } from '../core/wrap/proc.ts';
import { fakeRunner, result, tempDir, testCtx, type Call, type TestCtxOptions } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { profileText } from './helpers/fr.ts';
import { secretFile, secretsDir } from './helpers/secret.ts';
import { makeRepo } from './helpers/repo.ts';

const { privateKey: KEY, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = KEY.export({ type: 'pkcs1', format: 'pem' }).toString();
const NOW = new Date('2026-12-01T09:00:00Z');

/** A Keychain in memory, behind the `security` commands the core runs. */
function memoryKeychain() {
  const store = new Map<string, string>();
  const { runner, calls } = fakeRunner(async (call) => {
    if (call.args[0] === '-i') {
      const m = /^add-generic-password -U -a (\S+) -s (\S+) -w (\S+)\n$/.exec(call.options.input?.toString() ?? '');
      if (!m) return result('', 1, 'bad command');
      store.set(`${m[2]}/${m[1]}`, m[3] ?? '');
      return result('');
    }
    const account = call.args[call.args.indexOf('-a') + 1];
    const service = call.args[call.args.indexOf('-s') + 1];
    const value = store.get(`${service}/${account}`);
    return value === undefined ? result('', 44) : result(`${value}\n`);
  });
  return { keychain: new Keychain({}, runner), calls, store };
}

/** GitHub's three JWT calls and the CI probe, with what came in. */
function fakeApi(options: { installed?: boolean; owner?: Record<string, string>; app?: number; permissions?: Record<string, string> } = {}) {
  const seen: { method: string; url: string; auth: string; body?: string }[] = [];
  let tokens = 0;
  const http: Fetch = async (url, init) => {
    seen.push({ method: init.method, url, auth: init.headers['Authorization'] ?? '', ...(init.body ? { body: init.body } : {}) });
    const path = url.replace('https://api.github.com/', '');
    const answer = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) });
    if (path === 'app') return options.app ? answer(options.app, {}) : answer(200, { id: 42, slug: 'bmoers-egon', name: 'bmoers egon', owner: options.owner ?? { login: 'O', type: 'User' } });
    if (/^repos\/o\/r\/installation$/.test(path)) return options.installed === false ? answer(404, { message: 'Not Found' }) : answer(200, { id: 7 });
    if (path === 'app/installations/7/access_tokens') {
      tokens += 1;
      return answer(201, {
        token: `ghs_token${tokens}`,
        expires_at: new Date(NOW.getTime() + 3_600_000).toISOString(),
        permissions: options.permissions ?? { contents: 'write', pull_requests: 'write', workflows: 'write', checks: 'read', statuses: 'read', metadata: 'read', actions: 'read' },
      });
    }
    return answer(404, {});
  };
  return { http, seen, tokenCount: () => tokens };
}

test('JWT: RS256 signed by the key, issued a minute back, valid nine minutes, issuer the App ID', () => {
  const jwt = appJwt('42', privateKey(PEM), NOW);
  const [head = '', body = '', sig = ''] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' });
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
  assert.deepEqual(claims, { iat: NOW.getTime() / 1000 - 60, exp: NOW.getTime() / 1000 + 540, iss: '42' });
  assert.ok(verify('RSA-SHA256', Buffer.from(`${head}.${body}`), publicKey, Buffer.from(sig, 'base64url')));
  assert.throws(() => privateKey('not a key'), UsageError);
  const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  assert.throws(() => privateKey(ec), /a ec key, not RSA/);
});

test('the app: info, installation, a token reused until five minutes before its end; Bearer with the JWT', async () => {
  const api = fakeApi();
  const ctx = testCtx({ http: api.http, now: NOW });
  const app = new GitHubApp(ctx, '42', async () => privateKey(PEM));
  assert.deepEqual(await app.info(), { id: 42, slug: 'bmoers-egon', name: 'bmoers egon', owner: 'O' });
  const t1 = await app.token({ owner: 'o', name: 'r' });
  assert.equal(t1.token, 'ghs_token1');
  assert.equal((await app.token({ owner: 'o', name: 'r' })).token, 'ghs_token1', 'reused');
  assert.equal(api.tokenCount(), 1);
  assert.ok(api.seen.every((s) => /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(s.auth)), 'the JWT as Bearer');
  assert.ok(api.seen.every((s) => !s.auth.includes('PRIVATE KEY')));
  assert.equal(api.seen.at(-1)?.body, '{"repositories":["r"]}', 'the token holds for this repository only');

  const late = testCtx({ http: api.http, now: new Date(NOW.getTime() + 56 * 60_000) });
  const again = new GitHubApp(late, '42', async () => privateKey(PEM));
  await again.token({ owner: 'o', name: 'r' });
  assert.deepEqual(missingPermissions({ contents: 'read', metadata: 'read', checks: 'write' }), ['contents: write', 'pull_requests: write', 'workflows: write', 'statuses: read']);
  // FR 0015 R7.1, R7.2: Deployments: read only with the stage remote.
  const full = { contents: 'write', pull_requests: 'write', workflows: 'write', checks: 'read', statuses: 'read', metadata: 'read' };
  assert.deepEqual(missingPermissions(full), [], 'without remote, no error for it');
  assert.deepEqual(missingPermissions(full, true), ['deployments: read']);
  assert.deepEqual(missingPermissions({ ...full, deployments: 'read' }, true), []);

  const none = new GitHubApp(testCtx({ http: fakeApi({ installed: false }).http, now: NOW }), '42', async () => privateKey(PEM));
  // Installing it is the person's turn, set apart after the line; then the same command again (2026-12-06).
  await assert.rejects(none.token({ owner: 'o', name: 'r' }), (e: unknown) => {
    assert.ok(e instanceof UsageError);
    assert.equal(e.message, 'GitHub App 42 is not installed on o/r');
    assert.match(e.turn?.steps[0]?.say ?? '', /^On the app's page on GitHub: Install App, then install it on o\/r\.$/);
    assert.equal(e.turn?.again, true);
    return true;
  });

  // An app of another account: GitHub installs a private app only on its owner's account, so no
  // "Install App" (2026-12-14: a person's app offered to an organization's repository).
  const foreign = new GitHubApp(testCtx({ http: fakeApi({ installed: false, owner: { login: 'bmoers', type: 'User' } }).http, now: NOW }), '42', async () => privateKey(PEM));
  await assert.rejects(foreign.token({ owner: 'o', name: 'r' }), (e: unknown) => {
    assert.ok(e instanceof ForeignApp);
    assert.equal(e.message, 'GitHub App 42 belongs to bmoers, not to o');
    assert.match(e.turn?.steps[0]?.say ?? '', /only on the account that owns it.*Register an app that belongs to o.*Only a public app can be installed on o as it is\.$/);
    assert.doesNotMatch(e.turn?.steps[0]?.say ?? '', /Install App/);
    return true;
  });
  // An enterprise's app may be installed on its organizations; GET /app failing now hides nothing:
  // both stay "not installed".
  for (const api of [fakeApi({ installed: false, owner: { slug: 'acme-ent', name: 'Acme' } }), fakeApi({ installed: false, app: 502 })]) {
    const plain = new GitHubApp(testCtx({ http: api.http, now: NOW }), '42', async () => privateKey(PEM));
    await assert.rejects(plain.token({ owner: 'o', name: 'r' }), (e: unknown) => {
      assert.ok(e instanceof UsageError && !(e instanceof ForeignApp));
      assert.equal(e.message, 'GitHub App 42 is not installed on o/r');
      return true;
    });
  }
  assert.equal((await new GitHubApp(testCtx({ http: fakeApi({ owner: { slug: 'acme-ent' } }).http, now: NOW }), '42', async () => privateKey(PEM)).info()).owner, undefined);
});

test('no key of the app in the Keychain: the line names what is missing, the turn the command that imports it (2026-12-06)', async () => {
  await assert.rejects(readAppKey(memoryKeychain().keychain, { id: '42', key: KEYCHAIN }), (e: unknown) => {
    assert.ok(e instanceof UsageError);
    assert.equal(e.message, 'the Keychain has no key of GitHub App 42 (egon-github-app-key)');
    assert.equal(e.turn?.where, 'In your own terminal:');
    assert.deepEqual(e.turn?.steps[0]?.copy, ['egon app-key import <file>']);
    return true;
  });
});

test('keychain write: the value on stdin of security -i, never as an argument', async () => {
  const kc = memoryKeychain();
  await kc.keychain.write('egon-github-app-key', '42', 'QUJD');
  assert.deepEqual(kc.calls[0]?.args, ['-i']);
  assert.equal(kc.calls[0]?.options.input, 'add-generic-password -U -a 42 -s egon-github-app-key -w QUJD\n');
  assert.equal(await kc.keychain.read('egon-github-app-key', '42'), 'QUJD');
  await assert.rejects(kc.keychain.write('s', 'a', 'not base64 "quoted"'), /keychain: only plain values/);
});

async function repoWith(t: TestContext, local: string) {
  const repo = await makeRepo(t);
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), local);
  return repo;
}

test('app-key import: stored base64 through stdin, proven with GET /app, the file deleted only on request', async (t) => {
  const repo = await repoWith(t, '---\napp_id: "42"\napp_key: keychain\n---\n');
  const file = join(tempDir(t), 'key.pem');
  writeFileSync(file, PEM);
  const kc = memoryKeychain();
  const api = fakeApi();
  const asked: string[] = [];
  const command = appKeyCommand(async (q) => (asked.push(q), false), () => kc.keychain);
  const ctx = testCtx({ cwd: repo.work, env: repo.env, http: api.http, now: NOW });
  assert.equal(await main(['app-key', 'import', file], ctx, [command]), EXIT.ok);
  assert.match(ctx.captured.stdout.join('\n'), /stored the key of GitHub App bmoers egon \(bmoers-egon, ID 42\) in the Keychain/);
  assert.equal(kc.store.get('egon-github-app-key/42'), Buffer.from(PEM).toString('base64'));
  assert.deepEqual(asked, [`Delete ${file} now?`]);
  assert.ok(existsSync(file), 'kept: the person said no');
  const noKey = (calls: readonly Call[]) => calls.every((c) => !c.args.join(' ').includes('PRIVATE KEY') && !c.args.join(' ').includes(Buffer.from(PEM).toString('base64').slice(0, 40)));
  assert.ok(noKey(kc.calls), 'the key is in no argument');

  assert.equal(await main(['app-key', 'import', file, '--delete'], ctx, [command]), EXIT.ok);
  assert.equal(existsSync(file), false);

  writeFileSync(file, 'nonsense');
  assert.equal(await main(['app-key', 'import', file], ctx, [command]), EXIT.usage);
  const inside = testCtx({ cwd: repo.work, env: { ...repo.env, EGON_SESSION: 'build' } });
  assert.equal(await main(['app-key', 'import', file], inside, [command]), EXIT.refused);
});

test('identity app: the installation token goes to gh as GH_TOKEN; without app settings no start', async (t) => {
  const repo = await makeRepo(t);
  const fake = new FakeGitHub(repo.origin, repo.env);
  const api = fakeApi();
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner, http: api.http, now: NOW });
  const profile = parseProfile(profileText('identity: app'));
  const local = parseLocal('---\napp_id: "42"\napp_key: keychain\n---\n');
  const kc = memoryKeychain();
  await kc.keychain.write('egon-github-app-key', '42', Buffer.from(PEM).toString('base64'));
  // The client reads the key from the machine's Keychain, at its first call; here through the in-memory one.
  assert.ok(clientFor(ctx, profile, local, { owner: 'o', name: 'r' }) instanceof GitHub);
  const app = new GitHubApp(ctx, '42', async () => privateKey(PEM));
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => (await app.token({ owner: 'o', name: 'r' })).token);
  await gh.request('GET', gh.path('branches/main'));
  assert.equal(fake.calls.at(-1)?.token, 'ghs_token1');
  assert.ok(!fake.calls.some((c) => c.args.join(' ').includes('ghs_')), 'the token is in no argument of gh');
  assert.throws(
    () => clientFor(ctx, profile, parseLocal('---\n---\n'), { owner: 'o', name: 'r' }),
    (e: unknown) =>
      e instanceof UsageError &&
      e.message === 'identity: app needs app_id and app_key in .claude/egon.local.md' &&
      /\(keychain or file:<absolute path>\)/.test(e.turn?.steps[0]?.say ?? '') &&
      e.turn?.steps[0]?.copy?.join('\n') === 'app_id: "<ID>"\napp_key: keychain',
  );
  // Autonomous, the app is the only identity, with identity: user as well (ADR-006 §2.3).
  assert.throws(() => clientFor(ctx, parseProfile(profileText('')), parseLocal('---\noperation: autonomous\n---\n'), { owner: 'o', name: 'r' }), /identity: app needs app_id and app_key/);
  const person = clientFor(ctx, parseProfile(profileText('')), parseLocal('---\n---\n'), { owner: 'o', name: 'r' });
  await person.request('GET', person.path('branches/main'));
  assert.equal(fake.calls.at(-1)?.token, undefined, 'identity user: the gh login');
});

test('autonomous: git reaches origin with the app\'s token from the first call, before the profile; attended, in a session or outside a repository, gh\'s own login', async (t) => {
  const key = secretFile(secretsDir(t), 'app.pem', PEM);
  const repo = await repoWith(t, `---\noperation: autonomous\napp_id: "42"\napp_key: file:${key}\n---\n`);
  await repo.git.out(['remote', 'set-url', 'origin', 'https://github.com/o/r.git'], { cwd: repo.work });
  // What reaches GitHub is only recorded; everything else is real git.
  const probe = (cwd: string, extra: Partial<TestCtxOptions> = {}) => {
    const { runner, calls } = fakeRunner(async (call) => (['ls-remote', 'fetch'].includes(call.args[0] ?? '') ? result('') : realRun(call.command, call.args, call.options)));
    const api = fakeApi();
    const ctx = testCtx({ cwd, env: repo.env, http: api.http, now: NOW, ...extra });
    Object.assign(ctx, { git: new Git('git', ctx.config.env, runner) });
    const command: Command = {
      name: 'probe',
      summary: '',
      usage: 'probe',
      writes: false,
      async run(c) {
        await c.git.run(['ls-remote', '--symref', 'origin', 'HEAD'], { cwd });
        await c.git.run(['status', '--porcelain'], { cwd });
        await c.git.run(['fetch', 'origin'], { cwd, env: { GH_TOKEN: 'ghs_caller' } });
        await c.git.run(['fetch', 'origin'], { cwd });
        return EXIT.ok;
      },
    };
    return { ctx, calls, api, go: () => main(['probe'], ctx, [command]) };
  };
  const token = (calls: readonly Call[], sub: string) => calls.filter((c) => c.args[0] === sub).map((c) => c.options.env?.['GH_TOKEN']);

  const auto = probe(repo.work);
  assert.equal(await auto.go(), EXIT.ok, auto.ctx.captured.stderr.join('\n'));
  assert.deepEqual(token(auto.calls, 'ls-remote'), ['ghs_token1']);
  assert.deepEqual(token(auto.calls, 'status'), [undefined]);
  assert.deepEqual(token(auto.calls, 'fetch'), ['ghs_caller', 'ghs_token1']);
  assert.equal(auto.api.tokenCount(), 1, 'one token, reused');
  assert.ok(!auto.calls.some((c) => c.args.join(' ').includes('ghs_')), 'the token is in no argument of git');

  // The default http of testCtx fails on any call: none of these asks the app.
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\noperation: attended\n---\n');
  const attended = probe(repo.work, { http: undefined });
  assert.equal(await attended.go(), EXIT.ok, attended.ctx.captured.stderr.join('\n'));
  assert.deepEqual(token(attended.calls, 'ls-remote'), [undefined]);
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), `---\noperation: autonomous\napp_id: "42"\napp_key: file:${key}\n---\n`);
  const session = probe(repo.work, { http: undefined, env: { ...repo.env, EGON_SESSION: 'build' } });
  assert.equal(await session.go(), EXIT.ok, session.ctx.captured.stderr.join('\n'));
  assert.deepEqual(token(session.calls, 'ls-remote'), [undefined]);
  const outside = probe(tempDir(t), { http: undefined });
  await outside.go();
  assert.deepEqual(token(outside.calls, 'ls-remote'), [undefined]);
  // Settings that do not parse are the command's to report, not every git call's.
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\noperation: sometimes\n---\n');
  const broken = probe(repo.work, { http: undefined });
  assert.equal(await broken.go(), EXIT.ok, broken.ctx.captured.stderr.join('\n'));
  assert.deepEqual(token(broken.calls, 'ls-remote'), [undefined]);
});

test('doctor with identity app: the app, its installation and the token permissions', async (t) => {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText('identity: app\nmerge: manual'), '.github/CODEOWNERS': '.claude/ @o\nCLAUDE.md @o\nAGENTS.md @o\n.mcp.json @o\n' });
  await repo.commit('docs: profile');
  await repo.push();
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\napp_id: "42"\napp_key: keychain\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n');
  const kc = memoryKeychain();
  await kc.keychain.write('egon-github-app-key', '42', Buffer.from(PEM).toString('base64'));
  await kc.keychain.write('egon-claude-token', 'boris', 'c2stYW50');
  const api = fakeApi({ permissions: { contents: 'write', pull_requests: 'write', workflows: 'write', checks: 'read', statuses: 'read', metadata: 'read' } });
  const gh = fakeRunner(async (call) => (call.args[0] === '--version' ? result('gh version 2\n') : result('')));
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris' }, gh: gh.runner, claude: fakeRunner(async () => result('2.1.333\n')).runner, http: api.http, now: NOW });
  const checks = (await doctor(ctx, { keychain: kc.keychain, userSettings: join(tempDir(t), 'none.json'), repoName: { owner: 'o', name: 'r' } })).filter((c) => c.area === 'github app');
  // CI logs are read in an area of their own, through gh as the run reads them ('ci logs').
  assert.deepEqual(checks.map((c) => c.level), ['ok', 'ok']);
  assert.match(checks[0]?.detail ?? '', /bmoers egon \(bmoers-egon, ID 42\); the key in the Keychain has the fingerprint SHA256:[A-Za-z0-9+/]{43}=; compare it on the app's page/);
  assert.ok(checks[0]?.detail.includes(keyFingerprint(privateKey(PEM))));
  assert.ok(!JSON.stringify(checks).includes('PRIVATE KEY'), 'nothing of the private key');
  assert.match(checks[1]?.detail ?? '', /installed on o\/r; token with contents: write/);
  assert.ok(!JSON.stringify(checks).includes('ghs_'), 'the token is never shown');
});

test('the app key in a file: the PEM read there and named by doctor, the Keychain not asked', async (t) => {
  const path = secretFile(secretsDir(t), 'app.pem', PEM);
  const kc = memoryKeychain();
  assert.equal(keyFingerprint(await readAppKey(kc.keychain, { id: '42', key: { kind: 'file', path } })), keyFingerprint(privateKey(PEM)));

  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText('identity: app\nmerge: manual'), '.github/CODEOWNERS': '.claude/ @o\nCLAUDE.md @o\nAGENTS.md @o\n.mcp.json @o\n' });
  await repo.commit('docs: profile');
  await repo.push();
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), `---\napp_id: "42"\napp_key: file:${path}\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n`);
  await kc.keychain.write('egon-claude-token', 'boris', 'c2stYW50');
  const gh = fakeRunner(async (call) => (call.args[0] === '--version' ? result('gh version 2\n') : result('')));
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris' }, gh: gh.runner, claude: fakeRunner(async () => result('2.1.333\n')).runner, http: fakeApi().http, now: NOW });
  const checks = (await doctor(ctx, { keychain: kc.keychain, userSettings: join(tempDir(t), 'none.json'), repoName: { owner: 'o', name: 'r' } })).filter((c) => c.area === 'github app');
  assert.equal(checks[0]?.level, 'ok');
  assert.ok(checks[0]?.detail.includes(`the key in ${path} has the fingerprint ${keyFingerprint(privateKey(PEM))}`), checks[0]?.detail);
  assert.ok(!kc.calls.some((c) => c.args.includes('egon-github-app-key')), 'the Keychain is not asked for the key');
});

test('app-key import refuses when app_key names a file: the key goes there, not into the Keychain', async (t) => {
  const path = secretFile(secretsDir(t), 'app.pem', PEM);
  const repo = await repoWith(t, `---\napp_id: "42"\napp_key: file:${path}\n---\n`);
  const file = join(tempDir(t), 'key.pem');
  writeFileSync(file, PEM);
  const kc = memoryKeychain();
  const ctx = testCtx({ cwd: repo.work, env: repo.env, http: fakeApi().http, now: NOW });
  assert.equal(await main(['app-key', 'import', file], ctx, [appKeyCommand(async () => false, () => kc.keychain)]), EXIT.usage);
  assert.ok(ctx.captured.stderr.join('\n').includes(`app_key names the file ${path}`), ctx.captured.stderr.join('\n'));
  assert.deepEqual(kc.calls, [], 'nothing went into the Keychain');
  assert.ok(existsSync(file));
});

test('the key fingerprint is the one GitHub documents: openssl rsa -pubout -outform DER | openssl sha256 -binary | openssl base64', (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'key.pem');
  writeFileSync(file, PEM);
  const openssl = spawnSync('/bin/sh', ['-c', `openssl rsa -in "${file}" -pubout -outform DER 2>/dev/null | openssl sha256 -binary | openssl base64`], { encoding: 'utf8' });
  if (openssl.status !== 0 || openssl.stdout.trim() === '') {
    t.skip('openssl not available');
    return;
  }
  assert.equal(keyFingerprint(privateKey(PEM)), `SHA256:${openssl.stdout.trim()}`);
});

test('the app form: under the organization when it owns the repository, else under the person', () => {
  const user = appFormUrl({ owner: 'bmoers', name: 'egon-sandbox' }, 'User', 'bmoers-egon');
  assert.match(user, /^https:\/\/github\.com\/settings\/apps\/new\?name=bmoers-egon&url=https%3A%2F%2Fgithub\.com%2Fbmoers%2Fegon-sandbox&public=false&webhook_active=false&/);
  const org = appFormUrl({ owner: 'acme', name: 'shop' }, 'Organization', 'acme-egon');
  assert.match(org, /^https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?name=acme-egon&/);
  for (const url of [user, org]) {
    const params = new URL(url).searchParams;
    assert.deepEqual(
      ['contents', 'pull_requests', 'workflows', 'checks', 'statuses', 'metadata', 'actions'].map((p) => params.get(p)),
      ['write', 'write', 'write', 'read', 'read', 'read', 'read'],
    );
  }
});

test('doctor without app settings: the form under the organization or the person who owns the repository', async (t) => {
  for (const type of ['Organization', 'User'] as const) {
    const repo = await makeRepo(t);
    repo.write({ '.claude/egon.md': profileText('identity: app\nmerge: manual'), '.github/CODEOWNERS': '.claude/ @o\nCLAUDE.md @o\nAGENTS.md @o\n.mcp.json @o\n' });
    await repo.commit('docs: profile');
    await repo.push();
    mkdirSync(join(repo.work, '.claude'), { recursive: true });
    writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n');
    const gh = fakeRunner(async (call) => {
      if (call.args[0] === '--version') return result('gh version 2\n');
      if (call.args[0] === 'api') return result(`HTTP/2.0 200 OK\nContent-Type: application/json\n\n${JSON.stringify({ owner: { login: 'acme', type } })}`);
      return result('');
    });
    const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris' }, gh: gh.runner, claude: fakeRunner(async () => result('2.1.333\n')).runner, now: NOW });
    const kc = memoryKeychain();
    const checks = (await doctor(ctx, { keychain: kc.keychain, userSettings: join(tempDir(t), 'none.json'), repoName: { owner: 'acme', name: 'shop' } })).filter((c) => c.area === 'github app');
    const fix = checks[0]?.fix ?? '';
    assert.equal(checks[0]?.level, 'error');
    if (type === 'Organization') assert.match(fix, /https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?name=acme-egon&/);
    else assert.match(fix, /https:\/\/github\.com\/settings\/apps\/new\?name=acme-egon&/);
  }
});

test('doctor with an app of another account: the error names its owner and the form for the repository\'s owner', async (t) => {
  for (const type of ['Organization', 'User'] as const) await foreignDoctor(t, type);
});

async function foreignDoctor(t: TestContext, type: 'Organization' | 'User') {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText('identity: app\nmerge: manual'), '.github/CODEOWNERS': '.claude/ @o\nCLAUDE.md @o\nAGENTS.md @o\n.mcp.json @o\n' });
  await repo.commit('docs: profile');
  await repo.push();
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\napp_id: "42"\napp_key: keychain\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n');
  const kc = memoryKeychain();
  await kc.keychain.write('egon-github-app-key', '42', Buffer.from(PEM).toString('base64'));
  await kc.keychain.write('egon-claude-token', 'boris', 'c2stYW50');
  const gh = fakeRunner(async (call) => {
    if (call.args[0] === '--version') return result('gh version 2\n');
    if (call.args[0] === 'api') return result(`HTTP/2.0 200 OK\nContent-Type: application/json\n\n${JSON.stringify({ owner: { login: 'o', type } })}`);
    return result('');
  });
  const api = fakeApi({ installed: false, owner: { login: 'bmoers', type: 'User' } });
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris' }, gh: gh.runner, claude: fakeRunner(async () => result('2.1.333\n')).runner, http: api.http, now: NOW });
  const checks = (await doctor(ctx, { keychain: kc.keychain, userSettings: join(tempDir(t), 'none.json'), repoName: { owner: 'o', name: 'r' } })).filter((c) => c.area === 'github app');
  assert.deepEqual(checks.map((c) => c.level), ['ok', 'error']);
  assert.equal(checks[1]?.detail, 'GitHub App 42 belongs to bmoers, not to o');
  // A user's form registers the app for whoever is signed in: the repository's owner makes it.
  if (type === 'Organization') assert.match(checks[1]?.fix ?? '', /^register an app that belongs to o with https:\/\/github\.com\/organizations\/o\/settings\/apps\/new\?name=o-egon&/);
  else assert.match(checks[1]?.fix ?? '', /^o registers an app, signed in as o, with https:\/\/github\.com\/settings\/apps\/new\?name=o-egon&/);
  assert.equal(api.seen.filter((s) => s.url.endsWith('/app')).length, 1, 'GET /app once per doctor run');
}

test('the login the core acts as: as the app its bot\'s, from the app itself; an installation token is never asked who it is', async (t) => {
  const key = secretFile(secretsDir(t), 'app.pem', PEM);
  const repo = await makeRepo(t);
  const fake = new FakeGitHub(repo.origin, repo.env);
  // GitHub answers an installation token 403 on GET user (live, 2026-12-18).
  fake.user = (token) => (token ? 403 : 'owner');
  const api = fakeApi();
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner, http: api.http, now: NOW });
  const name = { owner: 'o', name: 'r' };
  const app = clientFor(ctx, parseProfile(profileText('identity: app')), parseLocal(`---\napp_id: "42"\napp_key: file:${key}\n---\n`), name);
  assert.equal(await app.login(), 'bmoers-egon[bot]');
  assert.equal(fake.restCalls().includes('GET user'), false);
  assert.ok(api.seen.some((s) => s.url.endsWith('/app')), 'asked of the app, with its JWT');
  // The same client still works as the app for everything else.
  await app.request('GET', app.path('branches/main'));
  assert.equal(fake.calls.at(-1)?.token, 'ghs_token1');
  // Autonomous, the app is the identity with identity: user too.
  const autonomous = clientFor(ctx, parseProfile(profileText('')), parseLocal(`---\noperation: autonomous\napp_id: "42"\napp_key: file:${key}\n---\n`), name);
  assert.equal(await autonomous.login(), 'bmoers-egon[bot]');
  // A person: their own gh login, asked of GitHub.
  const person = clientFor(ctx, parseProfile(profileText('')), parseLocal('---\n---\n'), name);
  assert.equal(await person.login(), 'owner');
  assert.equal(fake.calls.at(-1)?.token, undefined);
  assert.equal(botLogin('egon-works'), 'egon-works[bot]');
  assert.throws(() => clientFor(ctx, parseProfile(profileText('identity: app')), parseLocal('---\n---\n'), name), /identity: app needs app_id and app_key/);
});
