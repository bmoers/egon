// A feature request file (ADR-003 §2.3): frontmatter, sections, and the rules that depend on
// the folder it lies in. Headings and keys are English whatever `language` says; the core
// reads them.
import { UsageError } from './errors.ts';
import { splitFrontmatter } from './frontmatter.ts';
import { AREA_NAME, buildLimitOf, EFFORTS, Fields, hasStage, isUnprotectedMerge, MODEL_NAME, type Effort, type Profile } from './profile.ts';
import { covers, isAgentConfig, touchesCi, touchesEntryProblem } from './touches.ts';
import { parseYamlDocument, type ParsedYaml, type YamlValue } from './yaml.ts';

export const STATUSES = ['draft', 'ready', 'done', 'blocked'] as const;
export type FrStatus = (typeof STATUSES)[number];

/** `NNNN-title-in-kebab-case.md`; the number is the ID. */
export const FR_FILE_NAME = /^([0-9]{4})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
export const FR_ID = /^[0-9]{4}$/;

/**
 * The folders people put FRs into keep an empty `.gitkeep` (ADR-003 §2.1): git keeps no empty
 * folder, so `ready/` would vanish from every checkout once egon moved its last FR. Only `.md`
 * files are FRs, so the core never reads, moves or removes these.
 */
export function keeperPaths(profile: Pick<Profile, 'paths' | 'areas'>): string[] {
  return (['draft', 'ready'] as const).flatMap((status) => [
    `${profile.paths.features}/${status}/.gitkeep`,
    ...profile.areas.map((area) => `${profile.paths.features}/${status}/${area}/.gitkeep`),
  ]);
}

/**
 * The folder of the specs keeps a `.gitkeep` too (ADR-011 §2.1), and with `areas` each area's
 * folder in it: so it is there before the first FR writes a spec, and stays when the last goes.
 */
export function specKeeperPaths(profile: Pick<Profile, 'paths' | 'areas'>): string[] {
  const specs = profile.paths.specs;
  return specs === 'off' ? [] : [`${specs}/.gitkeep`, ...profile.areas.map((area) => `${specs}/${area}/.gitkeep`)];
}

/** Where an FR lies in `status`: same area, same file name (finalize, the blocking PR). */
export function frPathIn(fr: Pick<Fr, 'path' | 'area'>, features: string, status: FrStatus): string {
  return `${features}/${status}/${fr.area === undefined ? '' : `${fr.area}/`}${fr.path.split('/').pop() ?? ''}`;
}

export const SECTION = {
  goal: 'Goal',
  context: 'Context',
  scope: 'Scope',
  outOfScope: 'Out of scope',
  approach: 'Approach',
  newSpecs: 'New specs',
  requirements: 'Requirements',
  acceptance: 'Acceptance requirements',
  tests: 'Test requirements',
  contracts: 'Affected contracts',
  stopConditions: 'Stop conditions',
  ownerChecklist: 'Owner checklist',
  reviewRecord: 'Review record',
  implementationNotes: 'Implementation notes',
  blocked: 'Blocked',
} as const;

/** All sections in their required order. */
const ORDER: readonly string[] = Object.values(SECTION);
/**
 * Required in every FR. Its measure is `## Requirements` (ADR-011 §2.2), or in the earlier form
 * `## Acceptance requirements` and `## Test requirements`, which stay valid (ADR-011 §2.7).
 */
const REQUIRED: readonly string[] = [
  SECTION.goal,
  SECTION.context,
  SECTION.scope,
  SECTION.outOfScope,
  SECTION.stopConditions,
  SECTION.ownerChecklist,
];

/**
 * A GitHub login, as `ready_by` holds one (ADR-013 §2.2): alphanumeric characters and dashes, and
 * for an enterprise's managed users an underscore before the enterprise's short code, 39
 * characters at most with it (GitHub Docs, read 2026-12-18; CLAUDE.md).
 */
export const GITHUB_LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;

