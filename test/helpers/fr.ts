// Builds FR files and profiles for tests.

export interface FrOptions {
  readonly id?: string;
  /** Extra or replaced frontmatter lines, appended verbatim after the defaults. */
  readonly frontmatter?: string;
  /** Replaces the default frontmatter completely. */
  readonly rawFrontmatter?: string;
  readonly dependsOn?: string;
  readonly touches?: string;
  /** Replaces the body completely. */
  readonly body?: string;
  /** Appended after the default body. */
  readonly append?: string;
}

export const VALID_BODY = `# Title line

## Goal

Do the thing.

## Context

Why.

## Scope

What.

\`\`\`
## not a section, inside a fence
\`\`\`

## Out of scope

Nothing else.

## Acceptance requirements

1. The thing works.
2. The pull request description maps each requirement to its evidence.

## Test requirements

### T1. Works

Input and expectation.

### T2. Edge

Edge case.

## Stop conditions

None beyond the general ones.

## Owner checklist

None.
`;

/** A valid body in the form of ADR-011 §2.2: requirements with scenarios, and an approach. */
export const REQUIREMENTS_BODY = `# Title line

## Goal

Do the thing.

## Context

Why.

## Scope

What.

## Out of scope

Nothing else.

## Approach

A plain function; no new module.

## Requirements

### R1: Slug from a title

Spec: slugs, new

The slug of a title is its words in lower case, joined by hyphens.

#### R1.1: Two words

- **WHEN** the title is "Hello World"
- **THEN** the slug is "hello-world"

#### R1.2: Empty title

- **WHEN** the title is empty
- **THEN** the slug is empty
- **AND** nothing is thrown

### R2: The README names it

Spec: none

The README says how a slug is made. The review decides it from the README.

\`\`\`
### R9: not a requirement, inside a fence
\`\`\`

## Stop conditions

None beyond the general ones.

## Owner checklist

None.
`;

export function frText(options: FrOptions = {}): string {
  const id = options.id ?? '0001';
  const frontmatter =
    options.rawFrontmatter ??
    [
      `id: "${id}"`,
      'title: A small feature',
      'origin: owner',
      `depends_on: ${options.dependsOn ?? '[]'}`,
      `touches: ${options.touches ?? '[src/, README.md]'}`,
      'new_dependencies: {}',
      ...(options.frontmatter ? [options.frontmatter] : []),
    ].join('\n');
  return `---\n${frontmatter}\n---\n\n${options.body ?? VALID_BODY}${options.append ?? ''}`;
}

export function profileText(frontmatter = '', body = 'Project instructions.\n'): string {
  return `---\n${frontmatter}\n---\n\n${body}`;
}
