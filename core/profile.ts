// The project profile `.claude/egon.md` (ADR-003 §2.2). The core reads it from
// origin/<base>, never from an FR branch or the working tree (see repo.ts).
import { deployUrlProblem } from './deploy-url.ts';
import { allowProblem, BASE_VARS, reservation, reservedName } from './env.ts';
import { UsageError } from './errors.ts';
import { splitFrontmatter } from './frontmatter.ts';
import { isAgentConfig, touchesEntryProblem } from './touches.ts';
import { isMap, parseYaml, type YamlValue } from './yaml.ts';

export const PROFILE_PATH = '.claude/egon.md';

/** From loose to strict (ADR-003 §2.2). */
export const PERMISSION_MODES = ['bypassPermissions', 'auto', 'acceptEdits', 'dontAsk'] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** An area in a monorepo (ADR-003 §2.3), kebab-case like the title in an FR's file name. */
export const AREA_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export type Effort = (typeof EFFORTS)[number];

export const ROLES = ['pick', 'build', 'review'] as const;
export type Role = (typeof ROLES)[number];

export const COMMAND_NAMES = [
  'setup',
  'verify',
  'pr',
  'up',
  'down',
  'uat',
  'post_merge',
  'report',
] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];

/** The test stages a project may have, in this order (ADR-004 §2.2). */
export const TEST_STAGES = ['local', 'remote'] as const;
export type TestStage = (typeof TEST_STAGES)[number];

/** Whether the profile has this test stage. */
export function hasStage(profile: Pick<Profile, 'testEnv'>, stage: TestStage): boolean {
  return profile.testEnv.includes(stage);
}


/** The keys of the profile as a tree; a leaf is null. The parser and PROFILE_KEYS read it. */
type KeyTree = { readonly [key: string]: KeyTree | null };
const leaves = (names: readonly string[]): KeyTree => Object.fromEntries(names.map((n) => [n, null]));
const KEY_TREE: KeyTree = {
  base: null,
  paths: leaves(['features', 'specs', 'design', 'builds', 'reviews']),
  areas: null,
  test_env: null,
  deploy_environment: null,
  deploy_url: null,
  uat_secrets: null,
  instance: leaves(['cpus', 'memory', 'disk']),
  design: leaves(['viewports', 'themes']),
  commands: leaves(COMMAND_NAMES),
  lockfiles: null,
  weakening_patterns: null,
  env_pass: null,
  env_allow: null,
  local_env: null,
  merge: null,
  required_checks: null,
  identity: null,
  implement: null,
  language: null,
  permission_mode: null,
  sessions: {
    ...Object.fromEntries(ROLES.map((role) => [role, leaves(['model', 'effort'])])),
    build_allowed: leaves(['model', 'effort']),
    build_allowed_by_agent: leaves(['model', 'effort']),
    compact_window: null,
  },
  limits: leaves(['fix_rounds', 'session_minutes', 'command_minutes', 'ci_minutes', 'deploy_minutes', 'post_merge_minutes', 'answer_hours']),
  review: leaves(['code_review', 'low_max', 'medium_max']),
};

function flatten(tree: KeyTree, prefix: string): string[] {
  return Object.entries(tree).flatMap(([key, child]) => {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    return [path, ...(child ? flatten(child, path) : [])];
  });
}

/**
 * Every key the profile accepts, as dotted paths, maps and leaves (FR 0010): what /egon:setup
 * walks through, and what the template has to name (test/templates.test.ts).
 */
export const PROFILE_KEYS: readonly string[] = flatten(KEY_TREE, '');

/** The keys a map of the profile accepts: '' for the top level, else its dotted path. */
function keysUnder(path: string): string[] {
  let node: KeyTree | null | undefined = KEY_TREE;
  for (const part of path === '' ? [] : path.split('.')) node = node?.[part];
  // A path the tree does not have is a mistake in this file, not in a profile.
  if (!node) throw new Error(`profile.ts: no map ${path} in the key tree`);
  return Object.keys(node);
}

export interface RoleSettings {
  readonly model: string;
  readonly effort: Effort;
}

/** Levels of /code-review the core may choose; never max or ultra (ADR-004 §2.6). */
export const CODE_REVIEW_LEVELS = ['low', 'medium', 'high'] as const;
export type CodeReviewLevel = (typeof CODE_REVIEW_LEVELS)[number];

