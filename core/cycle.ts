// The cycle of the test stage `local` (ADR-004 §2.2): an instance of the FR's worktree, `uat`
// against it, and `down` after it, always. The core keeps `up` running as a process group of its
// own on a free port of 127.0.0.1, waits until it answers with a status below 500, runs `uat`
// with EGON_ENV_URL, ends the group (TERM, KILL after 10 s) and runs `down`. `up` has no time
// limit of its own; the wait and `uat` have `limits.command_minutes` each. The agent's processes
// are swept once, after `down`, not after each command: `up` must outlive the wait and `uat`.
import { createServer } from 'node:net';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { asAgent, hostProject, sweep } from './agent.ts';
import type { Ctx } from './context.ts';
import { Failure, UsageError } from './errors.ts';
import { execProfileCommand, profileCommandEnv, type ExecResult } from './exec.ts';
import type { FrContext } from './frctx.ts';
import { originRepoName } from './github/client.ts';
import { projectName } from './host/install.ts';
import type { Profile } from './profile.ts';
import { LASTING_MS, onShutdownLasting } from './shutdown.ts';
import { placeLocalEnv } from './local-env.ts';

/** Between TERM and KILL for the instance's group (ADR-004 §2.2, ADR-010 §2.6). */
export const GRACE_MS = 10_000;

export interface CycleResult {
  readonly ok: boolean;
  /** Where it went red: `up` ended with an error, nothing answered in time, or `uat` was red. */
  readonly failed?: 'up' | 'wait' | 'uat';
  /** One line: what happened. */
  readonly summary: string;
  /** The output that explains it: `up`'s for up and wait, `uat`'s for uat; the log has it all. */
  readonly output: string;
  readonly url: string;
  readonly instance: string;
  readonly uat?: ExecResult;
  /** `down`, when the profile names it; red is a notice, never a fix round (§2.2). */
  readonly down?: ExecResult;
}

/** For tests: how often to ask and how long to wait, instead of limits.command_minutes. */
export interface CycleTiming {
  readonly pollMs?: number;
  readonly waitMs?: number;
}

/**
 * `egon-<project>-<id>` (ADR-004 §2.2): unique on the Mac, where one Docker serves every
 * project. The project is the autonomous one's name (ADR-010 §2.1), attended derived from the
 * repository the same way; inside a session the core hands it over, as its clone's origin is
 * the core.
 */
export async function instanceOf(ctx: Ctx, frc: FrContext): Promise<string> {
  if (ctx.config.work !== '') {
    if (ctx.config.instance === '') throw new Failure('the session has no EGON_INSTANCE: the core sets it for a project with the stage local');
    return ctx.config.instance;
  }
  const autonomous = frc.agent.user ? hostProject(frc.repo.main, ctx.config.hostRoot) : undefined;
  if (autonomous) return `egon-${autonomous}-${frc.id}`;
  let name: string;
  try {
    const origin = await originRepoName(ctx, frc.repo);
    name = `${origin.owner}/${origin.name}`;
  } catch (error) {
    // An origin that is no GitHub repository (a local mirror, a test): the checkout's folder.
    if (!(error instanceof UsageError)) throw error;
    name = basename(frc.repo.main);
  }
  return `egon-${projectName(name)}-${frc.id}`;
}

const dockerHosts = new WeakMap<Ctx, Promise<string | undefined>>();

/**
 * DOCKER_HOST for the local stage (ADR-004 §2.2). Profile commands and sessions run with egon's
 * own DOCKER_CONFIG, where the person's Docker context is missing, and a Mac's default socket
 * may lead to another Docker than the person's (live, 2026-12-11). So the core reads the
 * endpoint of the person's current context once, in the person's own environment, attended
 * only; autonomous, the project's own daemon in egon's VM (ADR-010 §2.12). Inside a session: what the core handed over.
 * Undefined without Docker or without a context, which is no error: `up` may need no Docker.
 */
export function dockerHost(ctx: Ctx, frc: Pick<FrContext, 'agent' | 'profile'>): Promise<string | undefined> {
  if (ctx.config.work !== '') return Promise.resolve(ctx.config.env['DOCKER_HOST'] || undefined);
  // Autonomous: the project's own daemon in egon's VM, which install sets up for an instance.
  if (frc.agent.user) return Promise.resolve(frc.profile.instance ? frc.agent.dockerHost : undefined);
  return personDockerHost(ctx);
}

