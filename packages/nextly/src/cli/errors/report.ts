/**
 * Printing the error a command ends with, and ending it.
 *
 * Every path that ends a command with an error comes here, so every one prints the same shape:
 * a command's own catch through {@link exitWithError}, and the entry point, for an error thrown
 * out of a command, through {@link reportCliError}.
 *
 * @module cli/errors/report
 */

import pc from "picocolors";

import { storableErrorOf } from "../../errors/failure-text";
import { debugSwitchOn } from "../../shared/lib/debug-switch";
import { runConsentRefusal } from "../local-owner/setup-only";
import { recordRunErrorCode } from "../usage-data/run-error";
import type { Logger } from "../utils/logger";

import type { CliError } from "./cli-error";
import { toCliError } from "./from-thrown";
import { formatCliError } from "./render";
import { refusalStatus, runRefusal } from "./run-refusal";

/**
 * Whether the error, which goes to standard error, is coloured. picocolors judges standard output,
 * so `nextly migrate 2> errors.log` from a terminal would write escape codes into the log. Its
 * answer still decides `NO_COLOR` and `--no-color`; a terminal on standard error decides the rest.
 */
function colorsOnStandardError(): boolean {
  return pc.isColorSupported && process.stderr.isTTY === true;
}

/**
 * Makes `stream`'s writes finish before they return. Written to a pipe, as under CI or a
 * caller capturing output, they may otherwise still be pending when `process.exit` ends the
 * process, cutting the error's last lines off. Node's handle offers it; nothing changes where it
 * does not.
 */
function finishWritesBeforeExit(stream: NodeJS.WriteStream): void {
  const handle = (
    stream as { _handle?: { setBlocking?: (on: boolean) => void } }
  )._handle;
  handle?.setBlocking?.(true);
}

/**
 * Who hears of each error as it is printed. A caller that runs another command's code inside its
 * own, as `nextly plugins add` runs type generation, learns from this which error that code ended
 * on, since the code itself only prints it and exits.
 */
const reportListeners = new Set<(error: CliError) => void>();

/** Be told of each error {@link reportCliError} prints, as read; returns the unsubscribe. */
export function onCliErrorReported(
  listener: (error: CliError) => void
): () => void {
  reportListeners.add(listener);
  return () => {
    reportListeners.delete(listener);
  };
}

export interface ReportOptions {
  verbose?: boolean;
  noColor?: boolean;
}

/**
 * Prints `error` in the error shape on standard error, whatever its quiet setting, and returns it
 * as read. `DEBUG=1` or `DEBUG=true` counts as `--verbose`, as it did before the flag reached
 * errors.
 */
export function reportCliError(
  error: unknown,
  options: ReportOptions = {}
): CliError {
  const cliError = toCliError(error);
  // The code, and only the code, goes with the run's usage data when it ends.
  recordRunErrorCode(cliError.code);
  for (const listener of reportListeners) listener(cliError);
  // Every caller exits right after, or ends soon: the lines must not be left pending.
  finishWritesBeforeExit(process.stderr);
  // The one debug switch, read as the fallback console logger reads it.
  const debug = debugSwitchOn();
  console.error(
    formatCliError(cliError, {
      verbose: options.verbose === true || debug,
      color: options.noColor !== true && colorsOnStandardError(),
    })
  );
  return cliError;
}

/**
 * Prints `error` in the error shape with the run's `--verbose` and `--no-color`, and returns it as
 * read: for a command that sets its own exit code after.
 */
export function printCliError(
  logger: Pick<Logger, "getOptions">,
  error: unknown
): CliError {
  // A logger without options (a caller's stub) reads as the defaults.
  const { verbose, noColor } =
    typeof logger.getOptions === "function" ? logger.getOptions() : {};
  return reportCliError(error, { verbose, noColor });
}

/**
 * Prints `error` in the error shape, with the run's `--verbose` and `--no-color`, and exits with
 * `status`: 1 unless a command gives a status of its own for this error, as `nextly migrate`
 * does for an edited migration. The print and the exit stay in one place, so no command can end
 * on a status without the shape.
 */
export function exitWithError(
  logger: Pick<Logger, "getOptions">,
  error: unknown,
  status: 1 | 2 | 3 = 1
): never {
  const ending = endingOf(error, status);
  printCliError(logger, ending.error);
  return process.exit(ending.status);
}

/**
 * The status a run that failed with `error` ends with, as {@link exitWithError} ends it: the
 * run's refusal's or a refused consent's first, else `status`. For a run whose error a command it
 * reused printed already (`nextly plugins add` running type generation), which ends without
 * printing it a second time.
 */
export function endingStatusOf(
  error: unknown,
  status: 1 | 2 | 3 = 1
): 1 | 2 | 3 {
  return endingOf(error, status).status;
}

/**
 * What a run that failed with `error` ends with: the refusal of a consent to delete data where
 * the run met one (`runConsentRefusal`), or the run's own refusal (`runRefusal`, database settings
 * that name two databases), whatever wrapped it on the way out (a pipeline that reports a failure
 * as a result, a command that words it as its own); `error` otherwise. A refused consent ends with
 * 2, the run's refusal with `refusalStatus`.
 */
function endingOf(
  error: unknown,
  status: 1 | 2 | 3
): { error: unknown; status: 1 | 2 | 3 } {
  const consent = runConsentRefusal();
  if (consent !== undefined) return { error: consent, status: 2 };
  const refused = runRefusal();
  return refused === undefined
    ? { error, status }
    : { error: refused, status: refusalStatus() };
}

/**
 * Prints `error` in the error shape and sets the exit code (1 unless `status` says otherwise),
 * letting the process end on its own: for a command whose pending output or handles must finish
 * before it exits.
 */
export function failWithError(
  logger: Pick<Logger, "getOptions">,
  error: unknown,
  status: 1 | 2 | 3 = 1
): void {
  const ending = endingOf(error, status);
  printCliError(logger, ending.error);
  process.exitCode = ending.status;
}

/**
 * Ends a `--json` command that failed with `error`: prints its one document, which carries the
 * error, and exits 1, or with `refusalStatus` where the run met its own refusal (`runRefusal`), as
 * every other ending does. The
 * shape is not printed as well, so a caller reading standard output and error together still gets
 * exactly one JSON document.
 */
export function exitWithJsonError(document: unknown, error?: unknown): never {
  const refused = runRefusal();
  // The code of what the run ended on, the run's own refusal first, goes with its usage data as
  // the text shape's would.
  const cause = refused ?? error;
  if (cause !== undefined) recordRunErrorCode(toCliError(cause).code);
  // Before the write, so the document arrives whole even on a pipe.
  finishWritesBeforeExit(process.stdout);
  console.log(JSON.stringify(storableErrorOf(document), null, 2));
  return process.exit(refused === undefined ? 1 : refusalStatus());
}
