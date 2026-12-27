// The level of what `egon host install` sets up as root (ADR-010 §2.11): read from the release and
// from the LaunchDaemons, which every user may read, and kept honest by a fingerprint of what
// install writes as root.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import type { Ctx } from '../core/context.ts';
import { agentExecText, plistText, sudoersText } from '../core/host/install.ts';
import { agentKeepNames } from '../core/env.ts';
import { behindOn, macBehindLine, macLevels, plistLevel, projectLevel, releaseHostLevel } from '../core/host/level.ts';
import { HOMEBREW_PATH, project, type HostSystem } from '../core/host/system.ts';
import { toolsPlistText } from '../core/host/tools.ts';
import { vmNightPlistText, vmPlistText } from '../core/host/vm.ts';
import { vmLayout } from '../core/vm.ts';
import { toolsLayout } from '../core/tools.ts';
import { tempDir } from './helpers/ctx.ts';

const ROOT = loadConfig({}).pluginRoot;

/**
 * What install writes as root at this level. Whatever of it changes, a Mac set up before needs
 * `egon host install --yes` once: raise templates/host-level by one and put the new sha256 here.
 */
const FINGERPRINT = { level: 11, sha256: '7eb8911e2b324230ac5a0cc59c748dc6cdc107aab1804400f521cb1759345aaa' };

test('the level of egon host install: what install writes as root changed, so the level goes up (ADR-010 §2.11)', () => {
  const sys = { launchDaemons: '/Library/LaunchDaemons', sudoersDir: '/etc/sudoers.d' } as HostSystem;
  const p = project({ config: { hostRoot: '/var/egon' } } as Ctx, sys, 'owner-repo', 'owner/repo');
  const keep = agentKeepNames(['XDG_CONFIG_HOME'], ['TEST_PASSWORD']);
  const texts = [
    sudoersText(p, keep),
    agentExecText(ROOT, p, keep),
    plistText(p, HOMEBREW_PATH, 0),
    toolsPlistText(toolsLayout('/var/egon'), 'owner', '/opt/homebrew/bin/node', HOMEBREW_PATH, 0),
    readFileSync(join(ROOT, 'templates', 'egon-shim'), 'utf8'),
    readFileSync(join(ROOT, 'templates', 'egon-tools.mjs'), 'utf8'),
    vmPlistText(vmLayout('/var/egon'), '/opt/homebrew/bin/limactl', HOMEBREW_PATH, 0),
    vmNightPlistText(vmLayout('/var/egon'), '/opt/homebrew/bin/node', HOMEBREW_PATH, 0),
    readFileSync(join(ROOT, 'templates', 'egon-vm.sh'), 'utf8'),
    readFileSync(join(ROOT, 'templates', 'egon-vm-night.mjs'), 'utf8'),
  ];
  const sha256 = createHash('sha256').update(texts.join('\0')).digest('hex');
  assert.deepEqual(
    { level: releaseHostLevel(ROOT), sha256 },
    FINGERPRINT,
    'egon host install writes something new or different as root: raise templates/host-level by one and record the new sha256 in FINGERPRINT, so a Mac set up before is told to run egon host install --yes',
  );
});

// FR 0014 R7.1
test('the LaunchDaemon lets down finish: ExitTimeOut 90, above the 10 s and 60 s on SIGTERM', () => {
  const sys = { launchDaemons: '/Library/LaunchDaemons', sudoersDir: '/etc/sudoers.d' } as HostSystem;
  const p = project({ config: { hostRoot: '/var/egon' } } as Ctx, sys, 'owner-repo', 'owner/repo');
  assert.match(plistText(p, HOMEBREW_PATH, 4), /<key>ExitTimeOut<\/key><integer>90<\/integer>/);
});

// FR 0040 R2.2
test('levels: the release\'s from templates/host-level, a plist\'s from its marker; one from before levels is 1, none is 0', (t) => {
  assert.equal(releaseHostLevel(ROOT), FINGERPRINT.level);
  assert.equal(releaseHostLevel(tempDir(t)), 0, 'a release from before levels');
  const dir = tempDir(t);
  const plist = (name: string, text: string) => writeFileSync(join(dir, `${name}.plist`), text);
  plist('works.egon.a', '<!-- egon:o/a (egon host install, level 2; egon host absent removes it) -->');
  plist('works.egon.b', '<!-- egon:o/b (egon host install; egon host absent removes it) -->');
  plist('works.egon.tools', '<!-- egon:tools (egon host install, level 2; …) -->');
  plist('com.example.other', '<plist/>');
  assert.equal(plistLevel(join(dir, 'works.egon.a.plist')), 2);
  assert.equal(plistLevel(join(dir, 'works.egon.b.plist')), 1);
  assert.equal(plistLevel(join(dir, 'works.egon.c.plist')), 0);
  assert.equal(projectLevel(dir, 'works.egon.a'), 2);
  assert.equal(projectLevel(dir, 'works.egon.b'), 1, 'the lower of its own and the job of the tools');
  assert.deepEqual(macLevels(dir), { projects: [{ project: 'a', level: 2 }, { project: 'b', level: 1 }], tools: 2 });
});

test('a Mac behind: the projects whose checkouts run install; any one of them where only the job of the tools is behind', () => {
  assert.equal(behindOn({ projects: [], tools: 0 }, 2), undefined, 'no project, nothing to say');
  assert.equal(behindOn({ projects: [{ project: 'a', level: 2 }], tools: 2 }, 2), undefined);
  const own = behindOn({ projects: [{ project: 'a', level: 2 }, { project: 'b', level: 1 }], tools: 2 }, 2);
  assert.deepEqual(own, { level: 1, need: 2, projects: ['b'], each: true });
  assert.equal(own && macBehindLine(own), 'this Mac is set up at level 1, and this egon needs level 2: egon host install --yes, in your own terminal in the checkout of b (if it pins an older egon, run egon update there first); it keeps everything else');
  const job = behindOn({ projects: [{ project: 'a', level: 2 }, { project: 'b', level: 2 }], tools: 0 }, 2);
  assert.equal(job && macBehindLine(job), 'this Mac is set up at level 0, and this egon needs level 2: egon host install --yes, in your own terminal in the checkout of any one of a, b (if it pins an older egon, run egon update there first); it keeps everything else');
});