/** Whether two logins are the same person's: GitHub's are not case-sensitive. */
export function sameLogin(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * The login an FR is someone else's by, for a person who names it themselves (ADR-013 §2.3): its
 * `ready_by`, where that is another login than theirs. Undefined for their own, for nobody's, and
 * where their login is not known.
 */
export function someoneElses(fr: Pick<Fr, 'meta'> | undefined, login: string | undefined): string | undefined {
  const owner = fr?.meta.readyBy;
  return owner !== undefined && login !== undefined && !sameLogin(owner, login) ? owner : undefined;
}

/**
 * The FR's text with `ready_by` set to `login`, as the last line of its front matter, replacing
 * one that is there; every other line stays byte for byte. In quotes where YAML would read the
 * login as something else than text (digits alone, `true`, `null`).
 */
export function withReadyBy(text: string, login: string): string {
  const m = /^---\n([\s\S]*?)\n---(\n|$)/.exec(text);
  if (!m) return text;
  const plain = /^[A-Za-z][A-Za-z0-9_-]*$/.test(login) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(login);
  const lines = (m[1] ?? '').split('\n').filter((line) => !/^ready_by\s*:/.test(line));
  lines.push(`ready_by: ${plain ? login : `"${login}"`}`);
  return `---\n${lines.join('\n')}\n---${m[2] ?? ''}${text.slice(m[0].length)}`;
}

const FRONTMATTER_KEYS = [
  'id',
  'title',
  'origin',
  'caused_by',
  'depends_on',
  'touches',
  'new_dependencies',
  'design',
  'contracts',
  'build',
  'ready_by',
];

export interface Section {
  readonly title: string;
  /** 1-based line of the heading in the file. */
  readonly line: number;
  /** Lines after the heading up to the next section, outside code fences only. */
  readonly lines: readonly string[];
  /** All lines after the heading up to the next section, code fences included. */
  readonly raw: readonly string[];
}

export interface BuildOverride {
  readonly model?: string;
  readonly effort?: Effort;
}

export interface FrMeta {
  readonly id: string;
  readonly title: string;
  readonly origin: 'owner' | 'agent';
  readonly causedBy?: string;
  readonly dependsOn: readonly string[];
  readonly touches: readonly string[];
  readonly newDependencies: YamlValue;
  /** True when `new_dependencies` names anything at all. */
  readonly hasNewDependencies: boolean;
  readonly design?: YamlValue;
  readonly build?: BuildOverride;
  /** The GitHub login of the person who moved the FR to ready/ (ADR-013 §2.2); absent: anyone's. */
  readonly readyBy?: string;
}

export interface Fr {
  /** Repository-relative path, e.g. docs/features/ready/0001-scaffold.md. */
  readonly path: string;
  readonly status: FrStatus;
  /** The area in a monorepo, the folder below the status (ADR-003 §2.3); absent without one. */
  readonly area?: string;
  readonly id: string;
  readonly slug: string;
  readonly bytes: Buffer;
  readonly meta: FrMeta;
  readonly sections: readonly Section[];
}

export interface FrRead {
  /** Absent when the file cannot be read as an FR at all. */
  readonly fr?: Fr;
  readonly problems: readonly string[];
}

function hasContent(value: YamlValue | undefined): boolean {
  if (value === undefined) return false;
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.some(hasContent);
  return Object.values(value).some(hasContent);
}

/** Splits the body into `##` sections, ignoring headings inside fenced code blocks. */
function parseSections(body: string, bodyLine: number, source: string, problems: string[]): Section[] {
  const sections: { title: string; line: number; lines: string[]; raw: string[] }[] = [];
  let fence: { char: string; length: number } | undefined;
  const lines = body.split('\n');
  lines.forEach((line, index) => {
    const current = sections[sections.length - 1];
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closer && closer[0] === fence.char && closer.length >= fence.length) fence = undefined;
      current?.raw.push(line);
      return;
    }
    if (opener) {
      fence = { char: opener[0] ?? '`', length: opener.length };
      current?.raw.push(line);
      return;
    }
    const heading = /^ {0,3}##(?!#)[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1];
    if (heading !== undefined) {
      sections.push({ title: heading, line: bodyLine + index, lines: [], raw: [] });
      return;
    }
    current?.lines.push(line);
    current?.raw.push(line);
  });
  if (fence) problems.push(`${source}: a code fence is not closed`);
  return sections;
}

function checkSectionOrder(sections: readonly Section[], source: string, problems: string[]): void {
  let last = -1;
  const seen = new Set<string>();
  for (const section of sections) {
    const position = ORDER.indexOf(section.title);
    if (position === -1) {
      problems.push(`${source}:${section.line}: unknown section '## ${section.title}'`);
      continue;
    }
    if (seen.has(section.title)) {
      problems.push(`${source}:${section.line}: section '## ${section.title}' appears twice`);
    } else if (position < last) {
      problems.push(`${source}:${section.line}: section '## ${section.title}' is out of order`);
    }
    seen.add(section.title);
    last = Math.max(last, position);
  }
  for (const title of REQUIRED) {
    if (!seen.has(title)) problems.push(`${source}: section '## ${title}' is missing`);
  }
  // The measure, in one form or the other (ADR-011 §2.2, §2.7).
  const earlier = [SECTION.acceptance, SECTION.tests].filter((title) => seen.has(title));
  if (seen.has(SECTION.requirements)) {
    if (earlier.length > 0) {
      problems.push(`${source}: '## ${SECTION.requirements}' replaces ${earlier.map((t) => `'## ${t}'`).join(' and ')}; an FR has one form or the other`);
    }
  } else if (earlier.length === 0) {
    problems.push(`${source}: section '## ${SECTION.requirements}' is missing`);
  } else {
    for (const title of [SECTION.acceptance, SECTION.tests]) {
      if (!seen.has(title)) problems.push(`${source}: section '## ${title}' is missing`);
    }
  }
}

/** A scenario of a requirement, `#### R<n>.<m>: <name>`: a test the build session writes first. */
export interface Scenario {
  /** `R1.1` */
  readonly id: string;
  readonly name: string;
  /** 1-based line of its heading in the file. */
  readonly line: number;
  /** Its lines below the heading, up to the next heading. */
  readonly body: readonly string[];
}

/** What a requirement does to the specs (ADR-011 §2.2): the line `Spec:` below its heading. */
export const SPEC_CHANGES = ['new', 'added', 'changed', 'removed'] as const;
export type SpecChange = (typeof SPEC_CHANGES)[number];
export type SpecTarget = { readonly kind: 'none' } | { readonly kind: 'capability'; readonly capability: string; readonly change: SpecChange };

