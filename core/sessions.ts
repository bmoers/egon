// Sessions (ADR-002): `claude -p` child processes of the core with a fixed slash command. The
// flags are not restored on `--resume`, so every start and every resume gets all of them
// again. This module builds the flags and reads the output; it decides nothing about the FR.
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Failure } from './errors.ts';
import { MODEL_NAME, type Effort, type PermissionMode } from './profile.ts';
import type { Repo } from './repo.ts';
import type { TokenUsage } from './state.ts';

/**
 * Sessions have no own way to GitHub (ADR-002 §2): deny rules win over any allow, from any
 * settings level, in every mode, and must be passed again on every resume. They hold the
 * straight way only: `git -C <dir> push` and `bash -c '…'` get through (test/live/probes.ts,
 * CLAUDE.md). That gap is accepted (ADR-002 §2.5, H1); the separate macOS user closes it.
 */
export const DENY_RULES = ['Bash(gh *)', 'Bash(git push *)', 'Bash(git tag *)', 'Bash(git remote *)'] as const;

/**
 * Claude Code's own directory for the sessions of one project (Boris, 01.12.2026), attended:
 * stable across runs, or `--resume` does not find the transcripts; under `.egon/`, which setup
 * puts into `.git/info/exclude`. Autonomous, it lies in the agent's home (agent.ts). With it, no user setting, user CLAUDE.md, user rule or stored
 * login of the owner reaches a session; the long-lived token is required.
 */
export function sessionConfigDir(repo: Repo): string {
  return join(repo.main, '.egon', 'claude');
}

/**
 * The core's commands that write (GitHub, run state, repository). They refuse inside a session
 * (EGON_SESSION), and the deny rules block them as well (Boris, 01.12.2026). A test keeps
 * this list equal to the commands with `writes: true`. Both are nets a session can step around
 * (`env -u`, `bash -c`); what holds is the run lock: every writing command takes it, `run`
 * keeps it while a session runs and checks afterwards that it is still its own. `ready` is the
 * one that does not: it touches no run state, only a branch and pull request of its own, and a
 * session's environment has no way to GitHub to push it (ADR-002 §2.5).
 */
export const WRITING_COMMANDS = ['run', 'resume', 'update', 'sync', 'ready', 'implement', 'specs', 'design', 'render', 'cleanup', 'host', 'app-key', 'secret', 'reserve', 'block', 'finish', 'verify', 'finalize', 'merge'] as const;

/**
 * What a subagent is told when it reaches for StructuredOutput. No single quote: the hook's
 * command puts the script in single quotes for the shell.
 */
export const SUBAGENT_OUTPUT_REFUSAL = 'StructuredOutput is for the session itself, not for a subagent or a forked skill. Give your result back as plain text.';

/**
 * The hook's script, for `node -e`: it refuses a StructuredOutput call that comes from a
 * subagent (its input carries `agent_id`, docs: hooks) with exit code 2, set as `exitCode` so the
 * reason on stderr is written before node ends (a pipe is asynchronous on macOS). Since Claude Code
 * 2.1.340 a forked skill such as `/code-review` has the session's StructuredOutput and may end
 * with it; its result then never reaches the session, which gets only "Skill execution
 * completed" (checked live, 2026-12-12, CLAUDE.md). The session's own call has no `agent_id`.
 */
export const SUBAGENT_OUTPUT_HOOK = `let d="";process.stdin.on("data",(c)=>{d+=c}).on("end",()=>{if(JSON.parse(d).agent_id){process.stderr.write(${JSON.stringify(SUBAGENT_OUTPUT_REFUSAL)});process.exitCode=2}})`;

/** An agent's ID or type as the hook writes it into a mark's name (its `w`). */
export function markId(v: string): string {
  return v.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 64) || 'unknown';
}

