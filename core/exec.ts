// Profile commands (ADR-004 §2.1). They run as the agent in the FR's clone (ADR-010 §2.4) with
// EGON_FR and EGON_WORKTREE, under limits.command_minutes, in an environment built anew without
// a way to GitHub, git hosts or cloud logins (env.ts): what `verify` executes is code the FR
// brought. Sessions call them through `egon exec`, as the agent already.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { during } from './activity.ts';
import { agentEnv, asAgent, sweep } from './agent.ts';
import type { Ctx } from './context.ts';
import { commandEnv, isolation } from './env.ts';
import { errorText } from './errors.ts';
import type { FrContext } from './frctx.ts';
import type { CommandName } from './profile.ts';
import { head, uncommitted } from './checks/range.ts';
import { logDir, readFrState, stateModes, updateFrState, type CommandRecord } from './state.ts';
import { appendEvent } from './runstate.ts';
import { prepareWork, workChanges, workState } from './work.ts';
import { changesLine } from './worktree.ts';
import { describeEnd, Stopping, throwIfStopping, type RunResult } from './wrap/proc.ts';

export interface ExecResult {
  readonly name: CommandName;
  readonly command: string;
  /** True when the profile leaves the command empty; nothing ran. */
  readonly skipped: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly ok: boolean;
  /** stdout and stderr, interleaved as written. */
  readonly output: string;
  readonly log: string;
  readonly sha: string;
  readonly clean: boolean;
  readonly ended: string;
}

/** The env of a profile command of this FR (ADR-002 §2.5), as the agent gets it. */
export async function profileCommandEnv(ctx: Ctx, frc: FrContext, extraEnv: Readonly<Record<string, string>>): Promise<Record<string, string>> {
  return agentEnv(frc.agent, commandEnv(ctx.config, frc.profile.envPass, await isolation(ctx, frc.repo), { ...extraEnv, EGON_FR: frc.id, EGON_WORKTREE: frc.work }));
}

/** How many records of profile commands the run state keeps per FR. */
const KEEP_RECORDS = 50;

/** How a command of the local cycle runs beside the others (ADR-004 §2.2, cycle.ts). */
export interface ExecControl {
  /** null: no limit of its own, for `up`, which lives as long as its cycle. */
  readonly timeoutMs?: number | null;
  /** Ends the command's process group: TERM, then KILL after killGraceMs. */
  readonly signal?: AbortSignal;
  readonly killGraceMs?: number;
  /** false: the cycle ends the agent's processes once, after `down`, not after each command. */
  readonly sweep?: boolean;
  /**
   * Applied to the output before anything keeps it, the log included: the remote `uat` gets the
   * secrets of uat, and their values never leave it (redact.ts, ADR-004 §2.2).
   */
  readonly redact?: (text: string) => string;
  /**
   * The changes in the clone the commands of one cycle recorded so far. `up` runs beside `uat` and
   * is looked at after it, so it leaves out what `uat` recorded as its own (FR 0058).
   */
  readonly cycleChanges?: Set<string>;
}

/** What a run says it is doing (activity.ts); `up` and `down` belong to the cycle around them. */
const SAID: ReadonlySet<CommandName> = new Set(['setup', 'verify', 'uat', 'pr', 'post_merge']);

export function execProfileCommand(
  ctx: Ctx,
  frc: FrContext,
  name: CommandName,
  extraEnv: Readonly<Record<string, string>> = {},
  control: ExecControl = {},
): Promise<ExecResult> {
  const work = () => runProfileCommand(ctx, frc, name, extraEnv, control);
  if (!SAID.has(name) || frc.profile.commands[name] === '') return work();
  return during(ctx, { fr: frc.id, what: name, limitSeconds: frc.profile.limits.commandMinutes * 60 }, work, (r) => r.ok);
}