/** A capability's path below `paths.specs`: kebab-case segments, `identity/user-auth`. */
export const CAPABILITY = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*$/;

/** A requirement of `## Requirements`, `### R<n>: <name>` (ADR-011 §2.2). */
export interface Requirement {
  /** `R1` */
  readonly id: string;
  readonly name: string;
  readonly line: number;
  /** Its line `Spec:`, when it has one; undefined without. */
  readonly spec?: SpecTarget;
  /** Its text below the heading, up to its first scenario, without the line `Spec:`. */
  readonly text: readonly string[];
  readonly scenarios: readonly Scenario[];
}

const SPEC_LINE = /^Spec:[ \t]*(.*?)[ \t]*$/;

/** The line `Spec: <capability>, <change>` or `Spec: none`, or what is wrong with it. */
export function parseSpecLine(value: string): SpecTarget | string {
  if (value === 'none') return { kind: 'none' };
  const m = /^([^,\s]+)[ \t]*,[ \t]*([a-z]+)$/.exec(value);
  if (!m) return `'Spec: ${value}' is not 'Spec: <capability>, <${SPEC_CHANGES.join('|')}>' or 'Spec: none'`;
  const capability = m[1] ?? '';
  const change = m[2] ?? '';
  if (!CAPABILITY.test(capability)) return `capability '${capability}' is not kebab-case segments separated by / (e.g. identity/user-auth)`;
  if (!(SPEC_CHANGES as readonly string[]).includes(change)) return `'${change}' is not one of ${SPEC_CHANGES.join(', ')}`;
  return { kind: 'capability', capability, change: change as SpecChange };
}

const REQUIREMENT_HEADING = /^ {0,3}###(?!#)[ \t]+R([0-9]+):[ \t]*(.*?)[ \t]*$/;
const SCENARIO_HEADING = /^ {0,3}####(?!#)[ \t]+R([0-9]+)\.([0-9]+):[ \t]*(.*?)[ \t]*$/;
const OTHER_HEADING = /^ {0,3}#{3,6}[ \t]/;
const WHEN = /^ {0,3}[-*+][ \t]+(?:\*\*)?WHEN\b/;
const THEN = /^ {0,3}[-*+][ \t]+(?:\*\*)?THEN\b/;

/**
 * The requirements of `## Requirements` with their scenarios, and what is wrong with them:
 * numbered R1..Rn in order, each with a name and its text, its scenarios R<n>.1.. with a name and
 * a WHEN and a THEN line; names unique; at least one scenario in the FR, since the build session
 * writes the tests first. Headings inside code fences do not count.
 */
export function parseRequirements(section: Section, source: string): { requirements: Requirement[]; problems: string[] } {
  const problems: string[] = [];
  const at = (line: number) => `${source}:${line}`;
  const requirements: { id: string; n: number; name: string; line: number; spec?: SpecTarget; text: string[]; scenarios: { id: string; m: number; name: string; line: number; body: string[] }[] }[] = [];
  let fence: { char: string; length: number } | undefined;
  section.raw.forEach((text, index) => {
    const line = section.line + 1 + index;
    const current = requirements.at(-1);
    const scenario = current?.scenarios.at(-1);
    const into = (l: string) => (scenario ? scenario.body.push(l) : current?.text.push(l));
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text)?.[1];
      if (closer && closer[0] === fence.char && closer.length >= fence.length) fence = undefined;
      into(text);
      return;
    }
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
    if (opener) {
      fence = { char: opener[0] ?? '`', length: opener.length };
      into(text);
      return;
    }
    const r = REQUIREMENT_HEADING.exec(text);
    if (r) {
      const n = Number(r[1]);
      if (n !== requirements.length + 1) problems.push(`${at(line)}: requirement R${n} where R${requirements.length + 1} is expected; requirements are numbered R1..Rn in order`);
      requirements.push({ id: `R${n}`, n, name: r[2] ?? '', line, text: [], scenarios: [] });
      return;
    }
    const s = SCENARIO_HEADING.exec(text);
    if (s) {
      const n = Number(s[1]);
      const m = Number(s[2]);
      if (!current) {
        problems.push(`${at(line)}: scenario R${n}.${m} comes before any requirement`);
        return;
      }
      const expected = `${current.id}.${current.scenarios.length + 1}`;
      if (n !== current.n || m !== current.scenarios.length + 1) problems.push(`${at(line)}: scenario R${n}.${m} where ${expected} is expected; the scenarios of ${current.id} are numbered ${current.id}.1.. in order`);
      current.scenarios.push({ id: `R${n}.${m}`, m, name: s[3] ?? '', line, body: [] });
      return;
    }
    if (OTHER_HEADING.test(text)) {
      problems.push(`${at(line)}: '${text.trim()}' in ## ${SECTION.requirements}: a requirement is '### R<n>: <name>', a scenario '#### R<n>.<m>: <name>'`);
      return;
    }
    // The line `Spec:` is the first line of a requirement's text (ADR-011 §2.2).
    const spec = SPEC_LINE.exec(text);
    if (spec && current && !scenario && current.text.every((l) => l.trim() === '')) {
      const target = parseSpecLine(spec[1] ?? '');
      if (typeof target === 'string') problems.push(`${at(line)}: ${current.id}: ${target}`);
      else if (current.spec) problems.push(`${at(line)}: ${current.id} has two 'Spec:' lines`);
      else current.spec = target;
      return;
    }
    if (spec && current) problems.push(`${at(line)}: the 'Spec:' line of ${current.id} comes first, right below its heading`);
    into(text);
  });

  const seen = new Map<string, string>();
  for (const r of requirements) {
    if (r.name === '') problems.push(`${at(r.line)}: requirement ${r.id} has no name ('### ${r.id}: <name>')`);
    const key = r.name.toLowerCase();
    const before = seen.get(key);
    if (r.name !== '' && before) problems.push(`${at(r.line)}: requirement ${r.id} has the same name as ${before}; names must be unique`);
    else seen.set(key, r.id);
    if (r.text.every((l) => l.trim() === '')) problems.push(`${at(r.line)}: requirement ${r.id} has no text below its heading`);
    for (const sc of r.scenarios) {
      if (sc.name === '') problems.push(`${at(sc.line)}: scenario ${sc.id} has no name ('#### ${sc.id}: <name>')`);
      if (!sc.body.some((l) => WHEN.test(l)) || !sc.body.some((l) => THEN.test(l))) {
        problems.push(`${at(sc.line)}: scenario ${sc.id} needs a WHEN line and a THEN line ('- **WHEN** …', '- **THEN** …')`);
      }
    }
  }
  if (requirements.length === 0) {
    problems.push(`${at(section.line)}: ## ${SECTION.requirements} has no requirement ('### R1: <name>')`);
  } else if (requirements.every((r) => r.scenarios.length === 0)) {
    problems.push(`${at(section.line)}: ## ${SECTION.requirements} has no scenario ('#### R1.1: <name>'); the build session writes its tests from the scenarios first`);
  }
  return {
    requirements: requirements.map((r) => ({
      id: r.id,
      name: r.name,
      line: r.line,
      ...(r.spec ? { spec: r.spec } : {}),
      text: r.text,
      scenarios: r.scenarios.map((sc) => ({ id: sc.id, name: sc.name, line: sc.line, body: sc.body })),
    })),
    problems,
  };
}

