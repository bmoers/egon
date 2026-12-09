// Specs (ADR-011): what the system does today, one file per capability,
// <paths.specs>/<capability>/spec.md, in OpenSpec's format. The core writes them from an FR's
// requirements in finalize, word for word and without a model (§2.5), and keeps an index of
// them for people, <paths.specs>/README.md.
import { requirementsOf, specFilePath, type Fr, type Requirement, type SpecChange } from './fr.ts';
import type { Profile } from './profile.ts';

export const INDEX_FILE = 'README.md';

/** A spec read from its file: what comes before its requirements, the requirements, the rest. */
export interface SpecDoc {
  /** `# <title>` */
  readonly title: string;
  /**
   * The line "Started by FR …" of a spec that does not describe its capability whole yet: a quote
   * below the title, `> Started by FR 0042. Run /egon:specs …`; before v0.24.1 a plain line.
   */
  readonly startedBy?: string;
  /** The text of `## Purpose`. */
  readonly purpose: readonly string[];
  /** Every line up to the first requirement: title, purpose, `## Requirements`. */
  readonly head: readonly string[];
  /** `### Requirement: <name>` and everything below it up to the next one. */
  readonly requirements: readonly { readonly name: string; readonly lines: readonly string[] }[];
  /** From the next `## ` section after the requirements on, kept as it is. */
  readonly tail: readonly string[];
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const TITLE = /^#[ \t]+(.+?)[ \t]*$/;
const SECTION = /^ {0,3}##(?!#)[ \t]+(.+?)[ \t]*$/;
const REQUIREMENT = /^ {0,3}###(?!#)[ \t]+Requirement:[ \t]*(.*?)[ \t]*$/;
const OTHER_H3 = /^ {0,3}###(?!#)[ \t]/;
export const STARTED_BY = /^(?:>[ \t]*)?Started by FR ([0-9]{4})\b/;

/** The lines of a text, without the empty one after its last newline. */
function linesOf(text: string): string[] {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** The lines without blank lines at either end. */
export function trimBlank(lines: readonly string[]): string[] {
  let a = 0;
  let b = lines.length;
  while (a < b && (lines[a] ?? '').trim() === '') a++;
  while (b > a && (lines[b - 1] ?? '').trim() === '') b--;
  return lines.slice(a, b);
}

const key = (name: string) => name.trim().toLowerCase();

/** Reads a spec; what keeps the core from reading it comes back as problems. */
export function parseSpec(text: string, path: string): { doc?: SpecDoc; problems: string[] } {
  const problems: string[] = [];
  const lines = linesOf(text);
  let fence: { char: string; length: number } | undefined;
  let title: string | undefined;
  let startedBy: string | undefined;
  let section: string | undefined;
  let seenPurpose = false;
  let seenRequirements = false;
  const purpose: string[] = [];
  const head: string[] = [];
  const requirements: { name: string; lines: string[] }[] = [];
  const tail: string[] = [];
  lines.forEach((line, index) => {
    const at = `${path}:${index + 1}`;
    const target = () => (tail.length > 0 || (seenRequirements && section !== 'Requirements') ? tail : requirements.at(-1)?.lines ?? head);
    if (fence) {
      const closer = FENCE_CLOSE.exec(line)?.[1];
      if (closer && closer[0] === fence.char && closer.length >= fence.length) fence = undefined;
      if (section === 'Purpose') purpose.push(line);
      target().push(line);
      return;
    }
    const opener = FENCE_OPEN.exec(line)?.[1];
    if (opener) fence = { char: opener[0] ?? '`', length: opener.length };
    if (!opener && title === undefined && line.trim() !== '') {
      const t = TITLE.exec(line)?.[1];
      if (t === undefined) problems.push(`${at}: a spec starts with its title, '# <capability>'`);
      title = t ?? '';
      head.push(line);
      return;
    }
    const s = opener ? undefined : SECTION.exec(line)?.[1];
    if (s !== undefined) {
      if (seenRequirements && section === 'Requirements') {
        section = s;
        tail.push(line);
        return;
      }
      section = s;
      if (s === 'Purpose') seenPurpose = true;
      if (s === 'Requirements') {
        if (!seenPurpose) problems.push(`${at}: '## Requirements' comes after '## Purpose'`);
        seenRequirements = true;
      }
      target().push(line);
      return;
    }
    if (!opener && section === undefined && STARTED_BY.test(line.trim())) startedBy = line.trim();
    if (!opener && section === 'Requirements' && tail.length === 0) {
      const r = REQUIREMENT.exec(line);
      if (r) {
        const name = r[1] ?? '';
        if (name === '') problems.push(`${at}: a requirement has no name ('### Requirement: <name>')`);
        else if (requirements.some((q) => key(q.name) === key(name))) problems.push(`${at}: the requirement '${name}' is there twice`);
        requirements.push({ name, lines: [line] });
        return;
      }
      if (OTHER_H3.test(line)) problems.push(`${at}: '${line.trim()}' in '## Requirements': a requirement is '### Requirement: <name>'`);
    }
    if (section === 'Purpose') purpose.push(line);
    target().push(line);
  });
  if (fence) problems.push(`${path}: a code fence is not closed`);
  if (title === undefined) problems.push(`${path}: the spec is empty`);
  if (!seenPurpose) problems.push(`${path}: '## Purpose' is missing`);
  if (!seenRequirements) problems.push(`${path}: '## Requirements' is missing`);
  if (problems.length > 0) return { problems };
  return {
    doc: { title: title ?? '', ...(startedBy ? { startedBy } : {}), purpose: trimBlank(purpose), head, requirements, tail },
    problems,
  };
}

/**
 * The spec as a file. What the core did not change stays as it was, blank lines included; a
 * blank line goes in only where two parts would touch. A newline at the end.
 */
export function renderSpec(doc: SpecDoc): string {
  const out: string[] = [...doc.head];
  for (const part of [...doc.requirements.map((r) => r.lines), ...(doc.tail.length > 0 ? [doc.tail] : [])]) {
    if (out.length > 0 && (out.at(-1) ?? '').trim() !== '') out.push('');
    out.push(...part);
  }
  return `${trimBlank(out).join('\n')}\n`;
}

/** An FR's requirement as it stands in a spec: `### Requirement:`, its text, its scenarios. */
export function requirementBlock(r: Requirement): string[] {
  const lines = [`### Requirement: ${r.name}`, '', ...trimBlank(r.text)];
  for (const s of r.scenarios) lines.push('', `#### Scenario: ${s.name}`, '', ...trimBlank(s.body));
  return lines;
}

/** A capability's title: its last segment, words with spaces, the first in capitals. */
export function capabilityTitle(capability: string): string {
  const words = (capability.split('/').at(-1) ?? capability).replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The line of a spec the core starts for a capability that had behaviour before its first FR: a
 * quote below the title, a call to the person (Boris, 2026-12-08), since the spec itself is the
 * project's and says what the system does.
 */
export function startedByLine(id: string): string {
  return `> Started by FR ${id}. Run /egon:specs to complete this spec with what was there before.`;
}

/**
 * The purpose of a spec the core starts without one from the FR (ADR-011 §2.5): OpenSpec's
 * placeholder, with the FR in place of the change, so that `openspec validate` flags it as well.
 */
export function purposePlaceholder(id: string): string {
  return `TBD - created by FR ${id}. Update Purpose after merge.`;
}

/** A purpose nobody wrote yet: it opens with `TBD` or `TODO`, as OpenSpec reads it. */
const PLACEHOLDER = /^(?:TBD|TODO)\b/;

/** Whether a spec's purpose is written: not empty, and not the placeholder. */
export function purposeWritten(purpose: readonly string[]): boolean {
  const first = trimBlank(purpose)[0]?.trim();
  return first !== undefined && !PLACEHOLDER.test(first);
}

/** A requirement of the FR with the capability its line `Spec:` names. */
export interface SpecEdit {
  readonly capability: string;
  readonly change: SpecChange;
  readonly requirement: Requirement;
}

/** The FR's requirements that change a spec, in their order. */
export function specEdits(requirements: readonly Requirement[]): SpecEdit[] {
  return requirements.flatMap((r) => (r.spec?.kind === 'capability' ? [{ capability: r.spec.capability, change: r.spec.change, requirement: r }] : []));
}

/**
 * The specs after the FR (ADR-011 §2.5): `added` appends a requirement, `changed` replaces the
 * one of its name, `removed` deletes it, `new` starts the capability's spec. A spec the core
 * starts takes its purpose from the FR's `## New specs`, or the placeholder; a spec that exists
 * keeps its own. A spec that loses its last requirement goes (null). `bases` holds each named
 * capability's spec on the base, or undefined where it has none. What cannot be applied comes
 * back as problems, nothing applied.
 */
export function applyEdits(
  bases: ReadonlyMap<string, string | undefined>,
  edits: readonly SpecEdit[],
  fr: { readonly id: string; readonly purposes: ReadonlyMap<string, readonly string[]> },
  path: (capability: string) => string,
): { files: Map<string, string | null>; problems: string[] } {
  const problems: string[] = [];
  const files = new Map<string, string | null>();
  for (const capability of [...new Set(edits.map((e) => e.capability))]) {
    const mine = edits.filter((e) => e.capability === capability);
    const file = path(capability);
    const base = bases.get(capability);
    let doc: SpecDoc;
    if (base === undefined) {
      const missing = mine.filter((e) => e.change === 'changed' || e.change === 'removed');
      if (missing.length > 0) {
        problems.push(`${file} does not exist, so ${missing.map((e) => e.requirement.id).join(', ')} cannot change or remove a requirement in it`);
        continue;
      }
      const fresh = mine.every((e) => e.change === 'new');
      const given = trimBlank(fr.purposes.get(capability) ?? []);
      const purpose = given.length > 0 ? given : [purposePlaceholder(fr.id)];
      doc = {
        title: capabilityTitle(capability),
        purpose,
        head: [`# ${capabilityTitle(capability)}`, '', ...(fresh ? [] : [startedByLine(fr.id), '']), '## Purpose', '', ...purpose, '', '## Requirements'],
        requirements: [],
        tail: [],
      };
    } else {
      const read = parseSpec(base, file);
      if (!read.doc) {
        problems.push(...read.problems);
        continue;
      }
      if (mine.some((e) => e.change === 'new')) {
        problems.push(`${file} exists already, so '${capability}' is not new: its requirements are added, changed or removed`);
        continue;
      }
      doc = read.doc;
    }
    let requirements = [...doc.requirements];
    for (const e of mine) {
      const name = e.requirement.name;
      const at = requirements.findIndex((r) => key(r.name) === key(name));
      const block = { name, lines: requirementBlock(e.requirement) };
      if (e.change === 'new' || e.change === 'added') {
        if (at >= 0) problems.push(`${file} has a requirement '${name}' already, so ${e.requirement.id} cannot add it`);
        else requirements.push(block);
      } else if (at < 0) {
        problems.push(`${file} has no requirement '${name}', so ${e.requirement.id} cannot ${e.change === 'changed' ? 'change' : 'remove'} it`);
      } else if (e.change === 'changed') {
        requirements = requirements.map((r, i) => (i === at ? block : r));
      } else {
        requirements = requirements.filter((_, i) => i !== at);
      }
    }
    files.set(file, requirements.length === 0 ? null : renderSpec({ ...doc, requirements }));
  }
  return problems.length > 0 ? { files: new Map(), problems } : { files, problems };
}

/** A capability from the path of its spec below `specs`; undefined for any other file. */
export function capabilityOf(specs: string, path: string): string | undefined {
  const m = new RegExp(`^${specs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(.+)/spec\\.md$`).exec(path);
  return m?.[1];
}

/**
 * The index of the specs (ADR-011): each capability with the first paragraph of its purpose,
 * the ones in a folder under its name, a spec not complete yet marked so. The core writes it;
 * a person edits the specs.
 */
export function renderIndex(specs: ReadonlyMap<string, string>): string {
  const entries = [...specs.entries()]
    .map(([capability, text]) => {
      const doc = parseSpec(text, capability).doc;
      const written = purposeWritten(doc?.purpose ?? []);
      const paragraph = written ? (trimBlank(doc?.purpose ?? []).join('\n').split(/\n[ \t]*\n/)[0]?.replace(/\s+/g, ' ').trim() ?? '') : '';
      const started = doc?.startedBy ? STARTED_BY.exec(doc.startedBy)?.[1] : undefined;
      const open = started ? ` Not complete yet (started by FR ${started}).` : '';
      return { capability, line: `${paragraph || 'Its purpose is not written yet.'}${open}` };
    })
    .sort((a, b) => (a.capability < b.capability ? -1 : 1));
  const lines = [
    '# Specs',
    '',
    'What the system does today, one spec per capability. egon writes this list whenever it',
    'changes a spec; change the specs, never this list.',
  ];
  const flat = entries.filter((e) => !e.capability.includes('/'));
  if (flat.length > 0) lines.push('', ...flat.map((e) => `- [${e.capability}](${e.capability}/spec.md): ${e.line}`));
  const groups = [...new Set(entries.filter((e) => e.capability.includes('/')).map((e) => e.capability.split('/')[0] ?? ''))];
  for (const group of groups) {
    lines.push('', `## ${group}`, '');
    for (const e of entries.filter((x) => x.capability.startsWith(`${group}/`))) {
      lines.push(`- [${e.capability.slice(group.length + 1)}](${e.capability}/spec.md): ${e.line}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The paths the core writes for an FR's specs: each capability it names and the index. */
export function specPathsOf(fr: Fr, profile: Pick<Profile, 'paths'>): string[] {
  const specs = profile.paths.specs;
  if (specs === 'off') return [];
  const capabilities = [...new Set(specEdits(requirementsOf(fr)).map((e) => e.capability))];
  return capabilities.length === 0 ? [] : [...capabilities.map((c) => specFilePath(specs, c)), `${specs}/${INDEX_FILE}`];
}