async function runProfileCommand(ctx: Ctx, frc: FrContext, name: CommandName, extraEnv: Readonly<Record<string, string>>, control: ExecControl): Promise<ExecResult> {
  const command = frc.profile.commands[name];
  // Inside a session the process is the agent in its clone; the core first brings the clone to
  // its own commit, so the command runs on what the core checks.
  if (command === '') {
    const sha = await head(ctx, frc.worktree);
    const clean = (await uncommitted(ctx, frc.worktree)).length === 0;
    return { name, command, skipped: true, exitCode: 0, timedOut: false, ok: true, output: '', log: '', sha, clean, ended: 'not set' };
  }
  const inSession = ctx.config.work !== '';
  if (!inSession) await prepareWork(ctx, frc);
  const at = await workState(ctx, frc);
  const sha = at.head;
  const clean = at.changes.length === 0;
  const env = await profileCommandEnv(ctx, frc, extraEnv);
  const started = ctx.now();
  // `exec 2>&1` first, so the log keeps stdout and stderr in the order they were written.
  let result: RunResult;
  const timeoutMs = control.timeoutMs === undefined ? frc.profile.limits.commandMinutes * 60_000 : control.timeoutMs;
  try {
    result = await ctx.runShell(`exec 2>&1\n${command}`, {
      cwd: frc.work,
      env,
      ...(timeoutMs === null ? {} : { timeoutMs }),
      ...(control.signal ? { signal: control.signal } : {}),
      ...(control.killGraceMs === undefined ? {} : { killGraceMs: control.killGraceMs }),
      ...asAgent(frc.agent),
    });
  } finally {
    // Nothing the command started outlives it (ADR-010 §2.5); a cycle sweeps once at its end.
    if (control.sweep !== false) await sweep(ctx, frc.agent);
  }
  // Ended by egon's own signal: no result, nothing recorded (shutdown.ts).
  throwIfStopping(name);
  if (!inSession) await recordChanges(ctx, frc, name, at.changes, control);
  const stamp = started.toISOString().replace(/[:.]/g, '-');
  // A session may only read the core's run state: its own commands log into its clone.
  const dir = inSession ? join(frc.work, '.git', 'egon', 'logs') : logDir(frc.repo, frc.id);
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${name}-${stamp}.log`);
  const ended = describeEnd(result);
  const output = (control.redact ?? ((text: string) => text))(result.stdout + result.stderr);
  writeFileSync(
    log,
    `$ ${command}\n# fr ${frc.id}, commit ${sha}${clean ? '' : ' (uncommitted changes)'}, ${started.toISOString()}\n\n${output}\n# ${ended}\n`,
    { mode: inSession ? 0o600 : stateModes(frc.repo).file },
  );
  const ok = result.code === 0 && !result.timedOut;
  if (!inSession && readFrState(frc.repo, frc.id)) {
    const record: CommandRecord = {
      name,
      sha,
      clean,
      exitCode: result.code,
      timedOut: result.timedOut,
      at: started.toISOString(),
      log,
    };
    updateFrState(frc.repo, frc.id, (s) => ({ ...s, commands: [...s.commands, record].slice(-KEEP_RECORDS) }));
  }
  return {
    name,
    command,
    skipped: false,
    exitCode: result.code,
    timedOut: result.timedOut,
    ok,
    output,
    log,
    sha,
    clean,
    ended,
  };
}

/**
 * What a command of the core's own changed in the FR's clone, as an event and in the run state
 * (FR 0058): a file missing after the merge was traced to no command. Only a record: the command's
 * result stays, and a clone that cannot be read after it is an event too, never a failed step.
 */
async function recordChanges(ctx: Ctx, frc: FrContext, name: CommandName, before: readonly string[], control: Pick<ExecControl, 'redact' | 'cycleChanges'>): Promise<void> {
  const redact = control.redact ?? ((text: string) => text);
  const others = name === 'up' ? control.cycleChanges : undefined;
  let added: string[];
  try {
    added = (await workChanges(ctx, frc)).filter((change) => !before.includes(change) && !others?.has(change));
  } catch (error) {
    if (error instanceof Stopping) throw error;
    throwIfStopping(name);
    appendEvent(frc.repo, ctx.now(), { event: 'clone-not-read', fr: frc.id, detail: `after ${name}: ${redact(errorText(error))}` });
    return;
  }
  if (added.length === 0) return;
  for (const change of added) control.cycleChanges?.add(change);
  appendEvent(frc.repo, ctx.now(), { event: 'clone-changed', fr: frc.id, detail: `${name}: ${redact(changesLine(added))}` });
  if (readFrState(frc.repo, frc.id)) updateFrState(frc.repo, frc.id, (s) => ({ ...s, cloneChangedBy: name }));
}

/** The last lines of an output, for messages and briefs (ADR-004 §2.7: at most 200 from CI). */
export function tail(text: string, lines: number): string {
  const all = text.replace(/\n$/, '').split('\n');
  return all.length <= lines ? all.join('\n') : [`[… ${all.length - lines} earlier lines in the log]`, ...all.slice(-lines)].join('\n');
}
