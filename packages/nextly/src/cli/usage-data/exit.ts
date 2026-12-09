/**
 * The run's way out for code that must end it itself, such as a stopped
 * command once what it started has ended: the run's usage data is sent and
 * waited for (at most 2 seconds), then the process exits with the code given.
 *
 * Imports nothing, so a command reaching for it loads no usage data: the
 * run's own usage data registers how it ends when the run starts.
 *
 * @module cli/usage-data/exit
 */

/** How the run in progress ends its usage data, once it has started. */
let ending: ((exitCode: number) => Promise<void>) | undefined;

/** Records how the run in progress ends its usage data. */
export function setRunEnding(end: (exitCode: number) => Promise<void>): void {
  ending = end;
}

/** Ends the run with `exitCode`, once its usage data is sent. */
export async function exitRun(exitCode: number): Promise<never> {
  await ending?.(exitCode);
  return process.exit(exitCode);
}
