// egon sync (Boris, 2026-12-12): after a merge of a pull request egon opened from this checkout,
// one command, run by every skill first, brings the checkout to origin/<base>; nobody has to know
// that egon doctor --fix comes before git pull.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sync } from '../core/commands/sync.ts';
import { EXIT } from '../core/errors.ts';
import { GitHub } from '../core/github/client.ts';
import { parseProfile } from '../core/profile.ts';
import { locateRepo } from '../core/repo.ts';
import { proposeDesign } from '../core/steps/propose-design.ts';
import { testCtx } from './helpers/ctx.ts';
import { FakeGitHub } from './helpers/fake-github.ts';
import { profileText } from './helpers/fr.ts';
import { makeRepo } from './helpers/repo.ts';
import { imageName, renderManifest } from '../core/design.ts';

test('egon sync: after the merge, the proposed files go back and the checkout fast-forwards; elsewhere it stays and says why', async (t) => {
  const repo = await makeRepo(t);
  repo.write({ '.claude/egon.md': profileText(''), 'docs/features/ready/.gitkeep': '', 'docs/features/draft/.gitkeep': '' });
  await repo.commit('docs: profile');
  await repo.push();
  const put = (files: Record<string, string | Buffer>) => {
    for (const [path, bytes] of Object.entries(files)) {
      mkdirSync(join(repo.work, path, '..'), { recursive: true });
      writeFileSync(join(repo.work, path), bytes);
    }
  };
  const css = { 'tokens.css': ':root{--fg:#111}', 'components.css': '@import url("tokens.css");', 'preview.html': '<link rel="stylesheet" href="components.css">', 'README.md': 'new' };
  for (const [n, text] of Object.entries(css)) put({ [`docs/design/system/${n}`]: text });
  for (const v of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) put({ [`docs/design/system/preview/${imageName('preview.html', v, 'light')}`]: Buffer.from([0x89, 0x50, 0xff]) });
  const from = new Map(['preview.html', 'tokens.css', 'components.css'].map((n) => [`system/${n}`, Buffer.from(css[n as keyof typeof css])]));
  put({ 'docs/design/system/MANIFEST.json': renderManifest(from) });

  const fake = new FakeGitHub(repo.origin, repo.env);
  const ctx = testCtx({ cwd: repo.work, env: repo.env, gh: fake.runner });
  const r = await locateRepo(ctx);
  await proposeDesign(ctx, r, parseProfile(profileText('')), new GitHub(ctx, { owner: 'o', name: 'r' }, async () => undefined));
  // A person merges it on GitHub.
  await fake.git.run(['update-ref', 'refs/heads/main', 'refs/heads/docs/design-system'], { cwd: repo.origin });

  const ctx2 = testCtx({ cwd: repo.work, env: repo.env });
  assert.equal(await sync.run(ctx2, []), EXIT.ok);
  const out = ctx2.captured.stdout.join('\n');
  assert.match(out, /put back this checkout's committed version of 7 file\(s\) of the design/);
  assert.match(out, /this checkout is at origin\/main now: 1 commit\(s\) brought in/);
  assert.equal(await repo.git.out(['rev-parse', 'HEAD'], { cwd: repo.work }), await repo.git.out(['rev-parse', 'origin/main'], { cwd: repo.work }));
  assert.ok(existsSync(join(repo.work, 'docs/design/system/tokens.css')), 'the merged system is here, tracked');
  assert.equal(await repo.git.out(['status', '--porcelain'], { cwd: repo.work }), '');

  await repo.git.out(['switch', '--quiet', '-c', 'my-work'], { cwd: repo.work });
  const ctx3 = testCtx({ cwd: repo.work, env: repo.env });
  await sync.run(ctx3, []);
  assert.match(ctx3.captured.stdout.join('\n'), /this checkout stays where it is: the checkout is on my-work, not on main; egon sync never merges, rebases or overwrites your changes/);
});
