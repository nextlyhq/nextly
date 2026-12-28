/**
 * Whether a pending app migration may be recorded applied without running it, because the
 * database already stands where it ends and its snapshot proves every effect it has.
 *
 * A database brought to a file's end some other way (`db:sync` on a shared database, or by hand)
 * shows the file's schema changes as done. It shows nothing else: a snapshot records tables with
 * their columns, indexes, checks and foreign keys, and no rows, triggers, views, functions,
 * sequences, extensions or grants. So recording the file without running it is sound only when
 * three things hold:
 *
 * 1. Every statement changes only what the snapshot records (`statementsShownBySnapshot`). The
 *    statements that pass are a closed list, read through the shared statement cursor; anything
 *    else, a statement this reading does not know included, fails, so it is never skipped:
 *    - table and index DDL on a table either side of the snapshot holds: `CREATE TABLE` creating
 *      it empty, `CREATE [UNIQUE] INDEX`, `DROP TABLE`, `DROP INDEX` of an index the snapshot
 *      records, MySQL's `RENAME TABLE`, and `ALTER TABLE` whose every clause adds, drops,
 *      alters, renames or validates a column, constraint, index or key, or renames the table;
 *    - a table the file creates and drops or renames into place again (a SQLite rebuild's twin,
 *      the rebuild's guard table), the rebuild's copy of the table's own rows, and the carry of
 *      its AUTOINCREMENT sequence;
 *    - MySQL's four-statement run `migrate:create` writes to change a column's nullability or
 *      rename a column a check uses (`mysqlLiveRunAt`);
 *    - the registry row `migrate:create` writes for an entity whose table the snapshot holds,
 *      which `nextly migrate` writes from the snapshot anyway, and the statement it writes after
 *      a file's registry rows to move the stored schema version, which `nextly migrate` moves
 *      then too;
 *    - a session setting from a short list (lock and statement timeouts, foreign-key checks), a
 *      savepoint, and the SQLite pragmas a rebuild uses.
 * 2. Its checksum matches the one recorded with its snapshot when it was written, so it is the
 *    file the snapshot describes.
 * 3. It has no unresolved attempt.
 *
 * The live database is asked what the snapshot comparison cannot see (`proveStatements`): an
 * index or constraint it cannot use, rows a default would have filled, a key the file has the
 * database assign, and a MySQL column a statement restates that holds a setting the statement
 * would put back.
 *
 * Otherwise the run refuses before changing anything (`notProvenError`), naming the file, every
 * statement it would have skipped, and the next step.
 *
 * What the proof does not reach is the values rows hold. A column whose type the file changes with
 * a plain cast of itself, already at that type, is recorded with the values it has, however they
 * were converted: the file's cast could not run on it again. A column the file adds with a default
 * is recorded with the values its rows hold, where none is NULL: rows written since hold others.
 *
 * @module domains/schema/migrate/snapshot-proof
 */

// The proof's reading lives in `./snapshot-proof/`, one module per area; this
// file keeps the entry functions and re-exports what it always exported, so
// every import of it keeps working.

import type { SupportedDialect } from "../../../database/schema-registry";
import type { SchemaEventRow } from "../events/schema-events-repository";
import { rebuildCopyStatements } from "../ownership/drop-guard";
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";

import { recordedCollations } from "./restated-collation";
import { addedForeignKeys, columnsKey } from "./snapshot-proof/added-keys";
import { whereItEnds } from "./snapshot-proof/column-ends";
import {
  columnsFilledBy,
  restatedColumnsStand,
} from "./snapshot-proof/filled-columns";
import { generatedKeysAssigned } from "./snapshot-proof/generated-keys";
import {
  inlineConstraintsUsable,
  namedObjectsStand,
} from "./snapshot-proof/named-objects";
import type {
  LiveFacts,
  StatementProof,
  FilledColumn,
  FileContext,
} from "./snapshot-proof/proof-context";
import { objectsOf, liveDisagrees } from "./snapshot-proof/proof-context";
import type {
  DanglingReference,
  SnapshotProof,
  UnprovenReasons,
} from "./snapshot-proof/refusal";
import { notProvenError } from "./snapshot-proof/refusal";
import {
  mysqlRunsAt,
  tablesAfter,
  goneBy,
  isOwnRegistryRow,
  isVersionAfterOwnRegistryRows,
  statementShown,
} from "./snapshot-proof/shown-statements";
import {
  carriedTwinOf,
  isSequenceCarry,
} from "./snapshot-proof/sqlite-rebuild";
import { droppedBy, createdTable } from "./snapshot-proof/statement-parts";
import {
  judgeStatements,
  labelOf,
  type JudgedStatement,
} from "./statement-judgement";