/**
 * The level of /code-review: fixed, or `auto` by the size of the diff, counted without the
 * features path and the lockfiles: up to lowMax lines low, up to mediumMax medium, above
 * high (Boris, 01.12.2026).
 */
export interface ReviewSettings {
  readonly codeReview: 'auto' | CodeReviewLevel;
  readonly lowMax: number;
  readonly mediumMax: number;
}

export interface Limits {
  readonly fixRounds: number;
  readonly sessionMinutes: number;
  readonly commandMinutes: number;
  readonly ciMinutes: number;
  /** With remote: from the CI's checks to a successful deployment (ADR-004 §2.2). */
  readonly deployMinutes: number;
  readonly postMergeMinutes: number;
  readonly answerHours: number;
}

/**
 * The values of `merge` (ADR-006 §2.1). The two unprotected ones let the core merge on a base
 * without protection by its own gate; on a protected base they behave as `auto`.
 */
export const MERGE_MODES = ['auto', 'manual', 'auto-unprotected', 'auto-unprotected-codeowners'] as const;
export type MergeMode = (typeof MERGE_MODES)[number];

export function isUnprotectedMerge(merge: MergeMode): merge is 'auto-unprotected' | 'auto-unprotected-codeowners' {
  return merge === 'auto-unprotected' || merge === 'auto-unprotected-codeowners';
}

export interface Profile {
  readonly base: string;
  /** `specs`: the specs of what the system does today (ADR-011), or `off`. */
  /** `design`: the design system and the screens of FRs (ADR-007 §2.1), or `off`. */
  readonly paths: { readonly features: string; readonly specs: string; readonly design: string; readonly builds: 'off'; readonly reviews: 'off' };
  /** How the screens are rendered (ADR-007 §2.1): every viewport in every theme. */
  readonly design: DesignSettings;
  /** The areas of a monorepo (ADR-003 §2.3); empty: the status folders have no subfolders. */
  readonly areas: readonly string[];
  /** The test stages (ADR-004 §2.2); empty for `none`. */
  readonly testEnv: readonly TestStage[];
  /** With remote: the GitHub environment the CI/CD deploys to (ADR-004 §2.2). */
  readonly deployEnvironment: string;
  /** With remote: the origins a test system may have (deploy-url.ts). */
  readonly deployUrl: readonly string[];
  /** With remote: names of the secrets only the remote `uat` gets (ADR-004 §2.2). */
  readonly uatSecrets: readonly string[];
  /** With local: `up` runs in Docker, and what one instance needs there; absent for a plain process. */
  readonly instance?: Instance;
  readonly commands: Readonly<Record<CommandName, string>>;
  readonly lockfiles: readonly string[];
  readonly weakeningPatterns: readonly string[];
  /** Names of variables profile commands and sessions get from the machine (env.ts). */
  readonly envPass: readonly string[];
  /** Reserved names of the cloud and registry groups the person allows by name (ADR-002 §2.5, FR 0021). */
  readonly envAllow: readonly string[];
  /** Files the project's local setup reads (`.env`), copied into every clone (ADR-004 §2.2, FR 0021). */
  readonly localEnv: readonly string[];
  readonly merge: MergeMode;
  /**
   * Checks the gate wants on the head, completed and green, by the name of their check run:
   * the CI job's, as a ruleset names it, not `CI / ci (pull_request)` as the PR page shows it
   * (ADR-006 §2.1); at least one with the unprotected values, none with auto and manual.
   */
  readonly requiredChecks: readonly string[];
  readonly identity: 'user' | 'app';
  /** Whether a person may build an FR in their own conversation, `/egon:implement` (ADR-012 §2.9). */
  readonly implement: 'on' | 'off';
  readonly language: string;
  readonly permissionMode: PermissionMode;
  readonly sessions: Readonly<Record<Role, RoleSettings>> & {
    /** What an FR of a person may choose with `build`; a list with values limits it, none leaves it open. */
    readonly buildAllowed: BuildLimit;
    /** The same for an FR egon writes (ADR-009): its own lists, each by default build_allowed's. */
    readonly buildAllowedByAgent: BuildLimit;
    /** How full a session's context gets before Claude Code compacts it, in tokens; `auto`: Claude Code's own default. */
    readonly compactWindow: CompactWindow;
  };
  readonly limits: Limits;
  readonly review: ReviewSettings;
  /** The text after the frontmatter: project instructions for the sessions. */
  readonly instructions: string;
}

