// A feature request file (ADR-003 §2.3): frontmatter, sections, and the rules that depend on
// the folder it lies in. Headings and keys are English whatever `language` says; the core
// reads them.
import { UsageError } from './errors.ts';
import { splitFrontmatter } from './frontmatter.ts';
import { AREA_NAME, buildLimitOf, EFFORTS, Fields, MODEL_NAME, type Effort, type Profile } from './profile.ts';
import { isAgentConfig, touchesEntryProblem } from './touches.ts';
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

/** Where an FR lies in `status`: same area, same file name (finalize, the blocking PR). */
export function frPathIn(fr: Pick<Fr, 'path' | 'area'>, features: string, status: FrStatus): string {
  return `${features}/${status}/${fr.area === undefined ? '' : `${fr.area}/`}${fr.path.split('/').pop() ?? ''}`;
}

export const SECTION = {
  goal: 'Goal',
  context: 'Context',
  scope: 'Scope',
  outOfScope: 'Out of scope',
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
const REQUIRED: readonly string[] = [
  SECTION.goal,
  SECTION.context,
  SECTION.scope,
  SECTION.outOfScope,
  SECTION.acceptance,
  SECTION.tests,
  SECTION.stopConditions,
  SECTION.ownerChecklist,
];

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
      problems.push(`${fr.path}: lies in the area ${fr.area}/, but the profile sets no areas`);
    } else if (profile.areas.length > 0 && fr.area === undefined) {
      problems.push(`${fr.path}: lies in no area; with areas in the profile (${listed}), an FR in draft/ and ready/ lies in one of them`);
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

  if (fr.meta.design !== undefined && fr.status === 'ready') {
    problems.push(`${fr.path}: design FRs follow ADR-007, which is not built before Phase 4`);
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


/** The acceptance requirements with their first line, for the PR description. */
export function acceptanceItems(fr: Fr): { readonly n: number; readonly text: string }[] {
  const section = fr.sections.find((s) => s.title === SECTION.acceptance);
  if (!section) return [];
  return section.lines.flatMap((line) => {
    const m = /^([0-9]+)[.)][ \t]+(.*)$/.exec(line);
    return m ? [{ n: Number(m[1]), text: (m[2] ?? '').trim() }] : [];
  });
}

/** How many test requirements `Tn` the FR has. */
export function testCount(fr: Fr): number {
  const section = fr.sections.find((s) => s.title === SECTION.tests);
  return section ? new Set(testNumbers(section)).size : 0;
}
