// egon implement <start|exec|finish|cancel> <id>
//
// An FR built in a person's own Claude Code conversation (ADR-012), the commands /egon:implement
// calls. `start` reserves it as `egon run` does and makes the clone the conversation works in;
// `exec` runs setup, verify or uat there as a session's `egon exec` does; `finish` hands it over
// and drives it on with the steps of `egon run` as far as they go now, never waiting (CI, an
// approval: call it again later); `cancel` lets it go. Each holds the lock, exec too: while
// `egon run` runs, they refuse.
import { frIdArg, parse } from '../args.ts';
import { ConsoleChannel } from '../channels.ts';
import type { Command } from '../cli.ts';
import type { Ctx } from '../context.ts';
import { EXIT, Refused, UsageError, type ExitCode } from '../errors.ts';
import { openFr } from '../frctx.ts';
import { uatTimeoutMs } from '../cycle.ts';
import { connect } from '../github/identity.ts';
import { hasStage } from '../profile.ts';
import { overlapNote } from '../queue.ts';
import { loadLocal } from '../local.ts';
import { loadBaseProfile, locateRepo, type Repo } from '../repo.ts';
import { defaultDeps, finishConversation, type ConversationResult } from '../run.ts';
import { withLock } from '../runstate.ts';
import { personWait, readFrState, type FrState, type NextRound } from '../state.ts';
import { cancelConversation, startConversation } from '../steps/implement.ts';
import { followCore } from '../work.ts';
import { execFor, executable } from './exec.ts';
import { personMessages } from './run.ts';

const ACTIONS = ['start', 'exec', 'finish', 'cancel'] as const;

export const implement: Command = {
  name: 'implement',
  usage: 'implement start <id> | exec <id> <setup|verify|uat> | finish <id> [--summary <text>] | cancel <id>',
  summary: 'build an FR in your own conversation (ADR-012): start, run its commands, hand it over, or cancel',
  writes: true,
  async run(ctx, args) {
    const { flags, positionals } = parse('implement', args, { summary: { type: 'string' } }, { min: 2, max: 3 });
    const action = positionals[0] ?? '';
    if (!(ACTIONS as readonly string[]).includes(action)) throw new UsageError(`implement takes ${ACTIONS.join(', ')}; not '${action}'`);
    const id = frIdArg(positionals[1]);
    if (action !== 'exec' && positionals.length > 2) throw new UsageError(`implement ${action} takes one FR ID`);
    if (action !== 'finish' && flags['summary'] !== undefined) throw new UsageError('--summary goes with implement finish');
    const repo = await locateRepo(ctx);
    // exec too: it moves the clone and the core's worktree, which a running egon run may be at.
    return withLock(repo, `implement ${action}`, ctx.now(), async () => {
      if (action === 'exec') return execute(ctx, repo, id, positionals[2]);
      if (action === 'start') return start(ctx, repo, id);
      if (action === 'cancel') return cancel(ctx, repo, id);
      const summary = flags['summary'];
      return finish(ctx, repo, id, typeof summary === 'string' ? summary : undefined);
    });
  },
};

async function start(ctx: Ctx, repo: Repo, id: string): Promise<ExitCode> {
  const { profile } = await loadBaseProfile(ctx, repo);
  const gh = await connect(ctx, repo, profile);
  const { frc, started, whose, overlaps } = await startConversation(ctx, repo, gh, profile, id);
  const state = readFrState(repo, id);
  if (whose) ctx.out.print(`FR ${id} is ${whose}'s (ready_by): you named it, so it is built here all the same.`);
  if (overlaps) ctx.out.print(overlapNote(id, overlaps));
  ctx.out.print(started ? `FR ${id} is reserved and built in this conversation: fr/${id} on origin, the clone below.` : `FR ${id} is built in a conversation already; nothing changed.`);
  ctx.out.print(`FR file: ${state?.conversation?.local ?? state?.conversation?.path ?? frc.fr.path}`);
  ctx.out.print(`clone (work here, commit here): ${frc.work}`);
  ctx.out.print(`base: origin/${frc.profile.base} at ${(state?.baseSha ?? '').slice(0, 7)}`);
  // With the stage local, one `exec uat` runs the whole cycle and takes longer than a command's default (ADR-004 §2.2).
  if (hasStage(frc.profile, 'local')) ctx.out.print(`timeout for egon implement exec ${id} uat: ${uatTimeoutMs(frc.profile)} ms, the Bash tool's timeout for that call`);
  ctx.out.print(`commands: egon implement exec ${id} <setup|verify|uat>; hand it over: egon implement finish ${id} --summary "<how it was built>"; give it up: egon implement cancel ${id}`);
  return EXIT.ok;
}

