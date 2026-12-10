/**
 * The stable code of the error a run is ending with, as the CLI printed it,
 * for usage data to send beside the exit code. Only the code is kept: never
 * the message, which can hold a path or a name.
 *
 * Imports nothing, so the error reporting that records it stays as light as
 * it was.
 *
 * @module cli/usage-data/run-error
 */

let printed: string | undefined;

/** Records `code` as the run's error: the last one printed is the one it ends with. */
export function recordRunErrorCode(code: string): void {
  printed = code;
}

/** The code of the last error the run printed, if it printed one. */
export function runErrorCode(): string | undefined {
  return printed;
}