/**
 * The hook's script, for `node -e`: it marks every subagent that stops with an empty file
 * `<agent_type>.<agent_id>.text`, or `.silent` when it ended without a text answer, in the folder
 * EGON_SUBAGENTS names; the core reads the names after the session. Its input has
 * `last_assistant_message`, the text of the subagent's final response (docs: hooks; since Claude
 * Code 2.1.47); without text, the field was absent (checked live, 2026-12-12, 2.1.346). A block
 * of the stop did not make a forked skill go on, so the hook only marks. A `.text` mark shows
 * the hook ran at all. Nothing but the names reaches the core.
 */
export const SUBAGENT_TEXT_HOOK = `const fs=require("fs"),path=require("path");let d="";process.stdin.on("data",(c)=>{d+=c}).on("end",()=>{const i=JSON.parse(d),m=i.last_assistant_message,dir=process.env.EGON_SUBAGENTS;const w=(v)=>String(v??"").replace(/[^A-Za-z0-9_-]/g,"-").slice(0,64)||"unknown";if(dir)fs.writeFileSync(path.join(dir,w(i.agent_type)+"."+w(i.agent_id)+(typeof m==="string"&&m.trim()!==""?".text":".silent")),"")})`;

type HookEntry = { readonly type: 'command'; readonly command: string };

export interface SessionSettings {
  readonly permissions: { readonly deny: string[] };
  readonly hooks: {
    readonly PreToolUse: readonly { readonly matcher: string; readonly hooks: readonly HookEntry[] }[];
    readonly SubagentStop: readonly { readonly hooks: readonly HookEntry[] }[];
  };
}

/**
 * The content of the file passed with `--settings`. The transcripts in `configDir` hold FR
 * text and code of every session: no session reads or edits them with the file tools. Rules
 * take an absolute path as `//path`; `configDir` must be a real path (no symlink in it). The
 * hooks keep a subagent's result in text (SUBAGENT_OUTPUT_HOOK) and mark a subagent that gave
 * none (SUBAGENT_TEXT_HOOK). They run the core's own node (hookNode): a
 * lookup on the PATH would go through a version manager's shim in the session's worktree, which
 * may pick the project's node or fail, and a hook that fails does not refuse.
 */
export function sessionSettings(configDir: string, pluginRoot?: string, node = hookNode()): SessionSettings {
  const dir = `/${configDir.replace(/\/+$/, '')}/**`;
  const core = WRITING_COMMANDS.flatMap((name) => [
    ...(pluginRoot ? [`Bash(${pluginRoot.replace(/\/+$/, '')}/bin/egon ${name} *)`] : []),
    `Bash(egon ${name} *)`,
  ]);
  return {
    permissions: { deny: [...DENY_RULES, ...core, `Read(${dir})`, `Edit(${dir})`] },
    hooks: {
      PreToolUse: [{ matcher: 'StructuredOutput', hooks: [{ type: 'command', command: `${shellWord(node)} -e '${SUBAGENT_OUTPUT_HOOK}'` }] }],
      SubagentStop: [{ hooks: [{ type: 'command', command: `${shellWord(node)} -e '${SUBAGENT_TEXT_HOOK}'` }] }],
    },
  };
}

/**
 * The node the hooks run: the core's own, by a path that survives an upgrade where Homebrew gives
 * one. Homebrew installs a formula in `<prefix>/Cellar/<formula>/<version>/` and links
 * `<prefix>/opt/<formula>` to the current version; an upgrade removes the old version (`man
 * brew`, unless HOMEBREW_NO_INSTALL_CLEANUP), so a hook bound to the Cellar path would find no
 * node after the night's upgrade while an FR is open, and the review would fail. The `opt` link is
 * taken only while it leads to this very node; anything else keeps `execPath`.
 */
export function hookNode(execPath = process.execPath): string {
  const cellar = /^(.+)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/.exec(execPath);
  if (!cellar) return execPath;
  const link = `${cellar[1]}/opt/${cellar[2]}/bin/node`;
  try {
    return realpathSync(link) === realpathSync(execPath) ? link : execPath;
  } catch {
    // No link, or the node is gone already: the exact path, as before.
    return execPath;
  }
}

