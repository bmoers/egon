// One real session, as egon's sessions run (ADR-010 §2.4): as the agent, with its Claude
// configuration, the core's settings and isolation, Haiku at low effort, structured output and no
// tool. `egon doctor --live` runs it, and so does an autonomous run after a new claude (§2.10).
import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { agentEnv, agentOf, asAgent } from './agent.ts';
import type { Ctx } from './context.ts';
import { claudeEnv, isolation } from './env.ts';
import { operationOf, type LocalSettings } from './local.ts';
import type { Profile } from './profile.ts';
import type { Repo } from './repo.ts';
import { claudeArgs, parseStream, sessionSettings, unexpectedLoad } from './sessions.ts';
import { shareRunState, stateDirOf, stateModes } from './state.ts';

export interface LiveSession {
  /** The session answered with its status. */
  readonly ok: boolean;
  /** It answered, and loaded more than egon and Claude Code's built-ins. */
  readonly unexpected: readonly string[];
  readonly detail: string;
}

export async function liveSession(ctx: Ctx, r: Repo, profile: Profile, local: LocalSettings, token: string): Promise<LiveSession> {
  const agent = agentOf(ctx, r, local);
  const configDir = agent.claudeConfigDir;
  if (!agent.user) mkdirSync(configDir, { recursive: true });
  // The agent reads it, as a session's (ADR-010 §2.4); what a version before left private is
  // opened, as egon run does.
  if (operationOf(r) === 'autonomous') shareRunState(r);
  const settingsFile = join(stateDirOf(r, r.stateDir), 'doctor-settings.json');
  writeFileSync(settingsFile, JSON.stringify(sessionSettings(join(realpathSync(dirname(configDir)), basename(configDir)), ctx.config.pluginRoot)), { mode: stateModes(r).file });
  const env = agentEnv(agent, claudeEnv(ctx.config, profile.envPass, await isolation(ctx, r), { token, configDir, compactWindow: profile.sessions.compactWindow }, { EGON_SESSION: 'doctor' }));
  const schema = { type: 'object', properties: { status: { enum: ['done'] } }, required: ['status'], additionalProperties: false };
  const args = claudeArgs('Reply with the final status done. Use no tool.', { kind: 'start', sessionId: randomUUID() }, {
    pluginDirs: [ctx.config.pluginRoot],
    settingsFile,
    permissionMode: 'dontAsk',
    model: 'haiku',
    effort: 'low',
    schema,
  });
  const result = await ctx.claude.run(args, { cwd: agent.user ? agent.workDir : r.main, env, timeoutMs: 180_000, ...asAgent(agent) });
  const out = parseStream(result.stdout);
  const unexpected = out.init ? unexpectedLoad(out.init) : ['no init event'];
  if (!out.result || out.result.isError) {
    return { ok: false, unexpected, detail: `the session failed: ${out.result?.text.slice(0, 200) ?? result.stderr.trim().slice(0, 200)}` };
  }
  return {
    ok: true,
    unexpected,
    detail: `answered; apiKeySource ${out.init?.apiKeySource ?? '?'}, plugins ${out.init?.plugins.map((x) => x.source).join(', ') ?? '?'}${out.result.costUsd === undefined ? '' : `, ${out.result.costUsd.toFixed(3)} USD`}${unexpected.length > 0 ? `; beyond egon: ${unexpected.join(', ')}` : ''}`,
  };
}