async function execute(ctx: Ctx, repo: Repo, id: string, name: string | undefined): Promise<ExitCode> {
  if (name === undefined) throw new UsageError('implement exec takes an FR ID and a command: setup, verify or uat');
  const command = executable(name);
  if (command === 'pr') throw new UsageError('implement exec runs setup, verify or uat; the core runs pr itself, with the review\'s title');
  const state = readFrState(repo, id);
  if (!state?.conversation) throw new Refused(`FR ${id} is not built in a conversation here`);
  const frc = await openFr(ctx, id, repo);
  // The clone follows the core first (finalize, a catch-up); the person's commits stay.
  await followCore(ctx, frc);
  return execFor(ctx, frc, command);
}

async function cancel(ctx: Ctx, repo: Repo, id: string): Promise<ExitCode> {
  const { profile } = await loadBaseProfile(ctx, repo);
  const gh = await connect(ctx, repo, profile);
  const r = await cancelConversation(ctx, repo, gh, id);
  ctx.out.print(`FR ${id} is let go: fr/${id} is gone from origin${r.closed.length > 0 ? `, PR #${r.closed.join(', #')} closed` : ''}; the FR stays where it was.`);
  if (r.keptBranch) ctx.out.print(`its commits stay on the local branch ${r.keptBranch}`);
  ctx.out.print(`run state: ${r.archive}`);
  return EXIT.ok;
}

async function finish(ctx: Ctx, repo: Repo, id: string, summary: string | undefined): Promise<ExitCode> {
  const m = await personMessages(ctx, repo, loadLocal(repo).settings);
  const deps = defaultDeps(ctx, repo, [new ConsoleChannel(ctx, m)], (profile) => connect(ctx, repo, profile), m);
  const result = await finishConversation(ctx, repo, deps, id, summary);
  const handed = result.handed;
  ctx.out.print(handed ? `handed over: round ${handed.round} at ${handed.sha.slice(0, 7)}${handed.textChanged ? ', with the FR text as it is in the checkout' : ''}` : `its pull request is merged: no hand-over, the steps after the merge`);
  return report(ctx, id, readFrState(repo, id), result);
}

/** Where the FR stands after `finish`, for the person and the conversation. */
export function report(ctx: Ctx, id: string, state: FrState | undefined, r: ConversationResult): ExitCode {
  const say = (line: string) => ctx.out.print(line);
  if (!state || state.status === 'complete') {
    say(`FR ${id} is merged and finished.`);
    return EXIT.ok;
  }
  if (r.waits) {
    const pr = state.pr ? ` (${state.pr.url})` : '';
    say(`FR ${id} waits${pr}: for CI, a deployment or the checks after the merge. Nothing to do now; call egon implement finish ${id} again in a few minutes.`);
    return EXIT.ok;
  }
  switch (r.end) {
    case 'conversation': {
      const next = state.next;
      if (!next) {
        say(`FR ${id} waits for a hand-over in round ${state.fixRound}.`);
        return EXIT.refused;
      }
      say(`FR ${id} is back with you, fix round ${state.fixRound}:`);
      for (const line of findingLines(next)) say(line);
      if (state.conflict) say(`The merge of origin/${state.base} is open in the clone: resolve ${state.conflict.files.join(', ')}, commit the merge, then hand it over again.`);
      say(`Fix it in the clone, commit, then: egon implement finish ${id}`);
      return EXIT.refused;
    }
    case 'waiting_approval': {
      const merge = personWait(state)?.needs === 'merge';
      say(`FR ${id} waits for ${merge ? "a person's merge" : 'an approval'}: ${r.message}${state.pr ? ` (${state.pr.url})` : ''}. Call egon implement finish ${id} again after the ${merge ? 'merge' : 'approval'}.`);
      return EXIT.ok;
    }
    case 'idle':
      say(`FR ${id} goes on with the next step; call egon implement finish ${id} again.`);
      return EXIT.ok;
    default:
      say(`FR ${id}: ${r.end}: ${r.message}`);
      return EXIT.failed;
  }
}

/** The findings of a round as lines, as a build session's brief names them. */
export function findingLines(next: NextRound): string[] {
  const lines: string[] = [];
  for (const f of next.findings) lines.push(`- ${f.level} (${f.source}, ${f.where}): ${f.text}`);
  for (const s of next.scope) lines.push(`- scope: ${s}`);
  for (const q of next.quoted) {
    lines.push(`- ${q.title}${q.link ? ` (${q.link})` : ''}:`);
    for (const l of q.text.trim().split('\n').slice(-40)) lines.push(`    ${l}`);
  }
  if (next.conflict) lines.push(`- merging the base at ${next.conflict.base.slice(0, 7)} conflicts in ${next.conflict.files.join(', ')}`);
  return lines;
}
