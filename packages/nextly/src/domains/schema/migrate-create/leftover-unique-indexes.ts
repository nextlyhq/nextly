/**
 * The drop of an older unique index a field that stops being unique leaves holding its column.
 *
 * A migration file is written from snapshots, which record the unique index Nextly declares for a
 * unique field and nothing else. An older table can also hold the column unique under a name
 * Nextly did not make (`posts_code_key UNIQUE(code)`). A file that drops only Nextly's own index
 * leaves the column unique on every database it runs on, while the field says it is not. So where
 * the database the file is written against holds such an index, the file drops it too, by name and
 * only where an index of that name stands when it runs: PostgreSQL's and SQLite's drops say
 * `IF EXISTS`, MySQL's is built from its catalog (`guardedIndexDrop`). A database whose older index
 * has another name keeps it; the file cannot know that name.
 *
 * On another database the name can be another index, which the drop would reach all the same. So the
 * snapshot records each such drop with the table and column it was written for
 * (`SnapshotFile.leftoverUniqueDrops`), and `nextly migrate` refuses the file before its first
 * statement where the name is anything else (`index-drop-targets.ts`).
 *
 * Read from the database only for a column that stops being unique, so every other run stays
 * offline. The push drops the same index on the database it runs on (`dropUniquenessLeftOn`).
 *
 * @module domains/schema/migrate-create/leftover-unique-indexes
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import type {
  DropIndexOp,
  IndexSpec,
  Operation,
  RenameColumnOp,
  TableSpec,
} from "../pipeline/diff/types";
import { canQuoteIdent } from "../pipeline/sql-templates/identifier-quoting";
import { generateStatements } from "../pipeline/sql-templates/index";
import { guardedIndexDrop } from "../pipeline/sql-templates/mysql-live-restate";

import type { LeftoverUniqueDrop } from "./snapshot-io";

/**
 * Every index holding a column of `tableName` unique on its own, by the column, each by its name
 * (null where no statement drops it by name), as the database the file is written against has
 * them (`readUniqueIndexesByColumn`); undefined where that database cannot be read.
 */
export type LiveUniqueIndexes = (
  tableName: string
) => Promise<ReadonlyMap<string, readonly (string | null)[]> | undefined>;

/**
 * The drops of Nextly's own unique index for a column that stays in its table and is no longer
 * held unique there: a field that stops being unique. The column is followed through a rename the
 * same change makes, since the index Nextly drops names it as it was and the table it leaves names
 * it as it becomes; an index follows its column through a rename, so an older one would otherwise
 * keep the renamed column unique. A column the table drops, or still holds unique by an index it
 * declares, is not one. (`migrate:create` renames columns, never tables.)
 */
function uniqueStopping(
  operations: readonly Operation[],
  desired: readonly TableSpec[]
): DropIndexOp[] {
  return operations.filter((op): op is DropIndexOp => {
    if (op.type !== "drop_index") return false;
    if (!op.index.unique || op.index.columns.length !== 1) return false;
    const column = renameOf(operations, op) ?? op.index.columns[0];
    const table = desired.find(spec => spec.name === op.tableName);
    if (table === undefined) return false;
    if (!table.columns.some(spec => spec.name === column)) return false;
    return !(table.indexes ?? []).some(
      index =>
        index.unique &&
        index.columns.length === 1 &&
        index.columns[0] === column
    );
  });
}

/** What the same change renames the column of `op`'s index to, or undefined where it keeps its name. */
function renameOf(
  operations: readonly Operation[],
  op: DropIndexOp
): string | undefined {
  return operations.find(
    (rename): rename is RenameColumnOp =>
      rename.type === "rename_column" &&
      rename.tableName === op.tableName &&
      rename.fromColumn === op.index.columns[0]
  )?.toColumn;
}

/**
 * Whether two names of a table, a column or an index are one to the database. PostgreSQL keeps a
 * quoted name's case, so a legacy `"UQ_DC_POSTS_CODE"` beside Nextly's `uq_dc_posts_code` is another
 * index; MySQL and SQLite fold an index name's case, so there it is the same one.
 */
export function sameName(
  a: string,
  b: string,
  dialect: SupportedDialect
): boolean {
  return dialect === "postgresql"
    ? a === b
    : a.toLowerCase() === b.toLowerCase();
}

/** The drop of an older unique index, as a table change names one. */
function dropOf({ table, column, index }: LeftoverUniqueDrop): DropIndexOp {
  return {
    type: "drop_index",
    tableName: table,
    index: { name: index, columns: [column], unique: true },
  };
}

/**
 * The statements that drop `index` from `table` only where an index of that name stands when the
 * file runs: for an index the snapshot does not record, which one database may hold and another
 * not. MySQL's is built from its catalog (`guardedIndexDrop`), and drops a unique index only while
 * it holds that one column. PostgreSQL's and SQLite's drops
 * already say IF EXISTS; PostgreSQL's of a unique index drops it as a constraint, which
 * `UNIQUE (code)` makes, and as an index, which `CREATE UNIQUE INDEX` does.
 */
export function guardedIndexDropStatements(
  dialect: SupportedDialect,
  table: string,
  index: IndexSpec
): string[] {
  if (dialect === "mysql") {
    const [column] =
      index.unique && index.columns.length === 1 ? index.columns : [];
    return guardedIndexDrop(table, index.name, column);
  }
  return generateStatements(
    [{ type: "drop_index", tableName: table, index }],
    dialect,
    []
  );
}

