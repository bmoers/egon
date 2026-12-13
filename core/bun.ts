// Projects that run on Bun (FR 0022): known by the lockfile at the root of the base, never by a
// key in the profile (Boris, 2026-12-13). The registry credentials Bun reads on its own are
// ADR-002 §2.5's: `BUN_CONFIG_*` is a reserved name (core/env.ts), the user's `.npmrc` is
// `/dev/null` already, and the global `.bunfig.toml` a session reads is doctor's to warn of.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from './context.ts';
import type { Repo } from './repo.ts';

/** Bun's lockfiles: `bun.lock` since Bun 1.2, `bun.lockb` before. */
export const BUN_LOCKFILES = ['bun.lock', 'bun.lockb'] as const;

/** Whether the base is a Bun project: one of Bun's lockfiles at the root of `ref` (only looked for, never read). */
export async function isBunProject(ctx: Ctx, repo: Repo, ref: string): Promise<boolean> {
  for (const file of BUN_LOCKFILES) {
    if ((await ctx.git.run(['cat-file', '-e', `${ref}:${file}`], { cwd: repo.main })).code === 0) return true;
  }
  return false;
}

/** The package manager a checkout's lockfile names, for egon's hints: Bun's, else npm. */
export function packageManagerAt(top: string): 'bun' | 'npm' {
  return BUN_LOCKFILES.some((file) => existsSync(join(top, file))) ? 'bun' : 'npm';
}

/** How to add Playwright and its Chromium to a project (egon render, ADR-007 §2.1). */
export function playwrightInstall(pm: 'bun' | 'npm'): { readonly add: string; readonly browser: string } {
  return pm === 'bun'
    ? { add: 'bun add -d playwright', browser: 'bunx playwright install chromium' }
    : { add: 'npm install --save-dev playwright', browser: 'npx playwright install chromium' };
}

/**
 * The global `.bunfig.toml` Bun reads in a session: `$XDG_CONFIG_HOME/.bunfig.toml` when the
 * session has an absolute `XDG_CONFIG_HOME`, which only `env_pass` gives it (no base variable),
 * else `$HOME/.bunfig.toml` (bun.com/docs, bunfig, read 2026-12-13).
 */
export function sessionBunfig(env: Readonly<Record<string, string>>, envPass: readonly string[]): string | undefined {
  const xdg = envPass.includes('XDG_CONFIG_HOME') ? env['XDG_CONFIG_HOME'] : undefined;
  if (xdg?.startsWith('/')) return join(xdg, '.bunfig.toml');
  const home = env['HOME'];
  return home ? join(home, '.bunfig.toml') : undefined;
}

/**
 * The lines of a `.bunfig.toml` that hold a registry credential as a value: a `token`,
 * `password`, `_authToken` or `_auth` whose value is no reference (`$NAME`, which Bun reads from
 * the env, where the core passes none of it), or a URL with a user and a password. Read line by
 * line, never as TOML; comments are skipped. The values never leave this function.
 */
export function bunfigCredentialLines(text: string): number[] {
  const lines: number[] = [];
  for (const [i, raw] of text.split(/\r\n|[\r\n\u2028\u2029]/).entries()) {
    const line = raw.trimStart();
    if (line.startsWith('#')) continue;
    const keyed = [...line.matchAll(/(?:^|[\s{,"/:.])(?:token|password|_authToken|_auth)"?\s*=\s*(["'])(.*?)\1/g)].some((m) => m[2] !== '' && !m[2]?.startsWith('$'));
    const inUrl = /[a-z][a-z0-9+.-]*:\/\/[^\s"'/@:]*:(?!\$)[^\s"'/@]+@/i.test(line);
    if (keyed || inUrl) lines.push(i + 1);
  }
  return lines;
}
