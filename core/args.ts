// Argument parsing for commands, on node:util parseArgs. A bad argument is a UsageError.
import { parseArgs } from 'node:util';
import { UsageError } from './errors.ts';

export type FlagSpec = Record<string, { type: 'boolean' | 'string' }>;

export interface Parsed {
  readonly flags: Record<string, string | boolean | undefined>;
  readonly positionals: readonly string[];
}

export function parse(
  command: string,
  args: readonly string[],
  flags: FlagSpec,
  positionals: { min: number; max: number },
): Parsed {
  let result;
  try {
    result = parseArgs({ args: [...args], options: flags, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(`${(error as Error).message}; see 'egon help'`);
  }
  const count = result.positionals.length;
  if (count < positionals.min || count > positionals.max) {
    const wanted =
      positionals.min === positionals.max
        ? `${positionals.min}`
        : positionals.max === Infinity
          ? `at least ${positionals.min}`
          : `${positionals.min} to ${positionals.max}`;
    throw new UsageError(`${command} takes ${wanted} argument(s), got ${count}`);
  }
  return { flags: result.values as Parsed['flags'], positionals: result.positionals };
}

/** A four-digit FR ID from an argument. */
export function frIdArg(value: string | undefined): string {
  if (value === undefined || !/^[0-9]{4}$/.test(value)) {
    throw new UsageError(`expected a four-digit FR ID such as 0001, got '${value ?? ''}'`);
  }
  return value;
}