/** A spec the FR starts, in `## New specs` (ADR-011 §2.2): `### <capability>` and its purpose. */
export interface NewSpec {
  readonly capability: string;
  readonly line: number;
  /** The purpose of the spec, as the core writes it: the lines below the heading. */
  readonly purpose: readonly string[];
}

const NEW_SPEC_HEADING = /^ {0,3}###(?!#)[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const ANY_HEADING = /^ {0,3}#{1,6}[ \t]/;

/**
 * The specs of `## New specs`, and what is wrong with the section: one `### <capability>` per
 * spec, each once, with its purpose below, prose without headings, since the core writes it into
 * the spec word for word. Headings inside code fences do not count.
 */
export function parseNewSpecs(section: Section, source: string): { specs: NewSpec[]; problems: string[] } {
  const problems: string[] = [];
  const at = (line: number) => `${source}:${line}`;
  const specs: { capability: string; line: number; purpose: string[] }[] = [];
  let fence: { char: string; length: number } | undefined;
  let stray: number | undefined;
  section.raw.forEach((text, index) => {
    const line = section.line + 1 + index;
    const current = specs.at(-1);
    const into = (l: string) => {
      if (current) current.purpose.push(l);
      else if (l.trim() !== '') stray ??= line;
    };
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(text)?.[1];
      if (closer && closer[0] === fence.char && closer.length >= fence.length) fence = undefined;
      into(text);
      return;
    }
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(text)?.[1];
    if (opener) {
      fence = { char: opener[0] ?? '`', length: opener.length };
      into(text);
      return;
    }
    const heading = NEW_SPEC_HEADING.exec(text);
    if (heading) {
      const capability = heading[1] ?? '';
      if (!CAPABILITY.test(capability)) problems.push(`${at(line)}: '### ${capability}' in ## ${SECTION.newSpecs} is not a capability: kebab-case segments separated by / (e.g. identity/user-auth)`);
      else if (specs.some((s) => s.capability === capability)) problems.push(`${at(line)}: '${capability}' is in ## ${SECTION.newSpecs} twice`);
      specs.push({ capability, line, purpose: [] });
      return;
    }
    if (ANY_HEADING.test(text)) {
      problems.push(`${at(line)}: '${text.trim()}' in ## ${SECTION.newSpecs}: a spec is '### <capability>', and its purpose below it has no headings`);
      return;
    }
    into(text);
  });
  if (stray !== undefined) problems.push(`${at(stray)}: text before the first '### <capability>' in ## ${SECTION.newSpecs}; each purpose goes below the capability it is for`);
  for (const s of specs) {
    if (s.purpose.every((l) => l.trim() === '')) problems.push(`${at(s.line)}: '${s.capability}' has no purpose below its heading in ## ${SECTION.newSpecs}`);
  }
  return { specs: specs.map((s) => ({ capability: s.capability, line: s.line, purpose: s.purpose })), problems };
}

/** Numbers of the top-level numbered list (`1. …`) of a section. */
function listNumbers(section: Section): number[] {
  return section.lines.flatMap((line) => {
    const n = /^([0-9]+)[.)][ \t]/.exec(line)?.[1];
    return n === undefined ? [] : [Number(n)];
  });
}