/** The statements that drop `leftover` only where it stands. */
function guardedDrop(
  dialect: SupportedDialect,
  leftover: LeftoverUniqueDrop
): string[] {
  // The drop runs after the file's renames, so it names the column as they leave it.
  const column = leftover.renamedTo ?? leftover.column;
  return guardedIndexDropStatements(
    dialect,
    leftover.table,
    dropOf({ ...leftover, column }).index
  );
}

/**
 * The indexes other than Nextly's own that `live` says hold the column `op` stops holding unique,
 * each one a statement can drop by name. One with no name is SQLite's index for a UNIQUE written in
 * the table's own definition (or a primary key), which no statement drops: the column stays unique
 * until the table is rebuilt without it, which is said to `warn`, as the file cannot do it. One
 * whose name holds the dialect's quote is a valid name no statement here can spell: said to `warn`,
 * for the person to drop by hand, rather than refused part-way through writing the file.
 */
function otherUniqueIndexes(
  op: DropIndexOp,
  live: ReadonlyMap<string, readonly (string | null)[]>,
  dialect: SupportedDialect,
  warn: (message: string) => void,
  renamedTo: string | undefined
): LeftoverUniqueDrop[] {
  const column = op.index.columns[0];
  const others: LeftoverUniqueDrop[] = [];
  for (const name of live.get(column) ?? []) {
    if (name === null) {
      warn(
        `${op.tableName} holds ${column} unique in its own definition as well (a UNIQUE written ` +
          `with the table), which no statement can drop: ${column} stays unique there until the ` +
          `table is rebuilt without it.`
      );
      continue;
    }
    if (sameName(name, op.index.name, dialect)) continue;
    if (
      !canQuoteIdent(name, dialect) ||
      !canQuoteIdent(op.tableName, dialect)
    ) {
      warn(
        `${op.tableName} holds ${column} unique under the index ${name} as well, a name ` +
          `this migration cannot write. Drop that index by hand where it stands, or ${column} ` +
          `stays unique there.`
      );
      continue;
    }
    others.push({
      table: op.tableName,
      column,
      index: name,
      ...(renamedTo === undefined ? {} : { renamedTo }),
    });
  }
  return others;
}

/**
 * The file's statements that drop each older unique index left holding a column whose field stops
 * being unique, and those indexes, for the run to name: the file may drop one the user made. A
 * table that cannot be read is said to `warn`, with what to drop by hand if there is such an index.
 */
export async function leftoverUniqueDrops(args: {
  operations: readonly Operation[];
  desired: readonly TableSpec[];
  dialect: SupportedDialect;
  read: LiveUniqueIndexes | undefined;
  warn: (message: string) => void;
}): Promise<{ statements: string[]; dropped: LeftoverUniqueDrop[] }> {
  const statements: string[] = [];
  const dropped: LeftoverUniqueDrop[] = [];
  const stopping = uniqueStopping(args.operations, args.desired);
  if (stopping.length === 0 || args.read === undefined) {
    return { statements, dropped };
  }
  const read = new Map<
    string,
    Promise<ReadonlyMap<string, readonly (string | null)[]> | undefined>
  >();
  for (const op of stopping) {
    const column = op.index.columns[0];
    if (!read.has(op.tableName))
      read.set(op.tableName, args.read(op.tableName));
    const live = await read.get(op.tableName);
    if (live === undefined) {
      args.warn(
        `Could not read ${op.tableName} to look for another unique index on ${column}. ` +
          `If one holds ${column} unique under a name Nextly did not make, drop it by hand: ` +
          `this migration drops only ${op.index.name}.`
      );
      continue;
    }
    for (const index of otherUniqueIndexes(
      op,
      live,
      args.dialect,
      args.warn,
      renameOf(args.operations, op)
    )) {
      statements.push(...guardedDrop(args.dialect, index));
      dropped.push(index);
    }
  }
  return { statements, dropped };
}

/** What a run says of an older unique index its file drops. */
export function leftoverUniqueNotice(dropped: LeftoverUniqueDrop): string {
  return (
    `The file also ${leftoverDropNotice(dropped)}. It may be one you made. On each database it runs ` +
    `on, \`nextly migrate\` drops it only where that index holds that column unique, does nothing ` +
    `where no index has that name, and refuses the file before it runs where the name is anything else.`
  );
}

/** Which older unique index goes, and what changes for its column: as the file and each run say it. */
export function leftoverDropNotice(
  drop: Pick<LeftoverUniqueDrop, "table" | "index" | "column">
): string {
  return `drops the unique index ${drop.index} on ${drop.table} (${drop.column}), which Nextly did not name. Values in ${drop.table}.${drop.column} will no longer have to be unique`;
}

/**
 * The file's statements for `leftoverUniqueDrops` and the drops they make, with each index they
 * drop named to the run and an unreadable table said, both through `onWarning` where the run
 * listens. Kept here so the generator gains one call, not the branches of saying what it drops.
 */
export async function leftoverUniqueStatements(args: {
  operations: readonly Operation[];
  desired: readonly TableSpec[];
  dialect: SupportedDialect;
  read: LiveUniqueIndexes | undefined;
  onWarning: ((message: string) => void) | undefined;
}): Promise<{
  statements: string[];
  drops: DropIndexOp[];
  dropped: LeftoverUniqueDrop[];
}> {
  const say = args.onWarning ?? (() => {});
  const { statements, dropped } = await leftoverUniqueDrops({
    ...args,
    warn: say,
  });
  for (const index of dropped) say(leftoverUniqueNotice(index));
  return { statements, drops: dropped.map(dropOf), dropped };
}