/** One word for `sh`, in single quotes. */
function shellWord(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

export interface LaunchFlags {
  /** `--plugin-dir`, repeated; the plugin's own root first. */
  readonly pluginDirs: readonly string[];
  /** Path of the file with sessionSettings(). */
  readonly settingsFile: string;
  readonly permissionMode: PermissionMode;
  readonly model: string;
  readonly effort: Effort;
  /** JSON Schema of the session's final status (`--json-schema`). */
  readonly schema: object;
}

/** A new session under an ID the core chose, or a resumed one. */
/**
 * A new session, the same one again, or a new one that continues another: `continue` forks the
 * session `from` under the ID `sessionId`, so it knows what that one knew and has a transcript,
 * a log and a cost of its own (ADR-004 §2.7; live, 2026-12-18).
 */
export type Launch = { readonly kind: 'start' | 'resume'; readonly sessionId: string } | { readonly kind: 'continue'; readonly sessionId: string; readonly from: string };

/**
 * The argument list of `claude`; the prompt goes first, so no variadic flag can take it.
 *
 * - `stream-json`: the `init` event says what the session loaded (plugins, MCP servers, CLI
 *   version), which the core records; the `result` event carries the status.
 * - `--setting-sources project`: no user settings (the owner's plugins and hooks) and no
 *   `settings.local.json` (per person, not in git); `--settings` still applies (Boris,
 *   01.12.2026).
 * - `--strict-mcp-config` without `--mcp-config`: no MCP server at all, until a profile field
 *   allows the project's.
 */
/** A session ID as it goes onto the command line: the core's are UUIDs; letters, digits and dashes, never a leading dash. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

export function claudeArgs(prompt: string, launch: Launch, flags: LaunchFlags): string[] {
  // The last guard before the command line: the model comes from the profile or the FR's
  // build, both checked when read; an FR edited on the base after it started is read again.
  if (!MODEL_NAME.test(flags.model)) throw new Failure(`'${flags.model}' is not a model name; no session starts with it`);
  // The IDs come from the core and from its run state, a file: never something that reads as a
  // flag, whatever that file holds.
  for (const id of [launch.sessionId, ...(launch.kind === 'continue' ? [launch.from] : [])]) {
    if (!SESSION_ID.test(id)) throw new Failure(`'${id}' is not a session ID; no session starts with it`);
  }
  return [
    '-p',
    prompt,
    launch.kind === 'resume' ? '--resume' : '--session-id',
    launch.sessionId,
    // The fork of another session: it runs under the ID above and leaves that one as it is.
    ...(launch.kind === 'continue' ? ['--resume', launch.from, '--fork-session'] : []),
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    JSON.stringify(flags.schema),
    '--setting-sources',
    'project',
    '--strict-mcp-config',
    '--settings',
    flags.settingsFile,
    ...flags.pluginDirs.flatMap((dir) => ['--plugin-dir', dir]),
    '--permission-mode',
    flags.permissionMode,
    '--model',
    flags.model,
    '--effort',
    flags.effort,
  ];
}

/** What the session loaded, from the `init` event; recorded per session, shown by doctor. */
export interface SessionInit {
  readonly cliVersion: string;
  readonly model: string;
  readonly permissionMode: string;
  readonly apiKeySource: string;
  /** Name and source (`<name>@inline` for --plugin-dir, `<name>@builtin` for Claude Code's own). */
  readonly plugins: readonly { readonly name: string; readonly source: string }[];
  readonly mcpServers: readonly string[];
  /** Skills and agents by name; a plugin's carry its prefix (`egon:build`). */
  readonly skills: readonly string[];
  readonly agents: readonly string[];
  readonly slashCommands: readonly string[];
  /** Directory of auto memory, when it is on. */
  readonly autoMemory: string | undefined;
}

/**
 * What a session loaded beyond the plugin itself and Claude Code's built-ins: other plugins,
 * prefixed skills or agents of another plugin, any MCP server. Skills and agents without a
 * prefix are built-in or the project's own (agent configuration, changed by a human only).
 */
export function unexpectedLoad(init: SessionInit, plugin = 'egon'): string[] {
  const own = (name: string) => !name.includes(':') || name.startsWith(`${plugin}:`);
  return [
    ...init.plugins.filter((p) => p.source !== `${plugin}@inline` && !p.source.endsWith('@builtin')).map((p) => `plugin ${p.source || p.name}`),
    ...init.skills.filter((name) => !own(name)).map((name) => `skill ${name}`),
    ...init.agents.filter((name) => !own(name)).map((name) => `agent ${name}`),
    ...init.mcpServers.map((name) => `MCP server ${name}`),
  ];
}

/** What the core reads from the `result` event of a session. */
export interface SessionResult {
  readonly sessionId: string;
  /** Judge by this, never by `subtype` (a 401 comes back as subtype success). */
  readonly isError: boolean;
  readonly subtype: string;
  /** Absent when the run ended without a valid status: Failed. */
  readonly structured: unknown;
  readonly tokens: number | undefined;
  /** By kind; from modelUsage, which counts forked skills such as /code-review (usage does not). */
  readonly usage: TokenUsage | undefined;
  readonly costUsd: number | undefined;
  /**
   * The figures are totals over the session's whole history, its earlier runs and, for a fork,
   * its parent's: they come from `modelUsage` (live, 2026-12-18). False when they are this run's
   * own, from `usage`.
   */
  readonly cumulative: boolean;
  /** How long this call ran (`duration_ms`): a session's time without waiting for an answer. */
  readonly durationMs: number | undefined;
  readonly denials: readonly { readonly tool: string; readonly input: unknown }[];
  /** The final text, for the log only. */
  readonly text: string;
}

/** A tool call of the session with the start of what came back (for logs and probes). */
export interface ToolCall {
  readonly tool: string;
  /** The command for Bash, the path for file tools, else the input as JSON. */
  readonly target: string;
  readonly output: string;
  readonly error: boolean;
  /** Made by a subagent or a forked skill: its event has a `parent_tool_use_id` (docs: headless). */
  readonly subagent: boolean;
  /** Its tool_result arrived. */
  readonly answered: boolean;
  /** For the Skill tool: the skill and its arguments, from the call's input. */
  readonly skill?: { readonly name: string; readonly args: string };
}

export interface SessionOutput {
  readonly init: SessionInit | undefined;
  readonly result: SessionResult | undefined;
  readonly tools: readonly ToolCall[];
  /** Subagents and forked skills that ran: the distinct `parent_tool_use_id` of `assistant` and `user` events. */
  readonly subagentRuns: number;
  /**
   * Subagents of the Agent tool whose last tool call was `SubagentHandback` with a message,
   * answered with success, by their ID as the hook's mark carries it (`markId`). Their last message
   * is that call, not text, so the hook marks them `.silent` although the report reached the
   * session (live, 2026-12-14, Claude Code 2.1.332: an `Explore` of `/security-review`).
   */
  readonly handedBack: readonly string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isObj).map((x) => str(x['name'])) : []);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function readInit(e: Obj): SessionInit {
  const memory = isObj(e['memory_paths']) ? e['memory_paths']['auto'] : undefined;
  return {
    cliVersion: str(e['claude_code_version']),
    model: str(e['model']),
    permissionMode: str(e['permissionMode']),
    apiKeySource: str(e['apiKeySource']),
    plugins: Array.isArray(e['plugins']) ? e['plugins'].filter(isObj).map((p) => ({ name: str(p['name']), source: str(p['source']) })) : [],
    mcpServers: names(e['mcp_servers']),
    skills: strings(e['skills']),
    agents: strings(e['agents']),
    slashCommands: strings(e['slash_commands']),
    autoMemory: typeof memory === 'string' && memory !== '' ? memory : undefined,
  };
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Tokens by kind and the cost of a result. `modelUsage` (per model) counts forked skills and
 * subagents; `usage` does not (seen live: a review with /code-review, 01.12.2026). `usage`
 * and `total_cost_usd` only when modelUsage is missing.
 */
function usageOf(e: Obj): { usage: TokenUsage; costUsd: number | undefined; cumulative: boolean } | undefined {
  const models = isObj(e['modelUsage']) ? Object.values(e['modelUsage']).filter(isObj) : [];
  if (models.length > 0) {
    return {
      usage: {
        input: models.reduce((s, m) => s + num(m['inputTokens']), 0),
        cacheRead: models.reduce((s, m) => s + num(m['cacheReadInputTokens']), 0),
        cacheWrite: models.reduce((s, m) => s + num(m['cacheCreationInputTokens']), 0),
        output: models.reduce((s, m) => s + num(m['outputTokens']), 0),
      },
      costUsd: models.reduce((s, m) => s + num(m['costUSD']), 0),
      cumulative: true,
    };
  }
  const u = e['usage'];
  if (!isObj(u)) return undefined;
  return {
    usage: { input: num(u['input_tokens']), cacheRead: num(u['cache_read_input_tokens']), cacheWrite: num(u['cache_creation_input_tokens']), output: num(u['output_tokens']) },
    costUsd: typeof e['total_cost_usd'] === 'number' ? e['total_cost_usd'] : undefined,
    cumulative: false,
  };
}

export function totalTokens(u: TokenUsage): number {
  return u.input + u.cacheRead + u.cacheWrite + u.output;
}

function readResult(e: Obj): SessionResult | undefined {
  if (typeof e['session_id'] !== 'string') return undefined;
  const denials = Array.isArray(e['permission_denials']) ? e['permission_denials'].filter(isObj) : [];
  const used = usageOf(e);
  return {
    sessionId: e['session_id'],
    // Missing counts as an error: only an explicit false is a run that worked.
    isError: e['is_error'] !== false,
    subtype: str(e['subtype']),
    structured: e['structured_output'],
    tokens: used ? totalTokens(used.usage) : undefined,
    usage: used?.usage,
    costUsd: used?.costUsd,
    cumulative: used?.cumulative ?? false,
    durationMs: typeof e['duration_ms'] === 'number' ? e['duration_ms'] : undefined,
    denials: denials.map((d) => ({ tool: str(d['tool_name']), input: d['tool_input'] })),
    text: str(e['result']),
  };
}

/**
 * Several results in one process: a session that started a subagent in the background sends its
 * structured output, and when the subagent ends, Claude Code goes on and sends another result
 * without it (live, 2026-12-02, egon.works FR 0002: the review counted as Failed, twice). The
 * answer is the result that carries `structured_output` (the last one that does); modelUsage and
 * total_cost_usd add up over the process, so the last result has the totals; duration_ms is per
 * result and adds up; denials from every result count.
 */
function mergeResults(before: SessionResult, now: SessionResult): SessionResult {
  const answered = now.structured !== undefined || before.structured === undefined ? now : before;
  const duration = (before.durationMs ?? 0) + (now.durationMs ?? 0);
  return {
    ...answered,
    tokens: now.tokens ?? before.tokens,
    usage: now.usage ?? before.usage,
    costUsd: now.costUsd ?? before.costUsd,
    cumulative: now.usage ? now.cumulative : before.cumulative,
    durationMs: before.durationMs === undefined && now.durationMs === undefined ? undefined : duration,
    denials: [...before.denials, ...now.denials],
  };
}

/** Reads the stdout of `--output-format stream-json --verbose`: one JSON event per line. */
export function parseStream(stdout: string): SessionOutput {
  let init: SessionInit | undefined;
  let result: SessionResult | undefined;
  const parents = new Set<string>();
  const calls = new Map<string, { tool: string; target: string; output: string; error: boolean; subagent: boolean; answered: boolean; skill?: { name: string; args: string } }>();
  // Each subagent's last tool call, and the SubagentHandback calls that delivered a report.
  const lastCall = new Map<string, string>();
  // SubagentHandback calls with a message, by call ID: the tool call that started the agent.
  const handbacks = new Map<string, string>();
  const delivered = new Set<string>();
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      // A line that is not an event (a crash message): the caller logs stdout as it is.
      continue;
    }
    if (!isObj(e)) continue;
    // Only a message of a subagent or forked skill counts as one that ran (docs: Agent SDK,
    // SDKAssistantMessage and SDKUserMessage carry it for that). A `tool_progress` heartbeat of a
    // long tool call in the session carries that call's ID as its parent_tool_use_id, and no
    // subagent ran (live, 2026-12-15, Claude Code 2.1.345: a Bash call of `egon exec verify`).
    if ((e['type'] === 'assistant' || e['type'] === 'user') && str(e['parent_tool_use_id']) !== '') parents.add(str(e['parent_tool_use_id']));
    if (e['type'] === 'system' && e['subtype'] === 'init') init = readInit(e);
    if (e['type'] === 'result') {
      const now = readResult(e);
      if (now) result = result ? mergeResults(result, now) : now;
    }
    const content = isObj(e['message']) ? e['message']['content'] : undefined;
    if (!Array.isArray(content)) continue;
    for (const item of content.filter(isObj)) {
      if (item['type'] === 'tool_use') {
        const input = isObj(item['input']) ? item['input'] : {};
        const target = str(input['command']) || str(input['file_path']) || str(input['path']) || JSON.stringify(input);
        const tool = str(item['name']);
        if (str(e['agent_id']) !== '') lastCall.set(str(e['agent_id']), str(item['id']));
        if (tool === 'SubagentHandback' && str(input['message']).trim() !== '') handbacks.set(str(item['id']), str(e['parent_tool_use_id']));
        calls.set(str(item['id']), {
          tool,
          target,
          output: '',
          error: false,
          subagent: str(e['parent_tool_use_id']) !== '',
          answered: false,
          ...(tool === 'Skill' ? { skill: { name: str(input['skill']), args: str(input['args']) } } : {}),
        });
      }
      if (item['type'] === 'tool_result') {
        const call = calls.get(str(item['tool_use_id']));
        if (!call) continue;
        const text = typeof item['content'] === 'string' ? item['content'] : JSON.stringify(item['content']);
        call.output = text.slice(0, 400);
        call.error = item['is_error'] === true;
        call.answered = true;
        if (call.tool === 'SubagentHandback' && !call.error && handbackSucceeded(item['content'])) delivered.add(str(item['tool_use_id']));
      }
    }
  }
  // A subagent handed its report back when its last tool call was a SubagentHandback with a
  // message that Claude Code answered with success, and it was started by the Agent tool, whose
  // result, without an error, points the session at the report (live, 2026-12-14). Not a forked skill: the session
  // gets only "Skill execution completed" there, and whether a handback reaches it is unchecked.
  const handedBack = [...lastCall]
    .filter(([, id]) => {
      const parent = calls.get(handbacks.get(id) ?? '');
      return delivered.has(id) && (parent?.tool === 'Agent' || parent?.tool === 'Task') && parent.answered && !parent.error;
    })
    .map(([agent]) => markId(agent));
  return { init, result, tools: [...calls.values()], subagentRuns: parents.size, handedBack };
}

/** The answer to a SubagentHandback call says `success: true` (live: `{"success":true,…}`). */
function handbackSucceeded(content: unknown): boolean {
  const texts = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter(isObj).map((c) => str(c['text'])) : [];
  return texts.some((text) => {
    try {
      const answer: unknown = JSON.parse(text);
      return isObj(answer) && answer['success'] === true;
    } catch {
      return false;
    }
  });
}
