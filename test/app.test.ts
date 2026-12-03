import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, verify } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../core/cli.ts';
import { appKeyCommand } from '../core/commands/app-key.ts';
import { doctor } from '../core/doctor.ts';
import { EXIT, UsageError } from '../core/errors.ts';
import { appFormUrl, appJwt, GitHubApp, keyFingerprint, missingPermissions, privateKey, readAppKey } from '../core/github/app.ts';
import { GitHub } from '../core/github/client.ts';
import { tokenSource } from '../core/github/identity.ts';
import { parseLocal } from '../core/local.ts';
import { parseProfile } from '../core/profile.ts';
import { Keychain } from '../core/wrap/keychain.ts';
import type { Fetch } from '../core/wrap/http.ts';
import { fakeRunner, result, tempDir, testCtx, type Call } from './helpers/ctx.ts';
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
      const m = /^add-generic-password -U -a (\S+) -s (\S+) -w (\S+)\n$/.exec(call.options.input ?? '');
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
function fakeApi(options: { installed?: boolean; permissions?: Record<string, string>; actions?: number } = {}) {
  const seen: { method: string; url: string; auth: string; body?: string }[] = [];
  let tokens = 0;
  const http: Fetch = async (url, init) => {
    seen.push({ method: init.method, url, auth: init.headers['Authorization'] ?? '', ...(init.body ? { body: init.body } : {}) });
    const path = url.replace('https://api.github.com/', '');
    const answer = (status: number, body: unknown) => ({ status, text: async () => JSON.stringify(body) });
    if (path === 'app') return answer(200, { id: 42, slug: 'bmoers-egon', name: 'bmoers egon' });
    if (/^repos\/o\/r\/installation$/.test(path)) return options.installed === false ? answer(404, { message: 'Not Found' }) : answer(200, { id: 7 });
    if (path === 'app/installations/7/access_tokens') {
      tokens += 1;
      return answer(201, {
        token: `ghs_token${tokens}`,
        expires_at: new Date(NOW.getTime() + 3_600_000).toISOString(),
        permissions: options.permissions ?? { contents: 'write', pull_requests: 'write', workflows: 'write', checks: 'read', statuses: 'read', metadata: 'read', actions: 'read' },
      });
    }
    if (path.startsWith('repos/o/r/actions/runs')) return answer(options.actions ?? 200, { total_count: 0 });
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
  assert.deepEqual(await app.info(), { id: 42, slug: 'bmoers-egon', name: 'bmoers egon' });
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

  const none = new GitHubApp(testCtx({ http: fakeApi({ installed: false }).http, now: NOW }), '42', async () => privateKey(PEM));
  await assert.rejects(none.token({ owner: 'o', name: 'r' }), /not installed on o\/r/);
});

test('keychain write: the value on stdin of security -i, never as an argument', async () => {
  const kc = memoryKeychain();
  await kc.keychain.write('egon-github-app-key', '42', 'QUJD');
  assert.deepEqual(kc.calls[0]?.args, ['-i']);
  assert.equal(kc.calls[0]?.options.input, 'add-generic-password -U -a 42 -s egon-github-app-key -w QUJD\n');
  assert.equal(await kc.keychain.read('egon-github-app-key', '42'), 'QUJD');
  await assert.rejects(kc.keychain.write('s', 'a', 'not base64 "quoted"'), /only base64 values/);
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
  const source = tokenSource(ctx, profile, local, { owner: 'o', name: 'r' });
  // The source reads the key from the machine's Keychain; here through the in-memory one.
  const app = new GitHubApp(ctx, '42', async () => privateKey(PEM));
  const gh = new GitHub(ctx, { owner: 'o', name: 'r' }, async () => (await app.token({ owner: 'o', name: 'r' })).token);
  await gh.request('GET', gh.path('branches/main'));
  assert.equal(fake.calls.at(-1)?.token, 'ghs_token1');
  assert.ok(!fake.calls.some((c) => c.args.join(' ').includes('ghs_')), 'the token is in no argument of gh');
  assert.equal(typeof source, 'function');
  assert.throws(() => tokenSource(ctx, profile, parseLocal('---\n---\n'), { owner: 'o', name: 'r' }), /identity: app needs app_id and app_key \(keychain or file:<absolute path>\)/);
  // Autonomous, the app is the only identity, with identity: user as well (ADR-006 §2.3).
  assert.throws(() => tokenSource(ctx, parseProfile(profileText('')), parseLocal('---\noperation: autonomous\n---\n'), { owner: 'o', name: 'r' }), /identity: app needs app_id and app_key/);
  assert.equal(await tokenSource(ctx, parseProfile(profileText('')), parseLocal('---\n---\n'), { owner: 'o', name: 'r' })(), undefined, 'identity user: the gh login');
});

test('doctor with identity app: the app, its installation, the token permissions and the CI probe', async (t) => {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText('identity: app\nmerge: manual'), '.github/CODEOWNERS': '.claude/ @o\nCLAUDE.md @o\nAGENTS.md @o\n.mcp.json @o\n' });
  await repo.commit('docs: profile');
  await repo.push();
  mkdirSync(join(repo.work, '.claude'), { recursive: true });
  writeFileSync(join(repo.work, '.claude', 'egon.local.md'), '---\napp_id: "42"\napp_key: keychain\nclaude_token: keychain\nclaude_token_created: 2026-12-01\n---\n');
  const kc = memoryKeychain();
  await kc.keychain.write('egon-github-app-key', '42', Buffer.from(PEM).toString('base64'));
  await kc.keychain.write('egon-claude-token', 'boris', 'c2stYW50');
  const api = fakeApi({ actions: 403, permissions: { contents: 'write', pull_requests: 'write', workflows: 'write', checks: 'read', statuses: 'read', metadata: 'read' } });
  const gh = fakeRunner(async (call) => (call.args[0] === '--version' ? result('gh version 2\n') : result('')));
  const ctx = testCtx({ cwd: repo.work, env: { ...repo.env, USER: 'boris' }, gh: gh.runner, claude: fakeRunner(async () => result('2.1.333\n')).runner, http: api.http, now: NOW });
  const checks = (await doctor(ctx, { keychain: kc.keychain, userSettings: join(tempDir(t), 'none.json'), repoName: { owner: 'o', name: 'r' } })).filter((c) => c.area === 'github app');
  assert.deepEqual(checks.map((c) => c.level), ['ok', 'ok', 'warn']);
  assert.match(checks[0]?.detail ?? '', /bmoers egon \(bmoers-egon, ID 42\); the key in the Keychain has the fingerprint SHA256:[A-Za-z0-9+/]{43}=; compare it on the app's page/);
  assert.ok(checks[0]?.detail.includes(keyFingerprint(privateKey(PEM))));
  assert.ok(!JSON.stringify(checks).includes('PRIVATE KEY'), 'nothing of the private key');
  assert.match(checks[1]?.detail ?? '', /installed on o\/r; token with contents: write/);
  assert.match(checks[2]?.detail ?? '', /CI logs are not readable \(HTTP 403\)/);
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
