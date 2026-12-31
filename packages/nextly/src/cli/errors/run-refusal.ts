/**
 * The refusal a whole run ends with, whatever its command made of the error on the way out.
 *
 * Some refusals belong to the run rather than to a command: database settings that name two
 * different databases are refused where a command checks its database settings or opens its
 * database, whichever comes first. A command ends that refusal its own way (in the error shape,
 * or as the document `--json` asks for, or through a wrapper that words the failure as its own),
 * so the refusal is recorded here when it is found, and every ending reads it: the run ends
 * with exit 2, or with 1 where the command is a check whose 2 is a verdict
 * ({@link setRefusalStatus}).
 *
 * It imports nothing but a type, so the error catalogue that reads it stays light.
 *
 * @module cli/errors/run-refusal
 */

import type { CliError } from "./cli-error";

let refused: CliError | undefined;

let status: 1 | 2 = 2;

/** Records `error` as the refusal the run ends with. */
export function recordRunRefusal(error: CliError): void {
  refused = error;
}

/** The refusal the run met, if it met one: the error it ends with, under {@link refusalStatus}. */
export function runRefusal(): CliError | undefined {
  return refused;
}

/**
 * Sets the exit code the run's refusal ends with. A check read by its exit code, where 2 says it
 * looked and found something out of step, sets 1: a refused run looked at nothing.
 */
export function setRefusalStatus(code: 1 | 2): void {
  status = code;
}

/** The exit code the run's refusal ends with: 2 unless the command set 1. */
export function refusalStatus(): 1 | 2 {
  return status;
}

/** Forgets the refusal, as a new run starts in the same process. */
export function startRunWithoutRefusal(): void {
  refused = undefined;
  status = 2;
}
