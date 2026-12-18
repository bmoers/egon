// Command line of the core: `egon <command> [args]`.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appKey } from './commands/app-key.ts';
import { brief } from './commands/brief.ts';
import { cleanup } from './commands/cleanup.ts';
import { hostCommand } from './commands/host.ts';
import { implement } from './commands/implement.ts';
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
import { specs } from './commands/specs.ts';
import { render } from './commands/render.ts';
import { design } from './commands/design.ts';
import { sync } from './commands/sync.ts';
import { run } from './commands/run.ts';
import { scope } from './commands/scope.ts';
import { secret } from './commands/secret.ts';
import { status } from './commands/status.ts';
import { validate } from './commands/validate.ts';
import { verify } from './commands/verify.ts';
import { watch } from './commands/watch.ts';
import { weakening } from './commands/weakening.ts';
import { createContext, type Ctx } from './context.ts';
import { EgonError, EXIT, type ErrorTurn, type ExitCode } from './errors.ts';
import { Stopping } from './wrap/proc.ts';
import { originToken } from './github/identity.ts';
import { shellWord, wrap, yourTurn, type Turn } from './text.ts';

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
  sync,
  id,
  ready,
  implement,
  specs,
  design,
  render,
  doctor,
  cleanup,
  hostCommand(),
  notifyTest,
  telegramCommand(),
  appKey,
  secret,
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

/**
 * The groups of `egon help`, for a person: what they use every day first, what only the core and
 * its sessions run last. A command in none of them goes to the end.
 */
const HELP_GROUPS: readonly { readonly title: string; readonly names: readonly string[] }[] = [
  { title: 'Every day', names: ['run', 'status', 'watch', 'next', 'sync', 'id', 'ready', 'implement', 'validate'] },
  { title: 'Setup and maintenance', names: ['doctor', 'specs', 'design', 'render', 'update', 'cleanup', 'resume', 'notify-test', 'secret', 'telegram', 'app-key'] },
  { title: 'Autonomous on this Mac (the shortcut calls sudo)', names: ['host'] },
  { title: 'For the core and its sessions, not for people', names: ['reserve', 'block', 'finish', 'brief', 'exec', 'scope', 'weakening', 'verify', 'finalize', 'merge-gate', 'merge'] },
];

/** The width of `egon help`: a terminal of 80 columns never wraps it. */
const HELP_WIDTH = 80;

/** One command: each form of its usage on a line of its own, the summary below, wrapped. */
function helpOf(c: Command): string[] {
  const forms = c.usage.split(' | ').map((form) => (form.startsWith(`${c.name} `) || form === c.name ? form : `${c.name} ${form}`));
  return [...forms.map((form) => `  ${form}`), ...wrap(c.summary, '      ', HELP_WIDTH)];
}

function help(ctx: Ctx, registry: readonly Command[]): void {
  const grouped = HELP_GROUPS.map((g) => ({ title: g.title, commands: g.names.flatMap((n) => registry.filter((c) => c.name === n)) }));
  const rest = registry.filter((c) => !HELP_GROUPS.some((g) => g.names.includes(c.name)));
  const groups = [...grouped, { title: 'Other', commands: rest }].filter((g) => g.commands.length > 0);
  const lines = ['usage: egon <command> [args]'];
  for (const g of groups) lines.push('', g.title, ...g.commands.flatMap(helpOf));
  ctx.out.print([...lines, '', 'egon --version'].join('\n'));
}

/** An error's turn as the block shows it: with `again`, the step that runs the command again. */
export function turnOf(turn: ErrorTurn, argv: readonly string[]): Turn {
  const { again, ...rest } = turn;
  if (!again) return rest;
  return { ...rest, steps: [...rest.steps, { say: 'Then run the command again:', copy: [['egon', ...argv].map(shellWord).join(' ')] }] };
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
    // Stopped by a signal: shutdown.ts says so and ends the process; the work it cut off is no
    // error of the command.
    if (error instanceof Stopping) return error.exitCode;
    if (error instanceof EgonError) {
      ctx.out.error(`egon ${name}: ${error.message}`);
      if (error.turn) ctx.out.error(yourTurn(turnOf(error.turn, [name, ...args])).join('\n'));
      return error.exitCode;
    }
    ctx.out.error(`egon ${name}: unexpected error\n${(error as Error).stack ?? String(error)}`);
    return EXIT.failed;
  }
}
