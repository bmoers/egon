// The GitHub commands of the core: reserve, block, merge-gate, merge, finish. All but
// merge-gate write and are refused inside a session; push, PR, comment and merge are the
// core's (ADR-002 §2).
import { readFileSync } from 'node:fs';
import { frIdArg, parse } from '../args.ts';
import type { Command } from '../cli.ts';
import type { Ctx } from '../context.ts';
import { branchesElsewhere } from '../elsewhere.ts';
import { EXIT, Refused, runIt, step, UsageError } from '../errors.ts';
import { readyFrAt } from '../frctx.ts';
import { connect } from '../github/identity.ts';
import { whoIsHere } from '../instance.ts';
import { MESSAGES } from '../i18n.ts';
import { LOCAL_PATH, operationOf } from '../local.ts';
import { parseProfile, PROFILE_PATH, type Profile } from '../profile.ts';
import { overlapNote, queueView } from '../queue.ts';
import { fetchOrigin, loadBaseProfile, locateRepo, remoteFrBranches, type Repo } from '../repo.ts';
import { readHalt, withLock } from '../runstate.ts';
import { readFrState, readProfileSnapshot } from '../state.ts';
import { block as blockFr, finishBlock, readBlockState } from '../steps/block.ts';
import { finish as finishFr, leftLine } from '../steps/finish.ts';
import { mergeGate, type GateInput } from '../steps/gate.ts';
import { merge as mergePr } from '../steps/merge.ts';
import { reserve as reserveFr } from '../steps/reserve.ts';
import { baseProtection, requiredChecksOf } from '../github/ci.ts';
import { loadFrSet } from '../store.ts';
import type { GitHub } from '../github/client.ts';

/** The profile that holds for an FR: its snapshot when a run started it, else the base's. */
async function profileFor(ctx: Ctx, repo: Repo, id: string): Promise<Profile> {
  const snapshot = readProfileSnapshot(repo, id);
  if (snapshot) return parseProfile(snapshot.toString('utf8'), `run state of ${id}: ${PROFILE_PATH}`);
  return (await loadBaseProfile(ctx, repo)).profile;
}

/** What the gate needs for the FR's open PR: the blocking PR if there is one, else the code PR. */
async function gateInput(ctx: Ctx, repo: Repo, gh: GitHub, id: string): Promise<Omit<GateInput, 'requiredChecks'> & { body: string }> {
  const profile = await profileFor(ctx, repo, id);
  await fetchOrigin(ctx, repo, await gh.gitEnv());
  const fr = await readyFrAt(ctx, repo, `origin/${profile.base}`, profile, id);
  const blocked = readBlockState(repo, id);
  if (blocked) {
    return { kind: 'blocking', number: blocked.pr.number, head: blocked.sha, fr, profile, body: `Blocks feature request ${id} (stop condition ${blocked.condition}).` };
  }
  const state = readFrState(repo, id);
  if (!state?.pr || !state.reviewed) throw new Refused(`FR ${id} has no published PR with a review result`);
  return { kind: 'code', number: state.pr.number, head: state.reviewed.sha, fr, profile, state, body: `Completes feature request ${id}: ${fr.meta.title}.` };
}

/** Someone else's FR under take: mine (ADR-013 §2.3), with the ways on. */
function notMine(id: string, owner: string): Refused {
  return new Refused(`FR ${id} is ${owner}'s (ready_by), and this checkout takes only its person's FRs and those without ready_by (take: mine)`, {
    steps: [
      step(`Let this checkout take every eligible FR, with a line \`take: all\` in ${LOCAL_PATH}.`),
      step(`Or hand it over with a pull request that changes the FR's \`ready_by\`.`),
      step('Or build it yourself, in a conversation:', `egon implement start ${id}`),
    ],
  });
}