export type { LiveFacts } from "./snapshot-proof/proof-context";

export type { SnapshotProof } from "./snapshot-proof/refusal";

/**
 * Each statement of a pending file the database stands at the end of, with what proves it
 * (`statementsShownBySnapshot`), the live database's word on it (`judgeStatements`), and, for a
 * statement that fills a nullable column's rows with its default, that no row still holds NULL
 * there: a database brought to the same schema by adding the column and setting its default
 * afterwards has the default and not the rows it would have filled. One count per such column, and
 * only here.
 *
 * Two more things the snapshot comparison cannot see are asked of the live database: that a key a
 * statement has the database assign is assigned there (`generatedKeysAssigned`), and that a MySQL
 * column a statement restates holds nothing the statement would put back (`restatedColumnsKeep`).
 * Every question about a column, the count of its NULL rows included, is asked where the rest of
 * the file leaves it (`whereItEnds`): each later rename of the column or of its table moves the
 * question with it, and a later statement that drops it, or that settles the same thing again,
 * ends it.
 */
export async function proveStatements(args: {
  statements: readonly string[];
  dialect: SupportedDialect;
  sides: { before: NextlySchemaSnapshot; target: NextlySchemaSnapshot };
  live: LiveFacts;
}): Promise<StatementProof[]> {
  const { statements, dialect, live } = args;
  const judged = judgeStatements(statements, dialect, live.schema);
  const proofs = statementsShownBySnapshot(
    statements,
    dialect,
    args.sides,
    judged
  );
  const filled = columnsFilledBy(statements, dialect);
  for (const [at, proof] of proofs.entries()) {
    if (proof.status !== "shown") continue;
    const later = statements.slice(at + 1);
    const status =
      liveStatusOf(statements[at], later, args) ??
      (await unfilledStatusOf(filled[at], later, args));
    if (status !== undefined) proofs[at] = { ...proof, status };
  }
  return proofs;
}

/** What `proveStatements` is given, as its parts read it. */
type ProofArgs = Parameters<typeof proveStatements>[0];

/**
 * The status the live schema gives a statement the snapshot shows, where it is not `shown`: a
 * constraint or a key the database does not hold as the statement leaves it, or a restated column
 * that keeps a setting or cannot be read.
 */
function liveStatusOf(
  statement: string,
  later: readonly string[],
  args: ProofArgs
): StatementProof["status"] | undefined {
  const { dialect, sides, live } = args;
  // The whole proof's arguments go on to the counter check, which takes them
  // as one value, rather than a copy that would leave one of them out.
  if (
    !inlineConstraintsUsable(statement, dialect, sides, live.schema) ||
    !generatedKeysAssigned(statement, later, dialect, live.schema) ||
    !namedObjectsStand(statement, later, dialect, live.schema) ||
    !carriedCounterCovers(statement, later, args)
  ) {
    return "not-done";
  }
  const restated = restatedColumnsStand(statement, later, dialect, live.schema);
  return restated === "as-left" ? undefined : restated;
}

/**
 * `unfilled` where a column the statement fills with its default still holds NULL in some row,
 * counted where the rest of the file leaves the column; one it drops has no rows to count.
 */
async function unfilledStatusOf(
  filled: readonly FilledColumn[],
  later: readonly string[],
  { dialect, live }: ProofArgs
): Promise<"unfilled" | undefined> {
  for (const column of filled) {
    const end = whereItEnds(column, later, dialect, "rows");
    if (end === undefined) continue;
    if ((await live.nullsIn(end.table, end.column)) > 0) return "unfilled";
  }
  return undefined;
}

/**
 * Whether the counter a SQLite rebuild carries covers its table's rows in the live database
 * (`LiveColumnFacts.counterCovers`), asked of the table the twin is moved into place as. The
 * carry itself leaves nothing to compare: the value it copied is gone with the table it copied
 * from. True for any other statement.
 */
function carriedCounterCovers(
  statement: string,
  later: readonly string[],
  { dialect, sides, live }: ProofArgs
): boolean {
  if (dialect !== "sqlite") return true;
  const twin = carriedTwinOf(
    statement,
    objectsOf([sides.before, sides.target]).tables
  );
  if (twin === undefined) return true;
  const end = whereItEnds({ table: twin, column: "" }, later, dialect, "rows");
  return end === undefined || live.schema.counterCovers(end.table);
}

/**
 * Each statement of a pending file, labelled, with whether the snapshot shows what it does. The
 * snapshot's two sides are the ones the file was written between, whole (not narrowed to what
 * the app contributes), so a table either holds is one the comparison read.
 */