/** The endpoint of the person's current Docker context, read once per Ctx (doctor shows it). */
export function personDockerHost(ctx: Ctx): Promise<string | undefined> {
  let read = dockerHosts.get(ctx);
  if (!read) {
    read = readDockerHost(ctx);
    dockerHosts.set(ctx, read);
  }
  return read;
}

async function readDockerHost(ctx: Ctx): Promise<string | undefined> {
  // A fixed script; the executable comes in through the env, never into the text.
  const r = await ctx.runShell(`exec "$EGON_DOCKER_BIN" context inspect --format '{{.Endpoints.docker.Host}}'`, {
    env: { ...ctx.config.env, EGON_DOCKER_BIN: ctx.config.bins.docker },
    timeoutMs: 15_000,
  });
  const host = r.code === 0 ? r.stdout.trim() : '';
  return /^(unix|tcp|ssh|npipe):\/\/\S+$/.test(host) ? host : undefined;
}

/** EGON_INSTANCE and, where there is one, DOCKER_HOST: what every command of the stage gets. */
async function stageEnv(ctx: Ctx, frc: FrContext): Promise<Record<string, string>> {
  const host = await dockerHost(ctx, frc);
  return { EGON_INSTANCE: await instanceOf(ctx, frc), ...(host ? { DOCKER_HOST: host } : {}) };
}

/** Beyond twice the command limit, for the end of the group and `down` (ADR-004 §2.2). */
const CYCLE_MARGIN_MS = 5 * 60_000;
/** `down` at the end of a cycle: within the margin, after the group's grace and the clone's sync. */
const CYCLE_DOWN_MS = 4 * 60_000;

/** How long a session's `egon exec uat` may run: the wait and `uat`, then the end and `down`. */
export function uatTimeoutMs(profile: Pick<Profile, 'limits'>): number {
  return 2 * profile.limits.commandMinutes * 60_000 + CYCLE_MARGIN_MS;
}

/**
 * What a session of a project with the stage local gets besides its usual env (ADR-004 §2.2):
 * BASH_MAX_TIMEOUT_MS for a whole cycle of `egon exec uat`, or Claude Code stops it at ten
 * minutes at most (live, 2026-12-11); with an FR, its instance's name and DOCKER_HOST, as its
 * clone cannot derive either.
 */
export async function localSessionEnv(ctx: Ctx, frc: FrContext | undefined, profile: Pick<Profile, 'limits'>): Promise<Record<string, string>> {
  return {
    BASH_MAX_TIMEOUT_MS: String(uatTimeoutMs(profile)),
    ...(frc ? await stageEnv(ctx, frc) : {}),
  };
}

/**
 * Registers the instance's `down` for a signal (ADR-004 §2.2): SIGINT or SIGTERM ends the
 * instance's group, then this runs the profile's `down` before egon ends, within 60 seconds.
 * The env is built now, before `up` starts: while egon stops, nothing prepares a clone or makes
 * the isolated folders anew. Returns the function that removes it.
 */
export async function guardInstance(ctx: Ctx, frc: FrContext): Promise<() => void> {
  const command = frc.profile.commands.down;
  if (command === '') return () => undefined;
  const stage = await stageEnv(ctx, frc);
  const env = await profileCommandEnv(ctx, frc, stage);
  return onShutdownLasting(`down ${stage['EGON_INSTANCE'] ?? frc.id}`, () =>
    ctx.runShell(`exec 2>&1\n${command}`, { cwd: frc.work, env, timeoutMs: LASTING_MS, whileStopping: true, ...asAgent(frc.agent) }),
  );
}

/** A port of 127.0.0.1 that is free now; the instance binds it a moment later. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Failure('no free port on 127.0.0.1'))));
    });
  });
}

/**
 * `down` of the profile, then the agent's processes swept (ADR-010 §2.5). Idempotent by the
 * contract of `down`; the core runs it wherever an instance may be left (§2.2). Undefined when
 * the profile has no `down`.
 */
