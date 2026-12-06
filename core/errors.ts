// Exit codes of every egon command. Callers (the run loop, skills, humans) branch on
// these, so they are part of the interface and never change meaning.
import type { Turn, TurnStep } from './text.ts';

export const EXIT = {
  ok: 0,
  /** A check did not pass or a gate refused. Nothing technical went wrong. */
  refused: 1,
  /** Bad invocation or bad configuration (profile, FR file). */
  usage: 2,
  /** Technical failure: a tool is missing, a call failed, a time limit hit (state Failed). */
  failed: 3,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/**
 * What a person does about an error, set apart in a block "Your turn" after the error's line
 * (Boris, 2026-12-06: a command buried in the line is easy to miss). With `again`, the CLI adds
 * the step that runs the same command again.
 */
export interface ErrorTurn extends Turn {
  readonly again?: boolean;
}

export class EgonError extends Error {
  readonly exitCode: ExitCode;
  /** The person's steps; undefined when the error asks nothing of them. */
  readonly turn: ErrorTurn | undefined;

  constructor(message: string, exitCode: ExitCode, turn?: ErrorTurn) {
    super(message);
    this.name = new.target.name;
    this.exitCode = exitCode;
    this.turn = turn;
  }
}

/** Bad invocation or configuration. */
export class UsageError extends EgonError {
  constructor(message: string, turn?: ErrorTurn) {
    super(message, EXIT.usage, turn);
  }
}

/** A check or gate said no. */
export class Refused extends EgonError {
  constructor(message: string, turn?: ErrorTurn) {
    super(message, EXIT.refused, turn);
  }
}

/** Something technical broke. The FR goes to state Failed and is reported. */
export class Failure extends EgonError {
  constructor(message: string, turn?: ErrorTurn) {
    super(message, EXIT.failed, turn);
  }
}

/** A step of a turn: what it is for, then the commands to copy as they are. */
export function step(say: string, ...copy: string[]): TurnStep {
  return copy.length > 0 ? { say, copy } : { say };
}

/** The turn for "run this one command": a single step. */
export function runIt(say: string, command: string, where?: string): ErrorTurn {
  return { ...(where ? { where } : {}), steps: [step(say, command)] };
}

/**
 * An error as one line of text, its steps included, for where no block fits: a notice on a
 * channel, a run's last failure, an event in the log.
 */
export function errorText(error: unknown): string {
  const message = ((error as Error)?.message || String(error)).trim();
  const turn = error instanceof EgonError ? error.turn : undefined;
  if (!turn) return message;
  return `${message}; ${stepsText(turn)}`;
}

/** A turn's steps as one line, their commands included: a fix next to a problem (doctor). */
export function stepsText(turn: ErrorTurn): string {
  return turn.steps.map((s) => [s.say.replace(/[:.]\s*$/, ''), ...(s.copy ?? [])].join(': ')).join('; ');
}
