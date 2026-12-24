/**
 * A recurring job that keeps failing: whether two failures are "the same
 * error", and whether a failure is one a person should hear about.
 *
 * Both are pure, so "is this reported?" is answerable without a database,
 * and the runner applies the answer in the write that records the attempt.
 *
 * ## Same error
 *
 * A failure's fingerprint is the first 16 hex characters of
 * `sha256(slug ␀ code ␀ normalised first line)`. The code alone is too
 * coarse: a plain `Error` gives "Error" whatever went wrong. The message
 * alone is too noisy: ids, counts and times change on every run, so the same
 * fault would read as a new one each hour. So the first line, with
 * credentials already taken out (`redactedErrorLine`), is lowercased and
 * every quoted value, ISO date, UUID, long hex string and number in it is
 * replaced by a placeholder before it is hashed. The whole line is read, not
 * the alert's shortened copy, so a cut cannot leave a quoted value in.
 *
 * "Same error" decides REPORTING only. Attempts count every failure, of any
 * kind, as every queue does: counting only identical ones would let an error
 * that alternates never stop.
 *
 * ## Reported once
 *
 * A job is reported when it becomes Stuck; then again only when its error
 * changes, at most once a day, or when it fails after a person asked it to
 * try again now (which clears the record of what was reported).
 *
 * @module domains/jobs/job-stuck
 */
import { createHash } from "node:crypto";

import { redactedErrorLine } from "./job-failed-notice";

/** How long a Stuck job's changed error waits before it is reported again. */
export const STUCK_REPORT_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Hex characters a fingerprint keeps: 64 bits, as the columns hold. */
const FINGERPRINT_LENGTH = 16;

/**
 * An error's first line with what changes from run to run taken out:
 * lowercased, and every quoted value, ISO date, UUID, long hex string and
 * number replaced by a placeholder. Applied in that order, so a date is not
 * first broken into numbers and a UUID not into hex runs.
 */
export function normalisedErrorLine(line: string): string {
  return (
    line
      .toLowerCase()
      // Quoted values: a slug, a title, a path someone typed.
      .replace(/"[^"]*"|'[^']*'|`[^`]*`|“[^”]*”/g, "<q>")
      // ISO dates and times, with or without the time and zone.
      .replace(
        /\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?/g,
        "<date>"
      )
      .replace(
        /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
        "<id>"
      )
      // Hex runs of eight or more with at least one digit: hashes and ids.
      // The digit keeps an ordinary word made of the letters a-f intact.
      .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{8,}\b/g, "<hex>")
      .replace(/\d+(?:\.\d+)?/g, "<n>")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/**
 * The fingerprint of one failure of a job of type `slug`: its code (see
 * `failureCode`) and its error as stored, normalised. Two failures with the
 * same fingerprint are the same error for reporting.
 */
export function jobErrorFingerprint(
  slug: string,
  code: string,
  lastError: string
): string {
  // The whole redacted first line, normalised before any shortening: an
  // alert's 200-character cut can drop a closing quote, and the value would
  // then stay in the hash and change it.
  const line = normalisedErrorLine(redactedErrorLine(lastError));
  return createHash("sha256")
    .update(`${slug}\u0000${code}\u0000${line}`)
    .digest("hex")
    .slice(0, FINGERPRINT_LENGTH);
}

/** What the report decision reads. */
export interface StuckReportInput {
  /** Whether the job was already Stuck before this failure. */
  wasStuck: boolean;
  /** This failure's fingerprint. */
  fingerprint: string;
  /** The fingerprint last reported for the job, or `null` for none. */
  alertedFingerprint: string | null;
  /** When it was last reported, or `null` for never. */
  alertedAt: Date | null;
  now: Date;
}

/**
 * Whether a failure that leaves a job Stuck is reported. Becoming Stuck is.
 * Once Stuck: a job with nothing on record as reported is (a person's "Retry
 * now" clears the record, so its failure is told); the same error again is
 * not; a changed error is, unless the job was reported less than a day ago.
 */
export function shouldReportStuck(input: StuckReportInput): boolean {
  if (!input.wasStuck) return true;
  if (input.alertedFingerprint === null) return true;
  if (input.alertedFingerprint === input.fingerprint) return false;
  if (input.alertedAt === null) return true;
  return (
    input.now.getTime() - input.alertedAt.getTime() >= STUCK_REPORT_INTERVAL_MS
  );
}