export function statementsShownBySnapshot(
  statements: readonly string[],
  dialect: SupportedDialect,
  sides: { before: NextlySchemaSnapshot; target: NextlySchemaSnapshot },
  /**
   * The same statements judged against the live database (`judgeStatements`): a schema statement
   * the snapshot shows is still not proven where the database does not stand as it leaves it,
   * which the snapshot comparison cannot see (an index left invalid, a constraint not validated).
   */
  judged: readonly JudgedStatement[] = []
): StatementProof[] {
  const objects = {
    ...objectsOf([sides.before, sides.target]),
    endCollations: recordedCollations(sides.target),
  };
  const shown = statements.map(() => false);
  const runs = mysqlRunsAt(statements, dialect, objects);
  const copies = rebuildCopyStatements(statements, dialect);
  const goneAfter = tablesAfter(statements, statement =>
    goneBy(statement, dialect, objects.tables)
  );
  const droppedAfter = tablesAfter(statements, statement =>
    droppedBy(statement, dialect)
  );
  const created = new Set<string>();
  statements.forEach((statement, at) => {
    const file: FileContext = {
      dialect,
      objects,
      created,
      goneLater: goneAfter[at],
      droppedLater: droppedAfter[at],
    };
    shown[at] =
      runs.has(at) ||
      copies.has(at) ||
      isSequenceCarry(statement, statements, dialect, objects) ||
      isOwnRegistryRow(statement, dialect, objects) ||
      isVersionAfterOwnRegistryRows(statement, statements.slice(0, at), {
        dialect,
        objects,
      }) ||
      statementShown(statement, file);
    const made = createdTable(statement, dialect);
    if (made !== undefined) created.add(made);
  });
  return statements.map((statement, at) => ({
    label: labelOf(statement, dialect),
    status: !shown[at]
      ? "unshown"
      : liveDisagrees(judged[at])
        ? "not-done"
        : "shown",
  }));
}

/**
 * The dangling references through a foreign key the file adds (`addedForeignKeys`): one its
 * target snapshot declares on a table and its earlier snapshot does not, a key replaced under its
 * own name by one of another shape included. Rows that dangle through a key the database already
 * had are not the file's doing, and a run of it would not be refused for them either.
 */
export function danglingOnAddedKeys(
  sides: { before: NextlySchemaSnapshot; target: NextlySchemaSnapshot },
  dangling: readonly DanglingReference[]
): DanglingReference[] {
  const added = addedForeignKeys(sides).map(({ table, key }) => ({
    pair: `${table}\u0000${key.referencesTable}`.toLowerCase(),
    columns: columnsKey(key.columns),
    references: columnsKey(key.referencesColumns),
  }));
  // A count that names its key is the file's only where an added key has those columns and
  // references the same ones; what a count does not name (a key that could not be read, a key
  // written to its parent's primary key without naming it) is not compared, so the count is laid
  // on any added key it could be: it refuses where it cannot tell.
  return dangling.filter(entry => {
    const pair = `${entry.table}\u0000${entry.parent}`.toLowerCase();
    return added.some(
      key =>
        key.pair === pair &&
        (entry.columns === undefined ||
          entry.columns.length === 0 ||
          key.columns === columnsKey(entry.columns)) &&
        (entry.referencesColumns === undefined ||
          entry.referencesColumns.length === 0 ||
          key.references === columnsKey(entry.referencesColumns))
    );
  });
}

/**
 * Refuses, before anything changes, to record a pending app file applied without running it
 * unless its snapshot proves all of it: every statement shown, its checksum the one its snapshot
 * recorded, and no unresolved attempt (`attempt`, read from its ledger rows by the caller), on
 * any dialect.
 */
export function refuseUnlessProven(args: {
  file: { filename: string; sha256?: string };
  proof: SnapshotProof;
  attempt: Pick<SchemaEventRow, "status"> | undefined;
}): void {
  const { file, proof, attempt } = args;
  const checksum = file.sha256 ?? "";
  const reasons: UnprovenReasons = {};
  if (proof.recordedChecksum === "" || proof.recordedChecksum !== checksum) {
    reasons.changed = { checksum, recorded: proof.recordedChecksum };
  }
  if (attempt !== undefined) {
    reasons.attempt = attempt.status === "failed" ? "failed" : "no-outcome";
  }
  if (proof.dangling !== undefined && proof.dangling.length > 0) {
    reasons.dangling = proof.dangling;
  }
  const proven =
    reasons.changed === undefined &&
    reasons.attempt === undefined &&
    reasons.dangling === undefined &&
    proof.statements.every(statement => statement.status === "shown");
  if (proven) return;
  throw notProvenError({
    filename: file.filename,
    statements: proof.statements,
    reasons,
  });
}
