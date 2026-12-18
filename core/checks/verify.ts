// The core's own checks after a build session (ADR-004 §2.4 no. 3). The core establishes
// itself that `verify` is green: command from the profile, exit code, commit, clean tree.
// Findings go to the next fix round; a changed agent configuration is stop condition 6 and is
// kept apart, because it never goes into a fix round.
import { existsSync } from 'node:fs';
import type { Ctx } from '../context.ts';
import { execProfileCommand, tail, type ExecResult } from '../exec.ts';
import type { FrContext } from '../frctx.ts';
import { updateFrState } from '../state.ts';
import { agentConfigChanges } from './agent-config.ts';
import { commitProblems } from './commits.ts';
import { changedPaths, existsAt, head, mergeBase, uncommitted } from './range.ts';
import { workCommits } from '../reservation.ts';
import { donePath, scopeViolations } from './scope.ts';
import { workState } from '../work.ts';

export type FindingSource = 'clean' | 'commits' | 'scope' | 'verify';

export interface Finding {
  readonly source: FindingSource;
  readonly message: string;
}

export interface VerifyResult {
  /** HEAD the checks ran on. */
  readonly sha: string;
  /** For the next fix round. Empty: verified. */
  readonly findings: readonly Finding[];
  /** Agent configuration the branch changed: stop condition 6, never a fix round. */
  readonly agentConfig: readonly string[];
  readonly testsCommit?: string;
  readonly exec?: ExecResult;
}

/** Lines of `verify` output that go into a finding (the full output is in the log). */
const OUTPUT_LINES = 200;

export async function verifyFr(ctx: Ctx, frc: FrContext): Promise<VerifyResult> {
  const { worktree } = frc;
  const sha = await head(ctx, worktree);
  const base = await mergeBase(ctx, worktree, frc.baseRef);
  const findings: Finding[] = [];

  const agentConfig = await agentConfigChanges(ctx, worktree, base, frc.state?.agentConfigBaseline);

  // What the session left uncommitted lies in its clone (ADR-010 §2.4), and the core's worktree
  // must not hold anything of its own either.
  const inClone = existsSync(frc.work) ? (await workState(ctx, frc)).changes : [];
  if (inClone.length > 0) {
    findings.push({ source: 'clean', message: `the clone has uncommitted changes; commit or remove them: ${inClone.slice(0, 20).join(', ')}` });
  }
  const inCore = await uncommitted(ctx, worktree);
  if (inCore.length > 0) {
    findings.push({ source: 'clean', message: `the core's worktree ${worktree} has changes nobody committed; a person must remove them: ${inCore.slice(0, 20).join(', ')}` });
  }
  const dirty = [...inClone, ...inCore];

  // The reservation the branch starts at is the core's, not the FR's work (ADR-013 §2.4).
  const { commits, reservation } = await workCommits(ctx, worktree, frc.baseRef, frc.id);
  const reserved = frc.state?.reservation?.sha;
  if (reserved !== undefined && reservation !== reserved) {
    findings.push({ source: 'commits', message: `the branch does not start at its reservation ${reserved.slice(0, 7)} any more: the branch history was rewritten` });
  }
  for (const problem of commitProblems(commits)) findings.push({ source: 'commits', message: problem });
  const testsCommit = commits[0]?.sha;
  const known = frc.state?.testsCommit;
  if (known !== undefined && testsCommit !== known) {
    findings.push({
      source: 'commits',
      message: `the tests commit was ${known.slice(0, 7)} and is now ${testsCommit?.slice(0, 7) ?? 'gone'}: the branch history was rewritten`,
    });
  }

  const changes = await changedPaths(ctx, worktree, base, 'HEAD');
  const done = donePath(frc.fr, frc.profile);
  const doneBytes = changes.some((c) => c.path === done)
    ? await ctx.git.bytes(['show', `HEAD:${done}`], { cwd: worktree })
    : undefined;
  // The person changed the FR's text since the last finalize (ADR-012 §2.2): done/ still has the
  // old one, and finalize writes it anew right after this check.
  // Only the text: a done/ file that was not moved there is still refused.
  const frOnBase = await existsAt(ctx, worktree, base, frc.fr.path);
  const moved = changes.some((c) => c.path === done && c.status === 'A') && (!frOnBase || changes.some((c) => c.path === frc.fr.path && c.status === 'D'));
  const rewrite = frc.state?.conversation !== undefined && frc.state.finalized === undefined && moved;
  for (const v of scopeViolations(changes, frc.fr, frc.profile, doneBytes, frOnBase)) {
    if (rewrite && v.path === done) continue;
    findings.push({ source: 'scope', message: `${v.path}: ${v.reason}` });
  }

  let exec: ExecResult | undefined;
  if (dirty.length === 0) {
    if (frc.profile.commands.verify === '') {
      findings.push({ source: 'verify', message: 'commands.verify is empty in the profile; the FR cannot be verified' });
    } else {
      exec = await execProfileCommand(ctx, frc, 'verify');
      if (!exec.ok) {
        findings.push({
          source: 'verify',
          message: `verify failed (${exec.ended}) at ${sha.slice(0, 7)}; log: ${exec.log}\n${tail(exec.output, OUTPUT_LINES)}`,
        });
      }
    }
  }

  if (findings.length === 0 && agentConfig.length === 0 && frc.state) {
    updateFrState(frc.repo, frc.id, (s) => ({
      ...s,
      ...(s.testsCommit === undefined && testsCommit !== undefined ? { testsCommit } : {}),
      verified: { sha, at: ctx.now().toISOString() },
    }));
  }
  return {
    sha,
    findings,
    agentConfig,
    ...(testsCommit === undefined ? {} : { testsCommit }),
    ...(exec === undefined ? {} : { exec }),
  };
}
