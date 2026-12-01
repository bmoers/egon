// Profile commands (ADR-004 §2.1). They run in the FR's worktree with EGON_FR and
// EGON_WORKTREE, under limits.command_minutes, in an environment built anew without a way
// to GitHub, git hosts or cloud logins (env.ts): what `verify` executes is code the FR
// brought. Sessions call them through `egon exec`.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ctx } from './context.ts';
import { commandEnv, isolation } from './env.ts';
import type { FrContext } from './frctx.ts';
import type { CommandName } from './profile.ts';
import { head, uncommitted } from './checks/range.ts';
import { logDir, readFrState, updateFrState, type CommandRecord } from './state.ts';
import { describeEnd } from './wrap/proc.ts';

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

/** How many records of profile commands the run state keeps per FR. */
const KEEP_RECORDS = 50;

export async function execProfileCommand(
  ctx: Ctx,
  frc: FrContext,
  name: CommandName,
  extraEnv: Readonly<Record<string, string>> = {},
): Promise<ExecResult> {
  const command = frc.profile.commands[name];
  const sha = await head(ctx, frc.worktree);
  const clean = (await uncommitted(ctx, frc.worktree)).length === 0;
  if (command === '') {
    return { name, command, skipped: true, exitCode: 0, timedOut: false, ok: true, output: '', log: '', sha, clean, ended: 'not set' };
  }
  const env = commandEnv(ctx.config, frc.profile.envPass, await isolation(ctx, frc.repo), {
    ...extraEnv,
    EGON_FR: frc.id,
    EGON_WORKTREE: frc.worktree,
  });
  const started = ctx.now();
  // `exec 2>&1` first, so the log keeps stdout and stderr in the order they were written.
  const result = await ctx.runShell(`exec 2>&1\n${command}`, {
    cwd: frc.worktree,
    env,
    timeoutMs: frc.profile.limits.commandMinutes * 60_000,
  });
  const stamp = started.toISOString().replace(/[:.]/g, '-');
  const log = join(logDir(frc.repo, frc.id), `${name}-${stamp}.log`);
  const ended = describeEnd(result);
  writeFileSync(
    log,
    `$ ${command}\n# fr ${frc.id}, commit ${sha}${clean ? '' : ' (uncommitted changes)'}, ${started.toISOString()}\n\n${result.stdout}${result.stderr}\n# ${ended}\n`,
    { mode: 0o600 },
  );
  const ok = result.code === 0 && !result.timedOut;
  if (readFrState(frc.repo, frc.id)) {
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
    output: result.stdout + result.stderr,
    log,
    sha,
    clean,
    ended,
  };
}

/** The last lines of an output, for messages and briefs (ADR-004 §2.7: at most 200 from CI). */
export function tail(text: string, lines: number): string {
  const all = text.replace(/\n$/, '').split('\n');
  return all.length <= lines ? all.join('\n') : [`[… ${all.length - lines} earlier lines in the log]`, ...all.slice(-lines)].join('\n');
}
