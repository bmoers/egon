// Exit codes of every egon command. Callers (the run loop, skills, humans) branch on
// these, so they are part of the interface and never change meaning.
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

export class EgonError extends Error {
  readonly exitCode: ExitCode;

  constructor(message: string, exitCode: ExitCode) {
    super(message);
    this.name = new.target.name;
    this.exitCode = exitCode;
  }
}

/** Bad invocation or configuration. */
export class UsageError extends EgonError {
  constructor(message: string) {
    super(message, EXIT.usage);
  }
}

/** A check or gate said no. */
export class Refused extends EgonError {
  constructor(message: string) {
    super(message, EXIT.refused);
  }
}

/** Something technical broke. The FR goes to state Failed and is reported. */
export class Failure extends EgonError {
  constructor(message: string) {
    super(message, EXIT.failed);
  }
}
