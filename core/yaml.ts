// YAML for profiles and FR frontmatter, through the vendored `yaml` package (ADR-002 §4).
//
// Always the failsafe schema: every scalar stays a string. Under the core schema `0001`
// would become the number 1 (and `0010` the number 8 under YAML 1.1); IDs are strings
// (ADR-002 §4). Callers check and convert types themselves. Whether a scalar was quoted is
// kept, because IDs must be quoted in the file so that every other reader (a project's CI
// with the default schema) sees a string too.
import { isScalar, parseDocument } from '../vendor/yaml/dist/index.js';
import { UsageError } from './errors.ts';

/** A parsed YAML value under the failsafe schema. */
export type YamlValue = string | YamlValue[] | { [key: string]: YamlValue };

export type YamlPath = readonly (string | number)[];

export interface ParsedYaml {
  readonly value: YamlValue | undefined;
  /** True when the node at `path` is a plain (unquoted) scalar. */
  isPlain(path: YamlPath): boolean;
}

export function parseYamlDocument(text: string, source: string): ParsedYaml {
  const doc = parseDocument(text, { schema: 'failsafe', uniqueKeys: true });
  const first = doc.errors[0];
  if (first) {
    const at = first.linePos?.[0];
    const where = at ? `${source}:${at.line}:${at.col}` : source;
    throw new UsageError(`${where}: ${first.message.split('\n')[0]}`);
  }
  let value: YamlValue | undefined;
  try {
    // An empty document is null even under the failsafe schema.
    value = (doc.toJS({ maxAliasCount: 0 }) ?? undefined) as YamlValue | undefined;
  } catch (error) {
    // yaml throws plain errors here (e.g. ReferenceError for an alias); they are still a
    // problem of the file, not of the core.
    throw new UsageError(`${source}: ${(error as Error).message}`);
  }
  return {
    value,
    isPlain(path) {
      const node = doc.getIn(path, true);
      return isScalar(node) && node.type === 'PLAIN';
    },
  };
}

export function parseYaml(text: string, source: string): YamlValue | undefined {
  return parseYamlDocument(text, source).value;
}

export function isMap(value: YamlValue | undefined): value is { [key: string]: YamlValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