/** What an FR may choose for its build: a list per kind, or none for no limit. */
export interface BuildLimit {
  readonly model?: readonly string[];
  readonly effort?: readonly Effort[];
}

/** The limit for an FR of this origin (ADR-003, ADR-009). */
export function buildLimitOf(profile: Profile, origin: 'owner' | 'agent'): BuildLimit {
  return origin === 'agent' ? profile.sessions.buildAllowedByAgent : profile.sessions.buildAllowed;
}

export const DEFAULT_SESSIONS: Readonly<Record<Role, RoleSettings>> = {
  pick: { model: 'sonnet', effort: 'medium' },
  build: { model: 'opus', effort: 'high' },
  review: { model: 'opus', effort: 'high' },
};

/** A token count, or `auto` for the default Claude Code tunes per model. */
export type CompactWindow = number | 'auto';

/**
 * The whole window of today's models: a session never compacts on its way. Claude Code's own
 * default changed without notice in 2.1.334, from about 1M to about 400k for Sonnet and Opus,
 * for `claude -p` too; a summary loses what failed and what the review has seen (Boris,
 * 2026-12-09). Claude Code caps it at the model's window.
 */
export const DEFAULT_COMPACT_WINDOW = 1_000_000;
/** Claude Code raises anything smaller to this, with a warning. */
const MIN_COMPACT_WINDOW = 100_000;
const COMPACT_WINDOW = /^([1-9][0-9]{0,8})([kKmM]?)$/;

/** A window as the profile writes it: 1M, 400k, 150000. */
export function formatCompactWindow(window: CompactWindow): string {
  if (window === 'auto') return 'auto';
  if (window % 1_000_000 === 0) return `${window / 1_000_000}M`;
  return window % 1_000 === 0 ? `${window / 1_000}k` : String(window);
}

const DEFAULT_LIMITS: Limits = {
  fixRounds: 2,
  sessionMinutes: 120,
  commandMinutes: 30,
  ciMinutes: 60,
  deployMinutes: 30,
  postMergeMinutes: 30,
  answerHours: 24,
};

export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

export interface DesignSettings {
  readonly viewports: readonly Viewport[];
  readonly themes: readonly Theme[];
}

export const DEFAULT_DESIGN: DesignSettings = { viewports: [{ width: 1280, height: 800 }, { width: 390, height: 844 }], themes: ['light'] };
const VIEWPORT = /^([1-9][0-9]{1,4})x([1-9][0-9]{1,4})$/;

/** `1280x800`, as an image's name and the profile write it. */
export function viewportName(v: Viewport): string {
  return `${v.width}x${v.height}`;
}

function parseDesign(f: Fields, value: YamlValue | undefined): DesignSettings {
  const raw = f.map(value, 'design', keysUnder('design'));
  const listed = f.stringList(raw['viewports'], 'design.viewports');
  const viewports: Viewport[] = [];
  for (const entry of listed) {
    const m = VIEWPORT.exec(entry);
    if (!m) f.problem('design.viewports', `'${entry}' is not a viewport: <width>x<height>, such as 1280x800`);
    else if (viewports.some((v) => viewportName(v) === entry)) f.problem('design.viewports', `'${entry}' is named twice`);
    else viewports.push({ width: Number(m[1]), height: Number(m[2]) });
  }
  const themes: Theme[] = [];
  for (const entry of f.stringList(raw['themes'], 'design.themes')) {
    if (!(THEMES as readonly string[]).includes(entry)) f.problem('design.themes', `'${entry}' is not a theme: light or dark`);
    else if (themes.includes(entry as Theme)) f.problem('design.themes', `'${entry}' is named twice`);
    else themes.push(entry as Theme);
  }
  return { viewports: viewports.length > 0 ? viewports : DEFAULT_DESIGN.viewports, themes: themes.length > 0 ? themes : DEFAULT_DESIGN.themes };
}

/** What one instance of the project needs in Docker (ADR-003 §2.2, ADR-010 §2.12), in MiB. */
export interface Instance {
  readonly cpus: number;
  readonly memoryMiB: number;
  readonly diskMiB: number;
}

