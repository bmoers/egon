// Command line of the core: `egon <command> [args]`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appKey } from './commands/app-key.ts';
import { brief } from './commands/brief.ts';
import { cleanup } from './commands/cleanup.ts';
import { hostCommand } from './commands/host.ts';
import { doctor } from './commands/doctor.ts';
import { exec } from './commands/exec.ts';
import { finalize } from './commands/finalize.ts';
import { block, finish, merge, mergeGateCommand, reserve } from './commands/github.ts';
import { next } from './commands/next.ts';
import { notifyTest } from './commands/notify-test.ts';
import { telegramCommand } from './commands/telegram.ts';
import { resume } from './commands/resume.ts';
import { update } from './commands/update.ts';
import { id, ready } from './commands/ready.ts';
import { run } from './commands/run.ts';
import { scope } from './commands/scope.ts';
import { status } from './commands/status.ts';
import { validate } from './commands/validate.ts';
import { verify } from './commands/verify.ts';
import { watch } from './commands/watch.ts';
import { weakening } from './commands/weakening.ts';
import { createContext, type Ctx } from './context.ts';
import { EgonError, EXIT, type ExitCode } from './errors.ts';
import { originToken } from './github/identity.ts';

export interface Command {
  readonly name: string;
  /** One line for `egon help`. */
  readonly summary: string;
  readonly usage: string;
  /**
   * Writes to GitHub, the run state or the repository. Such commands refuse to run inside a
   * session (EGON_SESSION set); the deny rules of the session block them as well.
   */
  readonly writes: boolean;
  run(ctx: Ctx, args: string[]): Promise<ExitCode>;
}

/** Every command of the core, grouped as in docs/whats-next.md; `help` lists them in this order. */
export const commands: readonly Command[] = [
  // Flow
  run,
  status,
  watch,
  resume,
  update,
  id,
  ready,
  doctor,
  cleanup,
  hostCommand(),
  notifyTest,
  telegramCommand(),
  appKey,
  // FR
  validate,
  next,
  reserve,
  block,
  finish,
  // Sessions
  brief,
  // Checks
  exec,
  scope,
  weakening,
  verify,
  // Completion
  finalize,
  mergeGateCommand,
  merge,
];

export function pluginVersion(ctx: Ctx): string {
  const manifest = JSON.parse(
    readFileSync(join(ctx.config.pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8'),
  ) as { version?: unknown };
  return typeof manifest.version === 'string' ? manifest.version : 'unknown';
}

function help(ctx: Ctx, registry: readonly Command[]): void {
  const width = Math.max(0, ...registry.map((c) => c.usage.length));
  const lines = registry.map((c) => `  ${c.usage.padEnd(width)}  ${c.summary}`);
  ctx.out.print(
    ['usage: egon <command> [args]', '', 'commands:', ...lines, '', 'egon --version'].join(
      '\n',
    ),
  );
}

export async function main(
  argv: readonly string[],
  ctx: Ctx = createContext(),
  registry: readonly Command[] = commands,
): Promise<ExitCode> {
  const [name, ...args] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    help(ctx, registry);
    return name === undefined ? EXIT.usage : EXIT.ok;
  }
  if (name === '--version' || name === 'version') {
    ctx.out.print(pluginVersion(ctx));
    return EXIT.ok;
  }
  const command = registry.find((c) => c.name === name);
  if (!command) {
    ctx.out.error(`egon: unknown command '${name}'; see 'egon help'`);
    return EXIT.usage;
  }
  if (command.writes && ctx.config.session !== '') {
    ctx.out.error(
      `egon ${name}: refused inside a session (${ctx.config.session}); only the core runs it`,
    );
    return EXIT.refused;
  }
  // Autonomous, the core user has no gh login: git reaches origin with the app's token
  // (ADR-010 §2.2). Inside a session origin is the core's repository, and the key unreadable.
  if (ctx.config.session === '') ctx.git.useToken(originToken(ctx));
  try {
    return await command.run(ctx, args);
  } catch (error) {
    if (error instanceof EgonError) {
      ctx.out.error(`egon ${name}: ${error.message}`);
      return error.exitCode;
    }
    ctx.out.error(`egon ${name}: unexpected error\n${(error as Error).stack ?? String(error)}`);
    return EXIT.failed;
  }
}