/** Numbers n of the test requirements `Tn`, from headings or list items. */
function testNumbers(section: Section): number[] {
  return section.lines.flatMap((line) => {
    const n = /^(?:#{3,6}[ \t]+|[-*+][ \t]+)?(?:\*\*)?T([0-9]+)\b/.exec(line)?.[1];
    return n === undefined ? [] : [Number(n)];
  });
}

function checkNumbering(sections: readonly Section[], source: string, problems: string[]): void {
  const requirements = sections.find((s) => s.title === SECTION.requirements);
  if (requirements) problems.push(...parseRequirements(requirements, source).problems);
  const newSpecs = sections.find((s) => s.title === SECTION.newSpecs);
  if (newSpecs) problems.push(...parseNewSpecs(newSpecs, source).problems);
  const acceptance = sections.find((s) => s.title === SECTION.acceptance);
  if (acceptance) {
    const numbers = listNumbers(acceptance);
    if (numbers.length === 0) {
      problems.push(`${source}:${acceptance.line}: acceptance requirements must be a numbered list 1..N`);
    } else if (numbers.some((n, i) => n !== i + 1)) {
      problems.push(
        `${source}:${acceptance.line}: acceptance requirements must be numbered 1..N without gaps, found ${numbers.join(', ')}`,
      );
    }
  }
  const tests = sections.find((s) => s.title === SECTION.tests);
  if (tests) {
    const numbers = [...new Set(testNumbers(tests))].sort((a, b) => a - b);
    if (numbers.length === 0) {
      problems.push(`${source}:${tests.line}: test requirements must be numbered T1..Tn`);
    } else if (numbers.some((n, i) => n !== i + 1)) {
      problems.push(
        `${source}:${tests.line}: test requirements must be T1..Tn without gaps, found ${numbers.map((n) => `T${n}`).join(', ')}`,
      );
    }
  }
}

/** An effort only when it is valid, so an invalid one is reported once, not twice. */
function effortOf(f: Fields, value: YamlValue): { effort?: Effort } {
  if (typeof value === 'string' && (EFFORTS as readonly string[]).includes(value)) {
    return { effort: value as Effort };
  }
  f.problem('build.effort', `must be one of ${EFFORTS.join(', ')}`);
  return {};
}

/**
 * IDs must be quoted in the file: unquoted, YAML readers with the default schema read `0001`
 * as the number 1 (and `0010` as 8 under YAML 1.1). Refused, never converted.
 */
function requireQuoted(f: Fields, doc: ParsedYaml, path: readonly (string | number)[], id: string): void {
  if (doc.isPlain(path)) {
    const key = path.map((p) => (typeof p === 'number' ? `[${p}]` : p)).join('');
    f.problem(key, `${id} must be in quotes ("${id}"): unquoted, YAML reads it as a number`);
  }
}

function idList(f: Fields, doc: ParsedYaml, value: YamlValue | undefined, key: string): string[] {
  const ids = f.stringList(value, key);
  ids.forEach((id, index) => {
    if (!FR_ID.test(id)) f.problem(key, `entry '${id}' is not a four-digit ID`);
    else requireQuoted(f, doc, [key, index], id);
  });
  return ids;
}

/**
 * Reads an FR file. `path` is repository-relative and must lie in a status folder under the
 * features path. Problems of the file itself are returned, not thrown; only a file that
 * cannot be read at all comes back without `fr`.
 */
export function readFr(path: string, bytes: Buffer, featuresPath: string): FrRead {
  const problems: string[] = [];
  const relative = path.startsWith(`${featuresPath}/`) ? path.slice(featuresPath.length + 1) : '';
  const parts = relative.split('/');
  const [folder] = parts;
  const area = parts.length === 3 ? parts[1] : undefined;
  const name = parts.at(-1);
  const status = STATUSES.find((s) => s === folder);
  const nameMatch = FR_FILE_NAME.exec(name ?? '');
  if (!status || parts.length < 2 || parts.length > 3 || (area !== undefined && !AREA_NAME.test(area)) || !nameMatch) {
    return {
      problems: [`${path}: not an FR file (expected ${featuresPath}/<status>/[<area>/]NNNN-title.md)`],
    };
  }
  const [, id = '', slug = ''] = nameMatch;

  let split;
  let doc: ParsedYaml;
  try {
    split = splitFrontmatter(bytes.toString('utf8'), path);
    doc = parseYamlDocument(split.frontmatter, path);
  } catch (error) {
    if (error instanceof UsageError) return { problems: [error.message] };
    throw error;
  }

  const f = new Fields(path);
  const top = f.map(doc.value, '', FRONTMATTER_KEYS);
  for (const key of ['id', 'title', 'origin', 'depends_on', 'touches', 'new_dependencies']) {
    if (!(key in top)) f.problem(key, 'is missing');
  }
  const metaId = f.string(top['id'], 'id', '');
  if (metaId !== id) f.problem('id', `'${metaId}' does not match the number in the file name (${id})`);
  else requireQuoted(f, doc, ['id'], metaId);
  const title = f.string(top['title'], 'title', '').trim();
  if ('title' in top && title === '') f.problem('title', 'is empty');
  const origin = f.oneOf(top['origin'], 'origin', ['owner', 'agent'] as const, 'owner');
  const causedBy = top['caused_by'] === undefined ? undefined : f.string(top['caused_by'], 'caused_by', '');
  if (origin === 'agent' && !causedBy) f.problem('caused_by', 'is required with origin: agent');
  if (causedBy !== undefined && !FR_ID.test(causedBy)) f.problem('caused_by', 'must be a four-digit ID');
  else if (causedBy !== undefined) requireQuoted(f, doc, ['caused_by'], causedBy);
  const dependsOn = idList(f, doc, top['depends_on'], 'depends_on');
  if (dependsOn.includes(id)) f.problem('depends_on', 'names the FR itself');

  const touches = f.stringList(top['touches'], 'touches');
  if ('touches' in top && touches.length === 0) f.problem('touches', 'is empty: the FR could change nothing');
  for (const entry of touches) {
    const problem = touchesEntryProblem(entry);
    if (problem) f.problem('touches', `entry '${entry}' ${problem}`);
    else if (isAgentConfig(entry)) {
      f.problem('touches', `entry '${entry}' is agent configuration, which only a human changes`);
    }
  }

  // Whose FR it is (ADR-013 §2.2): data, compared without regard to case and never run.
  const readyBy = top['ready_by'] === undefined ? undefined : f.string(top['ready_by'], 'ready_by', '');
  if (readyBy !== undefined && !GITHUB_LOGIN.test(readyBy)) f.problem('ready_by', 'must be the GitHub login of the person who moved the FR to ready/ (letters, digits, - and _, at most 39 characters); egon ready writes it');

  const newDependencies = top['new_dependencies'] ?? '';
  let build: BuildOverride | undefined;
  if (top['build'] !== undefined) {
    const rawBuild = f.map(top['build'], 'build', ['model', 'effort']);
    const model = rawBuild['model'] === undefined ? undefined : f.string(rawBuild['model'], 'build.model', '');
    // It goes to `claude --model` as an argument: a model name, whatever the profile's limit,
    // never something that reads as a flag (without a limit nothing else would check it).
    if (model !== undefined && !MODEL_NAME.test(model)) f.problem('build.model', 'is not a model name (letters, digits, . _ - [ ], not starting with -)');
    build = {
      ...(model === undefined ? {} : { model }),
      ...(rawBuild['effort'] === undefined ? {} : effortOf(f, rawBuild['effort'])),
    };
  }

  const sections = parseSections(split.body, split.bodyLine, path, problems);
  checkSectionOrder(sections, path, problems);
  checkNumbering(sections, path, problems);

  const meta: FrMeta = {
    id,
    title,
    origin,
    ...(causedBy === undefined ? {} : { causedBy }),
    dependsOn,
    touches,
    newDependencies,
    hasNewDependencies: hasContent(newDependencies),
    ...(top['design'] === undefined ? {} : { design: top['design'] }),
    ...(build === undefined ? {} : { build }),
    ...(readyBy !== undefined && GITHUB_LOGIN.test(readyBy) ? { readyBy } : {}),
  };
  return {
    fr: { path, status, ...(area === undefined ? {} : { area }), id, slug, bytes, meta, sections },
    problems: [...f.problems, ...problems],
  };
}

/** Rules that depend on the status folder and on the profile. */
export function checkFr(fr: Fr, profile: Profile): string[] {
  const problems: string[] = [];
  const has = (title: string) => fr.sections.some((s) => s.title === title);
  const not = (title: string, why: string) => {
    if (has(title)) problems.push(`${fr.path}: section '## ${title}' ${why}`);
  };

  // Areas (ADR-003 §2.3): checked in draft/ and ready/ only; done/ and blocked/ keep the area an
  // FR had, because modules change and the history stays valid.
  if (fr.status === 'draft' || fr.status === 'ready') {
    const listed = profile.areas.join(', ');
    if (profile.areas.length === 0 && fr.area !== undefined) {
      problems.push(`${fr.path}: is in the area ${fr.area}/, but the profile sets no areas`);
    } else if (profile.areas.length > 0 && fr.area === undefined) {
      problems.push(`${fr.path}: is in no area; with areas in the profile (${listed}), an FR in draft/ and ready/ must be in one of them`);
    } else if (fr.area !== undefined && !profile.areas.includes(fr.area)) {
      problems.push(`${fr.path}: area '${fr.area}' is not in areas of the profile (${listed}); add it to areas in .claude/egon.md`);
    }
  }

  switch (fr.status) {
    case 'draft':
      break;
    case 'ready':
      not(SECTION.reviewRecord, 'must be removed before the FR moves to ready/');
      not(SECTION.implementationNotes, 'is written only by the core');
      not(SECTION.blocked, 'is written only by the core; remove it when moving the FR back to ready/');
      if (fr.meta.origin === 'agent') {
        problems.push(`${fr.path}: origin: agent is not taken before ADR-009 (FRs from the agent)`);
      }
      break;
    case 'done':
      not(SECTION.reviewRecord, 'must not be in a done FR');
      not(SECTION.blocked, 'must not be in a done FR');
      break;
    case 'blocked':
      not(SECTION.reviewRecord, 'must not be in a blocked FR');
      if (!has(SECTION.blocked)) problems.push(`${fr.path}: a blocked FR needs a '## Blocked' section`);
      break;
  }

  if (fr.status === 'draft' || fr.status === 'ready') problems.push(...specLineProblems(fr, profile));

  // A base without protection (ADR-006 §2.1, FR 0020): GitHub runs a branch's own workflows, so
  // an FR that may change the CI would run its change, with whatever token it gives itself, as
  // soon as egon pushes the branch; nothing at GitHub stops that code from pushing to the base.
  if ((fr.status === 'draft' || fr.status === 'ready') && isUnprotectedMerge(profile.merge)) {
    const ci = fr.meta.touches.filter(touchesCi);
    if (ci.length > 0) {
      problems.push(`${fr.path}: touches ${ci.join(', ')}, which lets it change the CI; with merge: ${profile.merge}, GitHub would run that change as soon as egon pushes the branch, so a person builds this FR (ADR-006 §2.1)`);
    }
  }

  // An FR with screens (ADR-007 §2.3): `design: true`, and a profile that keeps a design and has
  // the stage local, where `uat` saves the build's images before the review (§2.4). Its folder
  // is checked where the FRs are read with the design's files (store.ts).
  // Only for FRs still to be built: a done one may carry the earlier list form of the field.
  if (fr.meta.design !== undefined && (fr.status === 'draft' || fr.status === 'ready')) {
    if (fr.meta.design !== 'true') problems.push(`${fr.path}: design must be true, or left out (ADR-007 §2.3)`);
    else if (profile.paths.design === 'off') problems.push(`${fr.path}: design: true needs paths.design, which is off in the profile`);
    else if (!hasStage(profile, 'local')) problems.push(`${fr.path}: design: true needs the stage local in test_env, where uat saves the build's images (ADR-007 §2.4)`);
  }

  const build = fr.meta.build;
  if (build) {
    // Within the limit for the FR's origin; egon's own FRs have their own (ADR-003, Boris, 2026-12-05).
    const allowed = buildLimitOf(profile, fr.meta.origin);
    const where = (kind: 'model' | 'effort') =>
      fr.meta.origin === 'agent' ? `sessions.build_allowed_by_agent.${kind} of the profile (or build_allowed's, where it has none)` : `sessions.build_allowed.${kind} of the profile`;
    if (build.model !== undefined && allowed.model !== undefined && !allowed.model.includes(build.model)) {
      problems.push(`${fr.path}: build.model '${build.model}' is not in ${where('model')}`);
    }
    if (build.effort !== undefined && allowed.effort !== undefined && !allowed.effort.includes(build.effort)) {
      problems.push(`${fr.path}: build.effort '${build.effort}' is not in ${where('effort')}`);
    }
  }
  return problems;
}

/** Where a capability's spec lies (ADR-011 §2.1). */
export function specFilePath(specs: string, capability: string): string {
  return `${specs}/${capability}/spec.md`;
}

/**
 * The lines `Spec:` against the profile, for an FR still to be built (ADR-011 §2.2): one below
 * every requirement while `paths.specs` is on, none while it is off; with `areas`, a capability
 * lies in one; a capability the FR creates (`new`) takes nothing but `new`; and `touches` leaves
 * the specs the core writes to the core.
 */
function specLineProblems(fr: Fr, profile: Profile): string[] {
  const requirements = requirementsOf(fr);
  if (requirements.length === 0) {
    // With `## Requirements` but none readable in it, its own problem says so.
    const section = fr.sections.find((s) => s.title === SECTION.newSpecs);
    return section && !fr.sections.some((s) => s.title === SECTION.requirements) ? [`${fr.path}:${section.line}: section '## ${SECTION.newSpecs}' belongs to an FR with '## ${SECTION.requirements}' and their 'Spec:' lines`] : [];
  }
  const problems: string[] = [];
  const specs = profile.paths.specs;
  if (specs === 'off') {
    for (const r of requirements.filter((r) => r.spec)) problems.push(`${fr.path}:${r.line}: ${r.id} has a 'Spec:' line, but paths.specs is off in the profile`);
    const section = fr.sections.find((s) => s.title === SECTION.newSpecs);
    if (section) problems.push(`${fr.path}:${section.line}: section '## ${SECTION.newSpecs}', but paths.specs is off in the profile`);
    return problems;
  }
  const kinds = new Map<string, Set<SpecChange>>();
  for (const r of requirements) {
    if (!r.spec) {
      problems.push(`${fr.path}:${r.line}: ${r.id} has no 'Spec:' line below its heading: 'Spec: <capability>, <${SPEC_CHANGES.join('|')}>', or 'Spec: none' for what is not behaviour of the system`);
      continue;
    }
    if (r.spec.kind === 'none') continue;
    const { capability, change } = r.spec;
    const area = capability.split('/')[0] ?? '';
    if (profile.areas.length > 0 && !profile.areas.includes(area)) {
      problems.push(`${fr.path}:${r.line}: ${r.id}: capability '${capability}' is in no area; with areas in the profile (${profile.areas.join(', ')}), its first segment must be one of them`);
    }
    kinds.set(capability, new Set([...(kinds.get(capability) ?? []), change]));
    const file = specFilePath(specs, capability);
    const toucher = fr.meta.touches.find((entry) => covers(entry, file));
    if (toucher) problems.push(`${fr.path}: touches entry '${toucher}' covers ${file}, which the core writes from the requirements; leave it out of touches`);
  }
  for (const [capability, changes] of kinds) {
    if (changes.has('new') && changes.size > 1) {
      problems.push(`${fr.path}: capability '${capability}' is new and ${[...changes].filter((c) => c !== 'new').join(', ')} at once; every requirement of a new capability says 'new'`);
    }
  }
  // A purpose is for a spec the FR starts: a capability it names `new`, or `added` where there is
  // no spec yet, which the check against the base decides (ADR-011 §2.2).
  for (const s of newSpecsOf(fr)) {
    const changes = kinds.get(s.capability);
    if (!changes || !(changes.has('new') || changes.has('added'))) {
      problems.push(`${fr.path}:${s.line}: '${s.capability}' is in ## ${SECTION.newSpecs}, but no requirement says 'Spec: ${s.capability}, new' or 'added'; a purpose is for a spec the FR starts`);
    }
  }
  return [...new Set(problems)];
}

/** The text of a section, for briefs and notices; undefined when the FR has none. */
export function sectionText(fr: Fr, title: string): string | undefined {
  const section = fr.sections.find((s) => s.title === title);
  return section ? section.raw.join('\n').trim() : undefined;
}

/** The FR's text without the section `title`, heading and body; unchanged when it has none. */
export function withoutSection(fr: Fr, title: string): string {
  return withoutSections(fr, [title]);
}

/** The FR's text without the sections `titles`; unchanged when it has none of them. */
export function withoutSections(fr: Fr, titles: readonly string[]): string {
  const text = fr.bytes.toString('utf8');
  const found = fr.sections.filter((s) => titles.includes(s.title));
  if (found.length === 0) return text;
  const lines = text.split('\n');
  // From the last one up, so the line numbers of the earlier ones still hold.
  for (const section of [...found].sort((a, b) => b.line - a.line)) lines.splice(section.line - 1, 1 + section.raw.length);
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}

/**
 * What a person does by hand before or after the merge (ADR-003 §2.3 no. 9); undefined when
 * the section says "None." or is missing.
 */
export function ownerChecklist(fr: Fr): string | undefined {
  const text = sectionText(fr, SECTION.ownerChecklist);
  return text === undefined || text === '' || /^(none|nothing)\.?$/i.test(text) ? undefined : text;
}

/** A top-level list item; the lines below it, up to the next one, belong to it. */
const CHECKLIST_ITEM = /^(?:[-*+]|[0-9]+[.)])[ \t]+/;
/** The template's mark of an item that is done before the merge; or before the build, earlier still. */
const BEFORE_MERGE = /^[*_]*before the (?:merge|build)\b/i;