export const reserve: Command = {
  name: 'reserve',
  usage: 'reserve <id>',
  summary: 'start an FR: reserve fr/<id> on origin, worktree, run state, setup',
  writes: true,
  async run(ctx, args) {
    const id = frIdArg(parse('reserve', args, {}, { min: 1, max: 1 }).positionals[0]);
    const repo = await locateRepo(ctx);
    return withLock(repo, 'reserve', ctx.now(), async () => {
      const halt = readHalt(repo);
      if (halt) throw new Refused(`the queue has been halted since ${halt.at} (FR ${halt.fr}: ${halt.reason})`, runIt('Once the cause is fixed, lift the halt:', 'egon resume'));
      await fetchOrigin(ctx, repo);
      const { profile, ref } = await loadBaseProfile(ctx, repo);
      // One at a time per instance (ADR-013 §2.6): what another instance reserved holds nothing here.
      const remote = await remoteFrBranches(ctx, repo);
      // Asked once, for the queue and for the reservation alike (FR 0025); take: mine without a login refuses.
      const here = await whoIsHere(ctx, repo);
      const { instance } = here;
      const elsewhere = await branchesElsewhere(ctx, repo, remote, profile.base, instance);
      // A step of the core, not a person in a conversation: take holds, as in a run (ADR-013 §2.3).
      const set = await loadFrSet(ctx, repo, ref, profile);
      const view = queueView(set, remote, new Set(elsewhere.map((f) => f.id)), here.take === 'mine' ? here.login : undefined);
      if (view.inProgress.length > 0) throw new Refused(`FR ${view.inProgress.join(', ')} is in progress; one at a time`);
      const theirs = view.others.find((o) => o.id === id);
      if (theirs) throw notMine(id, theirs.by);
      // One that overlaps an FR built elsewhere waits in a run; named by a person, it is taken (ADR-013 §2.6).
      const overlaps = view.overlapping.find((o) => o.id === id)?.with;
      if (!view.eligible.includes(id) && !overlaps) throw new Refused(`FR ${id} cannot be taken now`, runIt('See why:', 'egon next'));
      const gh = await connect(ctx, repo, profile);
      const r = await reserveFr(ctx, repo, gh, profile, id, undefined, instance);
      if (!r.reserved) throw new Refused(r.reason);
      if (overlaps) ctx.out.print(overlapNote(id, overlaps));
      ctx.out.print(`reserved fr/${id}; worktree ${r.frc.worktree}`);
      return EXIT.ok;
    });
  },
};

export const block: Command = {
  name: 'block',
  usage: 'block <id> --condition <n> --evidence <file> [--needed <text>]',
  summary: 'block an FR: open the blocking PR, then close its own PR and put its work away',
  writes: true,
  async run(ctx, args) {
    const { flags, positionals } = parse(
      'block',
      args,
      { condition: { type: 'string' }, evidence: { type: 'string' }, needed: { type: 'string' } },
      { min: 1, max: 1 },
    );
    const id = frIdArg(positionals[0]);
    const condition = flags['condition'];
    const evidenceFile = flags['evidence'];
    if (typeof condition !== 'string' || typeof evidenceFile !== 'string') {
      throw new UsageError('block needs --condition and --evidence');
    }
    const evidence = readFileSync(evidenceFile, 'utf8');
    const needed = typeof flags['needed'] === 'string' ? flags['needed'] : 'A person changes the FR and moves it back to ready/.';
    const repo = await locateRepo(ctx);
    return withLock(repo, 'block', ctx.now(), async () => {
      const profile = await profileFor(ctx, repo, id);
      const gh = await connect(ctx, repo, profile);
      await fetchOrigin(ctx, repo, await gh.gitEnv());
      const fr = await readyFrAt(ctx, repo, `origin/${profile.base}`, profile, id);
      const r = await blockFr(ctx, repo, gh, profile, fr, { condition, evidence, needed });
      ctx.out.print(`blocking PR ${r.pr.url}${r.keptBranch ? `; the work stays on ${r.keptBranch}` : ''}`);
      return EXIT.ok;
    });
  },
};