export async function runDown(ctx: Ctx, frc: FrContext, env: Readonly<Record<string, string>>, timeoutMs?: number): Promise<ExecResult | undefined> {
  try {
    if (frc.profile.commands.down === '') return undefined;
    return await execProfileCommand(ctx, frc, 'down', env, { sweep: false, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  } finally {
    await sweep(ctx, frc.agent);
  }
}

/** `down` for an instance that may be left (a crash, a session, finish, block), by its name only. */
export async function downInstance(ctx: Ctx, frc: FrContext): Promise<ExecResult | undefined> {
  return runDown(ctx, frc, await stageEnv(ctx, frc));
}

/** `uatEnv` goes to `uat` alone: EGON_SHOTS, where it saves the screens' images (ADR-004 §2.8). */
export async function runCycle(
  ctx: Ctx,
  frc: FrContext,
  uatEnv: Readonly<Record<string, string>> = {},
  timing: CycleTiming = {},
): Promise<CycleResult> {
  // The local env files, anew: a session may have changed its copy (FR 0021). Inside a session
  // the clone has them from the core, which prepared it.
  if (ctx.config.work === '') await placeLocalEnv(ctx, frc.repo, frc.agent, frc.profile, frc.work);
  const stage = await stageEnv(ctx, frc);
  const instance = stage['EGON_INSTANCE'] ?? '';
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...stage, EGON_PORT: String(port) };
  const limitMs = frc.profile.limits.commandMinutes * 60_000;
  const waitMs = timing.waitMs ?? limitMs;
  const pollMs = timing.pollMs ?? 1_000;

  const unguard = await guardInstance(ctx, frc);
  const stop = new AbortController();
  let upEnded: ExecResult | undefined;
  // Handled at once: `up` may fail while nothing awaits it (a signal ends it with Stopping, or
  // it cannot start), and an unhandled rejection would end egon before any `down`.
  let upError: unknown;
  const cycleChanges = new Set<string>();
  const up = execProfileCommand(ctx, frc, 'up', env, { timeoutMs: null, signal: stop.signal, killGraceMs: GRACE_MS, sweep: false, cycleChanges }).then(
    (r) => {
      upEnded = r;
      return r;
    },
    (error: unknown) => {
      upError = error;
      return undefined;
    },
  );

  let failed: CycleResult['failed'];
  let summary = '';
  let output = '';
  let uat: ExecResult | undefined;
  let down: ExecResult | undefined;
  try {
    const started = Date.now();
    let ready = false;
    while (!ready) {
      if (upError !== undefined) break;
      // An `up` that ends with 0 has detached and the wait goes on; any other end is red.
      if (upEnded && !upEnded.ok) {
        failed = 'up';
        summary = `up ended (${upEnded.ended}) before the instance answered on ${url}`;
        break;
      }
      const status = await ctx.http.probe(url);
      // A 5xx is a proxy whose backend is still starting.
      if (status !== undefined && status < 500) ready = true;
      else if (Date.now() - started >= waitMs) {
        failed = 'wait';
        summary = `nothing answered on ${url} with a status below 500 within ${Math.round(waitMs / 60_000) || '<1'} min (limits.command_minutes)`;
        break;
      } else await sleep(pollMs);
    }
    if (ready) {
      uat = await execProfileCommand(ctx, frc, 'uat', { ...uatEnv, ...env, EGON_ENV_URL: url }, { sweep: false, cycleChanges });
      if (uat.ok) summary = `uat passed against ${url}`;
      else {
        failed = 'uat';
        summary = `uat failed (${uat.ended}) against ${url}`;
        output = uat.output;
      }
    }
  } finally {
    stop.abort();
    try {
      const ended = await up;
      if (ended && (failed === 'up' || failed === 'wait')) output = ended.output;
      down = await runDown(ctx, frc, env, CYCLE_DOWN_MS);
    } finally {
      unguard();
    }
  }
  // `up` that could not run, or that egon's own signal ended: no result of the cycle.
  if (upError !== undefined) throw upError;
  return { ok: failed === undefined, ...(failed ? { failed } : {}), summary, output, url, instance, ...(uat ? { uat } : {}), ...(down ? { down } : {}) };
}
