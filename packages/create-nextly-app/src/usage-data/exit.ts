/**
 * The installer's one way out of the process. Every stop part-way goes
 * through `stopInstall`, which records why the install stopped, waits for
 * what is still being sent (at most what is left of the run's 2 seconds,
 * never an error, never a word about it), and only then exits with the
 * run's own code. `process.exit` appears nowhere else in the installer's
 * source, which `one-exit-path.test.ts` holds.
 *
 * @experimental
 */
import { activeInstall, type InstallFailure } from "./run";

/**
 * A stop decided where exiting would skip the program's own ending: thrown
 * there, and ended through `stopInstall` by the program.
 *
 * @experimental
 */
export class InstallStop extends Error {
  constructor(
    readonly exitCode: number,
    readonly failure?: InstallFailure
  ) {
    super(`The install stopped with exit code ${exitCode}.`);
    this.name = "InstallStop";
  }
}

/**
 * Ends the run with `exitCode`: the closing event first, when the run's
 * usage data is on and none was recorded yet, then the wait for it, then
 * the exit.
 *
 * @experimental
 */
export async function stopInstall(
  exitCode: number,
  failure?: InstallFailure
): Promise<never> {
  const usage = activeInstall();
  if (usage) {
    if (failure) usage.failed(failure);
    await usage.end();
  }
  process.exit(exitCode);
}

/** The exit code of a run the person interrupted (128 + SIGINT). */
const INTERRUPTED = 130;

/**
 * Ctrl+C outside a question (a spinner, the package install): the install
 * is recorded as cancelled where it stood and the run exits with the
 * interrupted code once that is sent. A second Ctrl+C exits at once. At a
 * question the prompt reads Ctrl+C itself, as a cancel. Returns how to stop
 * listening.
 *
 * @experimental
 */
export function exitOnInterrupt(): () => void {
  let interrupted = false;
  const onInterrupt = () => {
    if (interrupted) process.exit(INTERRUPTED);
    interrupted = true;
    void stopInstall(INTERRUPTED, { error_code: "cancelled" });
  };
  process.on("SIGINT", onInterrupt);
  return () => {
    process.removeListener("SIGINT", onInterrupt);
  };
}