export const mergeGateCommand: Command = {
  name: 'merge-gate',
  usage: 'merge-gate <id> [--json]',
  summary: "check the FR's open PR against every condition of the merge gate",
  writes: false,
  async run(ctx, args) {
    const { flags, positionals } = parse('merge-gate', args, { json: { type: 'boolean' } }, { min: 1, max: 1 });
    const id = frIdArg(positionals[0]);
    const repo = await locateRepo(ctx);
    const profile = await profileFor(ctx, repo, id);
    const gh = await connect(ctx, repo, profile);
    const { body: _body, ...input } = await gateInput(ctx, repo, gh, id);
    const requiredChecks = requiredChecksOf(await baseProtection(gh, profile.base), profile);
    const r = await mergeGate(ctx, repo, gh, { ...input, requiredChecks });
    if (flags['json'] === true) {
      ctx.out.print(JSON.stringify({ verdict: r.verdict, reasons: r.reasons, checks: r.checks }, null, 2));
    } else {
      for (const reason of r.reasons) ctx.out.print(`[${reason.verdict}] ${reason.message}`);
      ctx.out.print(`${input.kind} PR #${input.number}: ${r.verdict}`);
    }
    return r.verdict === 'ok' ? EXIT.ok : EXIT.refused;
  },
};

export const merge: Command = {
  name: 'merge',
  usage: 'merge <id>',
  summary: 'merge the open PR of an FR after the gate: squash, --match-head-commit',
  writes: true,
  async run(ctx, args) {
    const id = frIdArg(parse('merge', args, {}, { min: 1, max: 1 }).positionals[0]);
    const repo = await locateRepo(ctx);
    return withLock(repo, 'merge', ctx.now(), async () => {
      const profile = await profileFor(ctx, repo, id);
      const gh = await connect(ctx, repo, profile);
      const { body, ...input } = await gateInput(ctx, repo, gh, id);
      const outcome = await mergePr(ctx, repo, gh, input, body);
      if (outcome.merged) {
        ctx.out.print(`merged #${input.number} as ${outcome.sha}`);
        return EXIT.ok;
      }
      if (outcome.waitingApproval) {
        ctx.out.print(`waiting for a person's merge: ${outcome.reason}`);
        return EXIT.refused;
      }
      for (const reason of outcome.gate.reasons) ctx.out.print(`[${reason.verdict}] ${reason.message}`);
      ctx.out.print(`not merged: ${outcome.gate.verdict}`);
      return EXIT.refused;
    });
  },
};

export const finish: Command = {
  name: 'finish',
  usage: 'finish <id>',
  summary: 'after the merge: remove worktree and branches, report the owner checklist',
  writes: true,
  async run(ctx, args) {
    const id = frIdArg(parse('finish', args, {}, { min: 1, max: 1 }).positionals[0]);
    const repo = await locateRepo(ctx);
    return withLock(repo, 'finish', ctx.now(), async () => {
      const profile = await profileFor(ctx, repo, id);
      const gh = await connect(ctx, repo, profile);
      if (readBlockState(repo, id)) {
        await finishBlock(ctx, repo, gh, id);
        ctx.out.print(`blocking PR of ${id} cleaned up; run state archived`);
        return EXIT.ok;
      }
      const r = await finishFr(ctx, repo, gh, profile, id);
      if (r.kept) ctx.out.print(MESSAGES.en.commitsKept(r.kept));
      if (r.left) ctx.out.print(`${MESSAGES.en.leftWork(id, leftLine(r.left, MESSAGES.en.stayed))}\n  next: ${MESSAGES.en.leftWorkNext(operationOf(repo) === 'autonomous')}`);
      ctx.out.print(r.afterMerge ? `finished ${id}. After the merge, from the owner checklist:\n${r.afterMerge}` : `finished ${id}`);
      return EXIT.ok;
    });
  },
};
