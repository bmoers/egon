// Stop conditions (ADR-005 §2.1). A session reports one with its number and evidence; the core
// carries it out and never decides one itself. An FR may add its own in `## Stop conditions`;
// they are named `fr-<n>`.
import { UsageError } from './errors.ts';

export const GENERAL_STOPS: Readonly<Record<string, string>> = {
  '1': 'the FR is ambiguous, and a question does not resolve it',
  '2': 'a requirement or scenario of the FR would have to change (a test or acceptance requirement in the earlier form)',
  '3': 'a contract or decision of the project would have to change, and the FR does not name it in touches',
  '4': 'a dependency, binary, action, secret or permission would be needed that new_dependencies does not name',
  '5': "a dependency has a licence outside the project's allowed list",
  '6': 'a path outside touches would have to change, or the branch changed the agent configuration',
  '7': 'the fix loop is exhausted',
  '8': 'a secret is in the diff that the FR does not ask for as test data, or a security finding survives the triage and cannot be fixed within the FR',
  '9': 'a check after the merge failed, or a run on the base after the merge is red',
  '10': 'a UI would need a component, token or screen the design system has not confirmed',
  '11': 'a question stayed unanswered until limits.answer_hours',
  '12': 'a person chose to block the FR: a check stayed red that egon could neither explain nor fix, or its pull request was closed without a merge',
};

/** The text of a stop condition; `fr-<n>` names the FR's own condition n. */
export function stopTitle(condition: string): string {
  const general = GENERAL_STOPS[condition];
  if (general) return general;
  const own = /^fr-([1-9][0-9]*)$/.exec(condition)?.[1];
  if (own) return `stop condition ${own} of the FR`;
  throw new UsageError(`unknown stop condition '${condition}': 1 to 12, or fr-<n> for the FR's own`);
}

/** Stops that move an FR to blocked/. Number 9 happens after the merge and halts the queue instead. */
export function blockingStop(condition: string): string {
  if (condition === '9') throw new UsageError('stop condition 9 halts the queue after a merge; it does not block an FR');
  return stopTitle(condition);
}