/**
 * What the owner checklist still names once the FR is merged (Boris, 2026-12-06): every item
 * but those that begin with "Before the merge:", which the PR and the notice that waited for the
 * person carried already. An item without a mark stays: egon cannot tell it is done. A checklist
 * without a list is one item. Undefined when nothing is left.
 */
export function afterMergeChecklist(fr: Fr): string | undefined {
  const text = ownerChecklist(fr);
  if (text === undefined) return undefined;
  const items: string[][] = [];
  for (const line of text.split('\n')) {
    const last = items.at(-1);
    if (!last || CHECKLIST_ITEM.test(line)) items.push([line]);
    else last.push(line);
  }
  const left = items.filter(([first = '']) => !BEFORE_MERGE.test(first.replace(CHECKLIST_ITEM, '')));
  const rest = left.map((item) => item.join('\n')).join('\n').trim();
  return rest === '' ? undefined : rest;
}


/** The specs an FR starts with their purposes, `## New specs` (ADR-011 §2.2); empty without. */
export function newSpecsOf(fr: Fr): NewSpec[] {
  const section = fr.sections.find((s) => s.title === SECTION.newSpecs);
  return section ? parseNewSpecs(section, fr.path).specs : [];
}

/** The requirements of an FR in the form of ADR-011 §2.2; empty for one in the earlier form. */
export function requirementsOf(fr: Fr): Requirement[] {
  const section = fr.sections.find((s) => s.title === SECTION.requirements);
  return section ? parseRequirements(section, fr.path).requirements : [];
}

/**
 * What the review gives evidence for, with a line each for the PR description: the requirements
 * `R1`..`Rn`, or in the earlier form the acceptance requirements `1`..`N`.
 */
export function evidenceItems(fr: Fr): { readonly id: string; readonly text: string }[] {
  if (fr.sections.some((s) => s.title === SECTION.requirements)) return requirementsOf(fr).map((r) => ({ id: r.id, text: r.name }));
  const section = fr.sections.find((s) => s.title === SECTION.acceptance);
  if (!section) return [];
  return section.lines.flatMap((line) => {
    const m = /^([0-9]+)[.)][ \t]+(.*)$/.exec(line);
    return m ? [{ id: m[1] ?? '', text: (m[2] ?? '').trim() }] : [];
  });
}

/** The tests the build session writes first: the scenarios `R1.1`.., or `T1`..`Tn` in the earlier form. */
export function testIds(fr: Fr): string[] {
  if (fr.sections.some((s) => s.title === SECTION.requirements)) return requirementsOf(fr).flatMap((r) => r.scenarios.map((s) => s.id));
  const section = fr.sections.find((s) => s.title === SECTION.tests);
  return section ? [...new Set(testNumbers(section))].sort((a, b) => a - b).map((n) => `T${n}`) : [];
}
