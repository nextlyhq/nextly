/**
 * The reads a process sends at most once per interval, whoever asks: whether a stretch of work
 * holds one depends on how long the run took, not on what the work does. A count or a trace of
 * statements leaves them out, so two runs of one commit read the same.
 */

/** A statement the driver was handed. */
export interface SentStatement {
  text: string;
  values: readonly unknown[];
}

/**
 * A match for one statement exactly: its whole text, in any dialect's quoting and placeholders,
 * and every value it was sent with. A statement that differs in any part is not it, so a read
 * left out takes nothing beside it, and a changed one shows.
 */
export function exactly(
  text: string,
  values: readonly unknown[]
): (sent: SentStatement) => boolean {
  const spelled = (statement: string): string =>
    statement
      .replace(/`/g, '"')
      .replace(/\$\d+/g, "?")
      .replace(/\s+/g, " ")
      .trim();
  return sent =>
    spelled(sent.text) === text &&
    sent.values.length === values.length &&
    sent.values.every((value, i) => value === values[i]);
}

/** Each such read, with why. */
export const TIMED_READS: ReadonlyArray<{
  why: string;
  is: (sent: SentStatement) => boolean;
}> = [
  {
    why:
      "services/lib/rbac-epoch.ts `refreshEpoch` reads the access epoch at most once per " +
      "EPOCH_TTL_MS (1s), so whether a scenario holds the read depends on how long the run took",
    is: exactly(
      'select "revision", "generation" from "nextly_rbac_epoch" where "nextly_rbac_epoch"."id" = ? limit ?',
      ["global", 1]
    ),
  },
  {
    why:
      "domains/schema/schema-version.ts `readSchemaVersion`, the one module that spells the key, " +
      "is asked at most once per SCHEMA_VERSION_READ_INTERVAL_MS, so likewise",
    is: exactly(
      'select "value" from "nextly_meta" where "nextly_meta"."key" = ? limit ?',
      ["schema_version", 1]
    ),
  },
];

/** Whether `sent` is one of {@link TIMED_READS}. */
export function isTimedRead(sent: SentStatement): boolean {
  return TIMED_READS.some(read => read.is(sent));
}
