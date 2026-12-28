// A run world for autonomous operation (ADR-010 §2.4): the agent is a user of its own, through a
// stand-in for sudo.
import type { TestContext } from 'node:test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, type WorldOptions } from './run-world.ts';
import { fakeSudo } from './sudo.ts';

/** A run world as `egon host install` lays a project out: /…/host/o-r/repo, the agent through sudo. */
export async function autonomousWorld(t: TestContext, options: WorldOptions = {}) {
  const w = await makeWorld(t, { ...options, at: 'host/o-r/repo' });
  const host = join(w.repo.root, 'host', 'o-r');
  const home = join(host, 'home', 'agent');
  mkdirSync(join(host, 'work'), { recursive: true });
  mkdirSync(join(w.r.main, '.claude'), { recursive: true });
  writeFileSync(join(w.r.main, '.claude', 'egon.local.md'), '---\noperation: autonomous\n---\n');
  appendFileSync(join(w.r.commonDir, 'info', 'exclude'), '.claude/egon.local.md\n');
  const sudo = fakeSudo(t);
  Object.assign(w.ctx.config, { hostRoot: join(w.repo.root, 'host'), bins: { ...w.ctx.config.bins, sudo: sudo.path } });
  Object.assign(w.ctx.config.env, { USER: '_egon_o-r', LOGNAME: '_egon_o-r', SHELL: '/bin/zsh' });
  return { w, host, home, sudo };
}