export const DEFAULT_INSTANCE: Instance = { cpus: 1, memoryMiB: 1024, diskMiB: 10 * 1024 };
const MIN_INSTANCE: Instance = { cpus: 1, memoryMiB: 256, diskMiB: 1024 };
const SIZE = /^([1-9][0-9]{0,6})(MiB|GiB)$/;

/** A size as the profile and Lima write it: `1GiB` where it is whole, else `1536MiB`. */
export function formatSize(mib: number): string {
  return mib % 1024 === 0 ? `${mib / 1024}GiB` : `${mib}MiB`;
}

function parseInstance(f: Fields, value: YamlValue | undefined): Instance | undefined {
  if (value === undefined || value === '') return undefined;
  const raw = f.map(value, 'instance', keysUnder('instance'));
  // Without any value, as the template names it, it is no instance: up needs no Docker.
  if (Object.values(raw).every((v) => v === '' || v === undefined)) return undefined;
  const size = (key: 'memory' | 'disk', fallback: number, min: number): number => {
    const v = raw[key];
    if (v === undefined || v === '') return fallback;
    const m = typeof v === 'string' ? SIZE.exec(v) : null;
    const mib = m ? Number(m[1]) * (m[2] === 'GiB' ? 1024 : 1) : 0;
    if (mib >= min) return mib;
    f.problem(`instance.${key}`, `must be a size of at least ${formatSize(min)}, in MiB or GiB, such as ${formatSize(fallback)}`);
    return fallback;
  };
  const cpus = f.positiveInt(raw['cpus'], 'instance.cpus', DEFAULT_INSTANCE.cpus);
  if (cpus > 64) f.problem('instance.cpus', 'must be at most 64');
  return {
    cpus: Math.max(cpus, MIN_INSTANCE.cpus),
    memoryMiB: size('memory', DEFAULT_INSTANCE.memoryMiB, MIN_INSTANCE.memoryMiB),
    diskMiB: size('disk', DEFAULT_INSTANCE.diskMiB, MIN_INSTANCE.diskMiB),
  };
}

/** The name of a secret of `uat`: an environment variable (ADR-004 §2.2). */
export const UAT_SECRET_NAME = /^[A-Z_][A-Z0-9_]*$/;

/** Model names go to `claude --model` as one argument; never something that reads as a flag. */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._[\]-]*$/;
const BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)[A-Za-z0-9._/-]+$/;

/**
 * Reads typed values out of a parsed YAML map and collects every problem, so one run of
 * `validate` or `doctor` names all of them.
 */
export class Fields {
  readonly problems: string[] = [];
  readonly #source: string;

  constructor(source: string) {
    this.#source = source;
  }

  problem(key: string, message: string): void {
    this.problems.push(`${this.#source}: ${key} ${message}`);
  }

  map(value: YamlValue | undefined, key: string, known: readonly string[]): Record<string, YamlValue> {
    if (value === undefined || value === '') return {};
    if (!isMap(value)) {
      this.problem(key, 'must be a map');
      return {};
    }
    for (const name of Object.keys(value)) {
      if (!known.includes(name)) this.problem(key === '' ? name : `${key}.${name}`, 'is not a known key');
    }
    return value;
  }

  string(value: YamlValue | undefined, key: string, fallback: string): string {
    if (value === undefined) return fallback;
    if (typeof value !== 'string') {
      this.problem(key, 'must be a string');
      return fallback;
    }
    return value;
  }

  oneOf<T extends string>(
    value: YamlValue | undefined,
    key: string,
    allowed: readonly T[],
    fallback: T,
  ): T {
    if (value === undefined || value === '') return fallback;
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
    this.problem(key, `must be one of ${allowed.join(', ')}`);
    return fallback;
  }

  positiveInt(value: YamlValue | undefined, key: string, fallback: number): number {
    if (value === undefined || value === '') return fallback;
    if (typeof value === 'string' && /^[1-9][0-9]{0,5}$/.test(value)) return Number(value);
    this.problem(key, 'must be a positive whole number');
    return fallback;
  }

  stringList(value: YamlValue | undefined, key: string): string[] {
    if (value === undefined || value === '') return [];
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      this.problem(key, 'must be a list of strings');
      return [];
    }
    return value as string[];
  }
}

/**
 * `test_env`: `none`, or a list of the stages in the order local, remote (ADR-004 §2.2). The
 * stage remote is refused until FR 0015 builds it.
 */
