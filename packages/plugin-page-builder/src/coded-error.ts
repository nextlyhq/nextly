/**
 * Finding a NextlyError with a given code in a failure or the causes it
 * wraps: the one lookup every caller that classifies a failure by its code
 * shares, so the start-up check and the admin's notice can never judge the
 * same wrapped error differently.
 *
 * @module coded-error
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

/** How many causes deep a failure is searched. */
const CAUSE_DEPTH = 8;

/**
 * The NextlyError with code `code` in `error` or its causes, or null. Read
 * structurally (`NextlyError.isCode`), as an error crossing a package
 * boundary is another module's instance.
 */
export function codedErrorIn(error: unknown, code: string): NextlyError | null {
  let current: unknown = error;
  for (let depth = 0; depth < CAUSE_DEPTH && current !== undefined; depth++) {
    if (NextlyError.isCode(current, code)) return current;
    current =
      current instanceof Error
        ? (current as Error & { cause?: unknown }).cause
        : undefined;
  }
  return null;
}
