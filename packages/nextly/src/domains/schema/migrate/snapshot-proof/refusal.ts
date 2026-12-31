/**
 * The refusal for a file whose snapshot does not prove it (`notProvenError`):
 * what the proof found (`SnapshotProof`), the reasons it gives, one line each,
 * and the next step it names.
 */

import { NextlyError } from "../../../../errors/nextly-error";

import type { StatementProof } from "./proof-context";

/** Why a pending file at its end is not recorded without running: each condition it fails. */
export interface UnprovenReasons {
  /** Its checksum and the snapshot's, when they differ; the snapshot's is blank when it has none. */
  changed?: { checksum: string; recorded: string };
  /** Its unresolved attempt's outcome: failed, or none recorded. */
  attempt?: "failed" | "no-outcome";
  /** Rows dangling through a foreign key it adds (`SnapshotProof.dangling`). */
  dangling?: readonly DanglingReference[];
}

/** The first characters of a checksum, enough to tell two apart. */
const short = (checksum: string): string =>
  checksum.length > 12 ? `${checksum.slice(0, 12)}…` : checksum;

/** How the refusal marks each statement, by its status. */
const MARKS: Record<StatementProof["status"], string> = {
  shown: "the database has it",
  unshown: "not shown by its snapshot",
  "not-done": "the database does not stand as it leaves it",
  unfilled: "rows it fills with its default are still NULL",
  keeps: "the column keeps settings it would reset",
};

/** `n` statements, in words. */
const statementCount = (n: number): string =>
  n === 1 ? "1 statement" : `${n} statements`;

/** Each reason the file is not proven, as the refusal words it. */
function reasonsOf(
  reasons: UnprovenReasons,
  statements: readonly StatementProof[]
): string[] {
  return REASON_LINES.flatMap(line => line(reasons, statements) ?? []);
}

/** One reason's line, or undefined where it does not hold. */
type ReasonLine = (
  reasons: UnprovenReasons,
  statements: readonly StatementProof[]
) => string | undefined;

/** The line for statements of one status, where any is. */
const statusLine =
  (
    status: StatementProof["status"],
    words: (count: number) => string
  ): ReasonLine =>
  (_reasons, statements) => {
    const count = statements.filter(each => each.status === status).length;
    return count > 0 ? words(count) : undefined;
  };

/** Each reason's line, in the order the refusal gives them. */
const REASON_LINES: readonly ReasonLine[] = [
  ({ changed }) =>
    changed === undefined
      ? undefined
      : changed.recorded === ""
        ? "its snapshot records no checksum to show it is the file the snapshot was written with"
        : `it has changed since its snapshot was written (checksum ${short(changed.checksum)}, the snapshot recorded ${short(changed.recorded)})`,
  ({ attempt }) =>
    attempt === undefined
      ? undefined
      : attempt === "failed"
        ? "its last attempt failed"
        : "its last attempt recorded no outcome",
  ({ dangling }) =>
    dangling === undefined ? undefined : danglingLine(dangling),
  statusLine(
    "unshown",
    n =>
      `its snapshot does not show what ${statementCount(n)} ${n === 1 ? "does" : "do"}`
  ),
  statusLine(
    "unfilled",
    n =>
      `the database holds rows ${statementCount(n)} would have filled with ${n === 1 ? "its default" : "their defaults"}, still NULL`
  ),
  statusLine(
    "keeps",
    n => `the database's columns keep settings ${statementCount(n)} would reset`
  ),
  statusLine(
    "not-done",
    n =>
      `the database does not stand as ${statementCount(n)} ${n === 1 ? "leaves" : "leave"} it`
  ),
];

/** The line for rows dangling through a foreign key the file adds. */
function danglingLine(dangling: readonly DanglingReference[]): string {
  const rows = dangling.reduce((sum, entry) => sum + entry.rows, 0);
  // Two added keys between the same two tables are counted apart and named once.
  const pairs = [
    ...new Set(dangling.map(entry => `${entry.table} → ${entry.parent}`)),
  ]
    .slice(0, 5)
    .join(", ");
  return `the database holds ${rows} row(s) referencing rows that do not exist through a foreign key it adds (${pairs}), which a run of it would refuse`;
}

/**
 * The step the refusal names: the statements to look at by hand, where any is marked, or else the
 * change or attempt the reasons name; then the record.
 */
function nextStepOf(
  name: string,
  statements: readonly StatementProof[]
): string {
  const record = `then record the file with \`nextly migrate:resolve --applied ${name}\` and run \`nextly migrate\` again.`;
  return statements.some(statement => statement.status !== "shown")
    ? `Run the statements not marked "the database has it" by hand, or confirm they are not needed, ${record}`
    : `Check that what the file does is in the database, ${record}`;
}

/**
 * The refusal for a pending file the database stands at the end of whose snapshot does not prove
 * all of it, before anything of the file runs or is recorded: it names each statement a recording
 * would have skipped, marked by what the database shows of it. Its message is read back by the
 * CLI's describer (`notProvenParts`): the first sentence, the reasons and the statements, then the
 * next step on the last line.
 */
export function notProvenError(args: {
  filename: string;
  statements: readonly StatementProof[];
  reasons: UnprovenReasons;
}): NextlyError {
  const { filename, statements } = args;
  const name = filename.replace(/\.sql$/, "");
  const listed = statements.map(
    (statement, at) =>
      `  ${at + 1}. ${statement.label} (${MARKS[statement.status]})`
  );
  return new NextlyError({
    code: "NEXTLY_MIGRATION_NOT_PROVEN",
    publicMessage: [
      `${filename} is pending, and the database already stands where it ends, not where it starts. It was neither run nor recorded as applied without running: ${reasonsOf(args.reasons, statements).join("; ")}.`,
      "Statements it would have skipped:",
      ...listed,
      nextStepOf(name, statements),
    ].join("\n"),
    logContext: {
      source: filename,
      migration: name,
      reason: "not-proven",
    },
  });
}

/**
 * What `nextly migrate` hands the reconcile for an app file with a snapshot: each statement's
 * reading (`statementsShownBySnapshot`) and the checksum its snapshot recorded when it was
 * written (`migrationHash`, blank when it has none).
 */
export interface SnapshotProof {
  statements: readonly StatementProof[];
  recordedChecksum: string;
  /**
   * On SQLite, the rows referencing rows that do not exist through a foreign key the file adds
   * (`danglingOnAddedKeys`): a run of the file is refused for them, as for any reference it leaves
   * dangling (`refusingNewDanglingReferences`), so its record without running is too.
   */
  dangling?: readonly DanglingReference[];
}

/** Rows of `table` referencing rows of `parent` that do not exist. */
export interface DanglingReference {
  table: string;
  parent: string;
  rows: number;
  /**
   * The referencing columns of the key the rows dangle through, where the count names it
   * (`danglingReferences`): two keys between the same two tables are then told apart.
   */
  columns?: readonly string[];
  /**
   * The columns of `parent` that key references, where the count names them: two keys from the
   * same columns to different columns of one parent are then told apart.
   */
  referencesColumns?: readonly string[];
}
