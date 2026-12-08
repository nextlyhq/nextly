/**
 * The refusal a whole run ends with, whatever its command made of the error on the way out.
 *
 * Some refusals belong to the run rather than to a command: database settings that name two
 * different databases are refused at the first moment any command reaches for its database,
 * which may be the program's first line, the command's settings check or its connection. Each
 * of those ends differently (the entry point, a command's own catch, a wrapper that words the
 * failure as its own), so the refusal is recorded here when it is thrown, and every ending
 * reads it: the run ends with it, exit 2.
 *
 * It imports nothing but a type, so the error catalogue that reads it stays light.
 *
 * @module cli/errors/run-refusal
 */

import type { CliError } from "./cli-error";

let refused: CliError | undefined;

/** Records `error` as the refusal the run ends with, and throws it. */
export function refuseRun(error: CliError): never {
  refused = error;
  throw error;
}

/** The refusal the run met, if it met one: the error it ends with, exit 2. */
export function runRefusal(): CliError | undefined {
  return refused;
}

/** Forgets the refusal, as a new run starts in the same process. */
export function startRunWithoutRefusal(): void {
  refused = undefined;
}