function parseTestEnv(f: Fields, value: YamlValue | undefined): TestStage[] {
  if (value === undefined || value === '' || value === 'none') return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    f.problem('test_env', 'must be none or a list of local and remote, such as [local]');
    return [];
  }
  const stages: TestStage[] = [];
  for (const item of value as string[]) {
    if (!(TEST_STAGES as readonly string[]).includes(item)) f.problem('test_env', `'${item}' is not a stage: local or remote`);
    else if (stages.includes(item as TestStage)) f.problem('test_env', `'${item}' is named twice`);
    else stages.push(item as TestStage);
  }
  if (stages.join() === 'remote,local') f.problem('test_env', 'must name the stages in the order local, remote');
  return stages;
}

export function parseProfile(text: string, source: string = PROFILE_PATH): Profile {
  const { frontmatter, body } = splitFrontmatter(text, source);
  const raw = parseYaml(frontmatter, source);
  const f = new Fields(source);
  const top = f.map(raw, '', keysUnder(''));

  const base = f.string(top['base'], 'base', 'main');
  if (!BRANCH_NAME.test(base)) f.problem('base', 'is not a valid branch name');

  const paths = f.map(top['paths'], 'paths', keysUnder('paths'));
  const features = f.string(paths['features'], 'paths.features', 'docs/features');
  const featuresProblem = touchesEntryProblem(features);
  if (featuresProblem || features.endsWith('/')) {
    f.problem('paths.features', featuresProblem ?? 'must not end with /');
  }
  // The specs (ADR-011 §2.1): on by default, `off` for a project without them.
  const specs = f.string(paths['specs'], 'paths.specs', 'docs/specs');
  const specsProblem = specs === 'off' ? undefined : (touchesEntryProblem(specs) ?? (specs.endsWith('/') ? 'must not end with /' : undefined));
  if (specsProblem) f.problem('paths.specs', specsProblem);
  else if (specs !== 'off' && isAgentConfig(`${specs}/x/spec.md`)) f.problem('paths.specs', 'is in the agent configuration, which only a human changes');
  else if (specs !== 'off' && (specs === features || specs.startsWith(`${features}/`) || features.startsWith(`${specs}/`))) {
    f.problem('paths.specs', `must be separate from paths.features (${features})`);
  }
  // The design (ADR-007 §2.1): on by default, `off` for a project without a UI.
  const design = f.string(paths['design'], 'paths.design', 'docs/design');
  const designProblem = design === 'off' ? undefined : (touchesEntryProblem(design) ?? (design.endsWith('/') ? 'must not end with /' : undefined));
  if (designProblem) f.problem('paths.design', designProblem);
  else if (design !== 'off' && isAgentConfig(`${design}/system/README.md`)) f.problem('paths.design', 'is in the agent configuration, which only a human changes');
  else if (design !== 'off') {
    for (const [key, other] of [['features', features], ['specs', specs]] as const) {
      if (other !== 'off' && (design === other || design.startsWith(`${other}/`) || other.startsWith(`${design}/`))) f.problem('paths.design', `must be separate from paths.${key} (${other})`);
    }
  }
  const designSettings = parseDesign(f, top['design']);
  for (const key of ['builds', 'reviews'] as const) {
    const value = f.string(paths[key], `paths.${key}`, 'off');
    if (value !== 'off') f.problem(`paths.${key}`, 'must be off: separate evidence files are not supported yet');
  }

  const areas = f.stringList(top['areas'], 'areas');
  areas.forEach((area, index) => {
    if (!AREA_NAME.test(area)) f.problem('areas', `'${area}' is not kebab-case (like the title in an FR's file name)`);
    else if (areas.indexOf(area) !== index) f.problem('areas', `'${area}' is named twice`);
  });

  const testEnv = parseTestEnv(f, top['test_env']);

  const rawCommands = f.map(top['commands'], 'commands', [...keysUnder('commands'), 'env_url']);
  // The template before FR 0014 wrote `env_url: ""`; only a value is a mistake.
  if (rawCommands['env_url'] !== undefined && rawCommands['env_url'] !== '') {
    f.problem('commands.env_url', 'has been removed: the URL of a test system now comes from its stage (ADR-004 §2.2)');
  }
  const commands = {} as Record<CommandName, string>;
  for (const name of COMMAND_NAMES) {
    commands[name] = f.string(rawCommands[name], `commands.${name}`, '').trim();
  }
  const local = testEnv.includes('local');
  if (local) {
    for (const name of ['up', 'uat'] as const) {
      if (commands[name] === '') f.problem(`commands.${name}`, 'is needed with the test stage local (ADR-004 §2.2)');
    }
  } else {
    for (const name of ['up', 'down'] as const) {
      if (commands[name] !== '') f.problem(`commands.${name}`, 'needs local in test_env (ADR-004 §2.2)');
    }
  }
  if (testEnv.length === 0 && commands.uat !== '') f.problem('commands.uat', 'needs local or remote in test_env (ADR-004 §2.2)');

  // The stage remote (ADR-004 §2.2): where the CI/CD deploys, where a test system may be, and the
  // secrets only its `uat` gets.
  const remote = testEnv.includes('remote');
  const deployEnvironment = f.string(top['deploy_environment'], 'deploy_environment', 'test');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(deployEnvironment)) f.problem('deploy_environment', 'must be the name of a GitHub environment: letters, digits, ., _ and -');
  const deployUrl = f.stringList(top['deploy_url'], 'deploy_url');
  for (const entry of deployUrl) {
    const problem = deployUrlProblem(entry);
    if (problem) f.problem('deploy_url', `'${entry}' ${problem}`);
  }
  const uatSecrets = f.stringList(top['uat_secrets'], 'uat_secrets');
  uatSecrets.forEach((name, index) => {
    if (!UAT_SECRET_NAME.test(name)) f.problem('uat_secrets', `'${name}' is not a name of capital letters, digits and _`);
    else if (uatSecrets.indexOf(name) !== index) f.problem('uat_secrets', `${name} is named twice`);
    else {
      // A name the env was built to keep out, or one of the core's own values (ADR-003 §2.2).
      // env_allow is for env_pass and the local env files, never for the secrets of uat.
      const reserved = (BASE_VARS as readonly string[]).includes(name) || name.startsWith('LC_') ? 'is set by the core' : reservation(name)?.reason;
      if (reserved) f.problem('uat_secrets', `${name} ${reserved}`);
    }
  });
  if (remote) {
    if (commands.uat === '') f.problem('commands.uat', 'is needed with the test stage remote (ADR-004 §2.2)');
    if (deployUrl.length === 0) f.problem('deploy_url', 'is needed with the test stage remote: where a test system may be (ADR-004 §2.2)');
  } else {
    if (deployUrl.length > 0) f.problem('deploy_url', 'needs remote in test_env (ADR-004 §2.2)');
    if (uatSecrets.length > 0) f.problem('uat_secrets', 'needs remote in test_env: only the remote uat gets them (ADR-004 §2.2)');
  }

  // `up` in Docker (ADR-010 §2.12): only a project with local has an instance.
  const instance = parseInstance(f, top['instance']);
  if (instance && !local) f.problem('instance', 'needs local in test_env (ADR-004 §2.2)');

  const lockfiles = f.stringList(top['lockfiles'], 'lockfiles');
  for (const entry of lockfiles) {
    const problem = touchesEntryProblem(entry) ?? (entry.endsWith('/') ? 'must be a file' : undefined);
    if (problem) f.problem('lockfiles', `entry '${entry}' ${problem}`);
  }

  const weakeningPatterns = f.stringList(top['weakening_patterns'], 'weakening_patterns');
  if (weakeningPatterns.some((p) => p.trim() === '')) {
    f.problem('weakening_patterns', 'must not contain an empty pattern');
  }

  // Names the person allows by name, before env_pass, which may then carry them (FR 0021).
  const envAllow = f.stringList(top['env_allow'], 'env_allow');
  for (const name of envAllow) {
    const problem = allowProblem(name);
    if (problem) f.problem('env_allow', problem);
  }
  const envPass = f.stringList(top['env_pass'], 'env_pass');
  for (const name of envPass) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) f.problem('env_pass', `'${name}' is not a variable name`);
    else if ((BASE_VARS as readonly string[]).includes(name) || name.startsWith('LC_')) f.problem('env_pass', `${name} is always passed`);
    else {
      const reserved = reservedName(name, envAllow);
      if (reserved) f.problem('env_pass', `${name} ${reserved}`);
    }
  }
  const localEnv = f.stringList(top['local_env'], 'local_env');
  for (const [i, path] of localEnv.entries()) {
    const segments = path.split('/');
    // `.git` in any case: macOS's file system does not tell `.GIT` from `.git`.
    if (path === '' || path.startsWith('/') || path.endsWith('/') || segments.includes('..') || segments.includes('.') || segments.includes('') || segments.some((s) => s.toLowerCase() === '.git')) {
      f.problem('local_env', `'${path}' is not a file relative to the repository's root, outside .git`);
    } else if (isAgentConfig(path)) f.problem('local_env', `'${path}' is in the agent configuration, which only a human changes`);
    else if (localEnv.indexOf(path) !== i) f.problem('local_env', `'${path}' is named twice`);
  }

  const merge = f.oneOf(top['merge'], 'merge', MERGE_MODES, 'auto');
  const requiredChecks = f.stringList(top['required_checks'], 'required_checks');
  for (const [i, name] of requiredChecks.entries()) {
    if (name.trim() === '') f.problem('required_checks', 'names a check with an empty name');
    else if (requiredChecks.indexOf(name) !== i) f.problem('required_checks', `'${name}' is named twice`);
  }
  if (isUnprotectedMerge(merge) && requiredChecks.length === 0) {
    f.problem('required_checks', `must list at least one check by name, the CI job's (as a ruleset names it), with merge: ${merge}: a repository without CI would otherwise look green (ADR-006 §2.1)`);
  }
  if (!isUnprotectedMerge(merge) && requiredChecks.length > 0) {
    f.problem('required_checks', `does nothing with merge: ${merge}, where the base's protection names the checks; remove it, or set merge: auto-unprotected (ADR-006 §2.1)`);
  }
  const identity = f.oneOf(top['identity'], 'identity', ['user', 'app'] as const, 'user');
  const implement = f.oneOf(top['implement'], 'implement', ['on', 'off'] as const, 'on');
  const language = f.string(top['language'], 'language', 'en');
  if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(language)) {
    f.problem('language', 'must be a language code such as en or de-CH');
  }
  const permissionMode = f.oneOf(top['permission_mode'], 'permission_mode', PERMISSION_MODES, 'auto');

  const rawSessions = f.map(top['sessions'], 'sessions', keysUnder('sessions'));
  const roleSettings = (role: Role): RoleSettings => {
    const raw = f.map(rawSessions[role], `sessions.${role}`, keysUnder(`sessions.${role}`));
    const fallback = DEFAULT_SESSIONS[role];
    const model = f.string(raw['model'], `sessions.${role}.model`, fallback.model);
    if (!MODEL_NAME.test(model)) f.problem(`sessions.${role}.model`, 'is not a model name');
    return { model, effort: f.oneOf(raw['effort'], `sessions.${role}.effort`, EFFORTS, fallback.effort) };
  };
  // A list with values limits what an FR may choose with `build`; absent, empty or [], it leaves
  // the choice open (Boris, 2026-12-05: a limit nobody set must not keep an FR from running;
  // to fix the choice, list exactly the default). FRs egon writes have a limit of their own,
  // by default the same.
  const limitOf = (key: 'build_allowed' | 'build_allowed_by_agent'): BuildLimit => {
    const raw = f.map(rawSessions[key], `sessions.${key}`, keysUnder(`sessions.${key}`));
    const models = f.stringList(raw['model'], `sessions.${key}.model`);
    for (const model of models) if (!MODEL_NAME.test(model)) f.problem(`sessions.${key}.model`, `'${model}' is not a model name`);
    const efforts = f.stringList(raw['effort'], `sessions.${key}.effort`);
    for (const effort of efforts) {
      if (!(EFFORTS as readonly string[]).includes(effort)) f.problem(`sessions.${key}.effort`, `'${effort}' is not one of ${EFFORTS.join(', ')}`);
    }
    return { ...(models.length > 0 ? { model: models } : {}), ...(efforts.length > 0 ? { effort: efforts as Effort[] } : {}) };
  };
  const buildAllowed = limitOf('build_allowed');
  const byAgent = limitOf('build_allowed_by_agent');
  const compactWindow = ((value: YamlValue | undefined): CompactWindow => {
    if (value === undefined || value === '') return DEFAULT_COMPACT_WINDOW;
    if (value === 'auto') return 'auto';
    const m = typeof value === 'string' ? COMPACT_WINDOW.exec(value) : null;
    const tokens = m ? Number(m[1]) * (/k/i.test(m[2] ?? '') ? 1_000 : /m/i.test(m[2] ?? '') ? 1_000_000 : 1) : 0;
    if (tokens >= MIN_COMPACT_WINDOW) return tokens;
    f.problem('sessions.compact_window', 'must be auto or a number of tokens of at least 100k, such as 400k or 1M');
    return DEFAULT_COMPACT_WINDOW;
  })(rawSessions['compact_window']);

  const rawLimits = f.map(top['limits'], 'limits', keysUnder('limits'));
  const limits: Limits = {
    fixRounds: f.positiveInt(rawLimits['fix_rounds'], 'limits.fix_rounds', DEFAULT_LIMITS.fixRounds),
    sessionMinutes: f.positiveInt(rawLimits['session_minutes'], 'limits.session_minutes', DEFAULT_LIMITS.sessionMinutes),
    commandMinutes: f.positiveInt(rawLimits['command_minutes'], 'limits.command_minutes', DEFAULT_LIMITS.commandMinutes),
    ciMinutes: f.positiveInt(rawLimits['ci_minutes'], 'limits.ci_minutes', DEFAULT_LIMITS.ciMinutes),
    deployMinutes: f.positiveInt(rawLimits['deploy_minutes'], 'limits.deploy_minutes', DEFAULT_LIMITS.deployMinutes),
    postMergeMinutes: f.positiveInt(rawLimits['post_merge_minutes'], 'limits.post_merge_minutes', DEFAULT_LIMITS.postMergeMinutes),
    answerHours: f.positiveInt(rawLimits['answer_hours'], 'limits.answer_hours', DEFAULT_LIMITS.answerHours),
  };

  const rawReview = f.map(top['review'], 'review', keysUnder('review'));
  const review: ReviewSettings = {
    codeReview: f.oneOf(rawReview['code_review'], 'review.code_review', ['auto', ...CODE_REVIEW_LEVELS] as const, 'auto'),
    lowMax: f.positiveInt(rawReview['low_max'], 'review.low_max', 50),
    mediumMax: f.positiveInt(rawReview['medium_max'], 'review.medium_max', 400),
  };
  if (review.lowMax >= review.mediumMax) f.problem('review.medium_max', 'must be greater than review.low_max');

  const profile: Profile = {
    base,
    paths: { features, specs, design, builds: 'off', reviews: 'off' },
    design: designSettings,
    areas,
    testEnv,
    deployEnvironment,
    deployUrl,
    uatSecrets,
    ...(instance ? { instance } : {}),
    commands,
    lockfiles,
    weakeningPatterns,
    envPass,
    envAllow,
    localEnv,
    merge,
    requiredChecks,
    identity,
    implement,
    language,
    permissionMode,
    sessions: {
      pick: roleSettings('pick'),
      build: roleSettings('build'),
      review: roleSettings('review'),
      buildAllowed,
      buildAllowedByAgent: { ...(buildAllowed.model || byAgent.model ? { model: byAgent.model ?? buildAllowed.model } : {}), ...(buildAllowed.effort || byAgent.effort ? { effort: byAgent.effort ?? buildAllowed.effort } : {}) },
      compactWindow,
    },
    limits,
    review,
    instructions: body.trim(),
  };
  if (f.problems.length > 0) throw new UsageError(f.problems.join('\n'));
  return profile;
}

/**
 * The profile as far as a release needs it to reach another one (egon update, the daemon that
 * follows the pin): in full when this release reads it, else only `base` and `identity`, with
 * the problems apart. A newer release may have written keys this one does not know, and the old
 * one must still get to the new one (2026-12-11: three times in one day, on two Macs).
 */
export function parseProfileForPin(text: string, source: string = PROFILE_PATH): { readonly profile: Profile; readonly unread?: string } {
  try {
    return { profile: parseProfile(text, source) };
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    let base = 'main';
    let identity = 'user';
    try {
      const raw = parseYaml(splitFrontmatter(text, source).frontmatter, source);
      if (isMap(raw)) {
        if (typeof raw['base'] === 'string' && BRANCH_NAME.test(raw['base'])) base = raw['base'];
        if (raw['identity'] === 'app' || raw['identity'] === 'user') identity = raw['identity'];
      }
    } catch {
      // Not even YAML: the defaults; the problems say why.
    }
    return { profile: parseProfile(`---\nbase: ${base}\nidentity: ${identity}\n---\n`, source), unread: error.message };
  }
}
