/**
 * The indexes a migration file drops by a name the history does not record, and whether each drop
 * reaches, on the database the file runs on, only the index it was written for.
 *
 * A file is written against one database and runs on others, where the same name can be another
 * index, or something else altogether (`standing-objects.ts` says what each database's drop
 * reaches). Two kinds of file drop one:
 *
 * - on SQLite, a file removing a column drops first the index of a departed plugin that goes with it
 *   (`going-indexes.ts`), recorded as `SnapshotFile.goingIndexDrops`;
 * - a file making a field no longer unique drops an older unique index still holding its column
 *   (`leftover-unique-indexes.ts`), recorded as `SnapshotFile.leftoverUniqueDrops`.
 *
 * One rule judges both (`refusalOf`): nothing of the name, or an index on that table over that one
 * whole column, lets the file run; for a leftover, one that is unique and that no foreign key needs.
 * Anything else refuses the run before its first migration file. It is asked again just
 * before each drop's own statements (`indexDropCheckpoint`), on the handle they run on, since the
 * database can change between the two.
 *
 * A leftover drop written before snapshots recorded it is worked out from the snapshots on either
 * side of the file and the generator's exact text (`unrecordedDrops`), never guessed: where its
 * column is not certain, a database holding anything of the name refuses the file.
 *
 * @module domains/schema/ownership/index-drop-targets
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import type { MigrationUnit } from "../migrate/migration-transaction";
import { splitSqlStatements } from "../migrate/split-sql";
import { scanSql } from "../migrate/sql-scan";
import {
  guardedIndexDropStatements,
  leftoverDropNotice,
  sameName,
} from "../migrate-create/leftover-unique-indexes";
import type {
  GoingIndexDrop,
  LeftoverUniqueDrop,
} from "../migrate-create/snapshot-io";
import type { NextlySchemaSnapshot, TableSpec } from "../pipeline/diff/types";
import { mysqlLiveRunAt } from "../pipeline/sql-templates/mysql-live-restate";
import {
  readStandingObjects,
  type StandingObject,
} from "../pipeline/standing-objects";

/** One drop by name a file makes, and the index it was written for. */
export interface IndexDropTarget {
  kind: "going" | "leftover";
  table: string;
  index: string;
  /** The one column the index stands on; undefined where it cannot be worked out for certain. */
  column: string | undefined;
  /** The column's name once the file has renamed it, where it does. */
  renamedTo?: string;
  /**
   * Whether the file leaves another index that starts with the column, which it makes before the
   * drop: on MySQL that one serves a foreign key the dropped index served (a relationship no longer
   * unique gets a plain index back). The look before the run comes before it is made.
   */
  indexedAfter?: boolean;
}

/** The columns a table holds unique on their own, each by an index the snapshot records. */
const uniqueColumns = (table: TableSpec) =>
  (table.indexes ?? [])
    .filter(index => index.unique && index.columns.length === 1)
    .map(index => index.columns[0]);

/** How the dialect tells two names apart (`sameName`), for a judgement that compares several. */
const comparing = (dialect: SupportedDialect) => (a: string, b: string) =>
  sameName(a, b, dialect);

/**
 * Whether a statement that drops something names `name`, outside its comments: quoted or not, in any
 * case, or inside a string, as a statement built when the file runs holds it. A wide match on
 * purpose: a drop rewritten by hand is still looked up. One that drops nothing is not a drop of it,
 * as `CREATE INDEX ... (code)` beside an index named `code`. A name that is spelled otherwise inside
 * quotes (one holding a quote or a backslash) is taken as named by any drop.
 */
function dropMayName(
  statements: readonly string[],
  name: string,
  dialect: SupportedDialect
): boolean {
  // As a name of its own: `posts_code` is not named by Nextly's own `uq_dc_posts_code`.
  const pattern = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const named = /["'`\\]/.test(name)
    ? /./s
    : new RegExp(`(?<![\\w$])${pattern}(?![\\w$])`, "i");
  return statements.some(statement => {
    const read = scanSql(statement, dialect)
      .filter(
        segment =>
          segment.kind !== "line-comment" &&
          (segment.kind !== "block-comment" || segment.executable)
      )
      .map(({ start, end }) => statement.slice(start, end))
      .join(" ");
    return /\bdrop\b/i.test(read) && named.test(read);
  });
}

/** The statements the generator drops `target` with, split as a file's are. */
function dropStatements(
  target: Pick<IndexDropTarget, "table" | "index" | "column" | "renamedTo">,
  dialect: SupportedDialect,
  unique: boolean
): string[] {
  const column = target.renamedTo ?? target.column;
  return splitSqlStatements(
    guardedIndexDropStatements(dialect, target.table, {
      name: target.index,
      columns: column === undefined ? [] : [column],
      unique,
    })
      .map(statement => `${statement};`)
      .join("\n"),
    dialect
  );
}

/** Where `run` starts in `statements`, each statement whole and in order, or -1. */
const runStart = (statements: readonly string[], run: readonly string[]) =>
  run.length === 0
    ? -1
    : statements.findIndex((_, at) =>
        run.every((statement, i) => statements[at + i] === statement)
      );

/**
 * The columns `before` holds unique by an index of their own and `target` does not, on a table both
 * have, with whether each column keeps its name. What a file that brings one to the other may drop
 * an older unique index for: the snapshot records the file's drops, even none, exactly where there
 * is one (`leftoverDropsToRecord`), and only a file without that record is worked out.
 */
function columnsStoppingUnique(
  before: NextlySchemaSnapshot,
  target: NextlySchemaSnapshot,
  dialect: SupportedDialect
): { table: string; column: string; kept: boolean }[] {
  const same = comparing(dialect);
  return before.tables.flatMap(table => {
    const after = target.tables.find(each => same(each.name, table.name));
    if (after === undefined) return [];
    const still = uniqueColumns(after);
    return uniqueColumns(table)
      .filter(column => !still.some(each => same(each, column)))
      .map(column => ({
        table: table.name,
        column,
        kept: after.columns.some(each => same(each.name, column)),
      }));
  });
}

/**
 * What a file's snapshot records of the older unique indexes it drops (`dropped`): the list, empty
 * too, where a column stops being held unique, so any other DROP INDEX in the file is known to be
 * the person's own; undefined in every other file, which is written as it always was.
 */
export function leftoverDropsToRecord(
  dropped: readonly LeftoverUniqueDrop[],
  ...change: Parameters<typeof columnsStoppingUnique>
): readonly LeftoverUniqueDrop[] | undefined {
  return dropped.length > 0 || columnsStoppingUnique(...change).length > 0
    ? dropped
    : undefined;
}

/**
 * The drops of an older unique index in a file whose snapshot records none, as a file written before
 * snapshots recorded them has. A file is judged only where a column its snapshots describe stops
 * being unique, and only its statements that are exactly the generator's drop, of a name no snapshot
 * before it records; any other DROP INDEX is the person's own. The column is certain only in the
 * generator's unedited text, where one column alone stops being unique and keeps its name.
 */
function unrecordedDrops(args: {
  statements: readonly string[];
  dialect: SupportedDialect;
  generated: boolean;
  before: NextlySchemaSnapshot;
  target: NextlySchemaSnapshot;
}): IndexDropTarget[] {
  const { statements, dialect, before, target } = args;
  const same = comparing(dialect);
  const stopping = columnsStoppingUnique(before, target, dialect);
  if (stopping.length === 0) return [];
  const recorded = before.tables.flatMap(table =>
    (table.indexes ?? []).map(index => index.name)
  );
  return namedDrops(statements, dialect).flatMap(({ index, table }) => {
    if (recorded.some(name => same(name, index))) return [];
    const here = stopping.filter(
      each => table === undefined || same(each.table, table)
    );
    // Dropped from a table none of whose columns stops being unique: not a leftover's drop.
    if (here.length === 0) return [];
    const certain =
      args.generated && here.length === 1 && here[0].kept ? here[0] : undefined;
    return [
      {
        kind: "leftover" as const,
        table: table ?? here[0].table,
        index,
        column: certain?.column,
      },
    ];
  });
}

// The generator writes no name that holds a quote (`canQuoteIdent`), so one here is not its text.
const PG_DROP = /^ALTER TABLE "([^"]+)" DROP CONSTRAINT IF EXISTS "([^"]+)"$/;
const SQLITE_DROP = /^DROP INDEX IF EXISTS "([^"]+)"$/;

/**
 * Each index `statements` drop with exactly the generator's text for a unique one, with its table
 * where the text says it: read back from the first statement, then held to what the generator
 * renders for the names read.
 */
function namedDrops(
  statements: readonly string[],
  dialect: SupportedDialect
): { index: string; table: string | undefined }[] {
  return statements.flatMap((statement, at) => {
    if (dialect === "mysql") {
      const run = mysqlLiveRunAt(statements, at);
      return run?.kind === "drop-index"
        ? [{ index: run.indexName, table: run.tableName }]
        : [];
    }
    const found = (dialect === "postgresql" ? PG_DROP : SQLITE_DROP).exec(
      statement
    );
    if (found === null) return [];
    const [first, second] = found.slice(1);
    const named =
      dialect === "postgresql"
        ? { index: second, table: first }
        : { index: first, table: undefined };
    const run = dropStatements(
      { index: named.index, table: named.table ?? "", column: undefined },
      dialect,
      true
    );
    return runStart(statements.slice(at, at + run.length), run) === 0
      ? [named]
      : [];
  });
}

/** Every drop by name of `file`, recorded or worked out (see the module). */
export function indexDropTargets(file: {
  dialect: SupportedDialect;
  statements: readonly string[];
  generated: boolean;
  before: NextlySchemaSnapshot | null;
  snapshot: {
    snapshot: NextlySchemaSnapshot;
    goingIndexDrops?: readonly GoingIndexDrop[];
    leftoverUniqueDrops?: readonly LeftoverUniqueDrop[];
  } | null;
}): IndexDropTarget[] {
  const { dialect, statements, before, snapshot } = file;
  if (snapshot === null) return [];
  const same = comparing(dialect);
  const recorded: IndexDropTarget[] = [
    ...(snapshot.goingIndexDrops ?? []).map(drop => ({
      ...drop,
      kind: "going" as const,
    })),
    ...(snapshot.leftoverUniqueDrops ?? []).map(drop => ({
      ...drop,
      kind: "leftover" as const,
    })),
  ];
  /** `drops` with whether the file leaves another index that starts with each one's column. */
  const withIndexedAfter = (drops: IndexDropTarget[]) =>
    drops.map(drop => {
      const column = drop.renamedTo ?? drop.column;
      const table = snapshot.snapshot.tables.find(each =>
        same(each.name, drop.table)
      );
      const indexed = (table?.indexes ?? []).some(
        index => column !== undefined && same(index.columns[0] ?? "", column)
      );
      return indexed ? { ...drop, indexedAfter: true } : drop;
    });
  // A drop taken out of the file by hand, to keep the index, leaves nothing to look up or to name.
  const held = recorded.filter(({ index }) =>
    dropMayName(statements, index, dialect)
  );
  if (before === null || snapshot.leftoverUniqueDrops !== undefined) {
    return withIndexedAfter(held);
  }
  const unrecorded = unrecordedDrops({
    statements,
    dialect,
    generated: file.generated,
    before,
    target: snapshot.snapshot,
  }).filter(drop => !recorded.some(each => same(each.index, drop.index)));
  return withIndexedAfter([...held, ...unrecorded]);
}

/** What stands where, for a refusal: "a CHECK constraint on posts", "posts (title)". */
function describeStanding(found: StandingObject): string {
  if (found.kind === "other") return `is ${found.what}`;
  const what = found.unique ? "a unique index" : "an index that is not unique";
  return found.columns === undefined
    ? `is ${what} on ${found.table}, over more than its whole columns`
    : `is ${what} on ${found.table} (${found.columns.join(", ")})`;
}

/** Whether `found` is the index `target` was written for: on its table, over `column` alone. */
function isAsWritten(
  target: IndexDropTarget,
  found: StandingObject,
  column: string,
  dialect: SupportedDialect
): boolean {
  const same = comparing(dialect);
  return (
    found.kind === "index" &&
    same(found.table, target.table) &&
    found.columns?.length === 1 &&
    same(found.columns[0] ?? "", column) &&
    (found.unique || target.kind === "going")
  );
}

/** What the file's drop of `target` was written for, as a refusal says it. */
function describeWritten(
  target: IndexDropTarget,
  column: string | undefined
): string {
  if (column === undefined) {
    return `the file does not say for certain which column of ${target.table} that index was on`;
  }
  const what = target.kind === "leftover" ? "the unique index" : "the index";
  return `the file was written to drop ${what} of that name on ${target.table} (${column}) alone`;
}

/** What to do where another pending file settles it: the look comes before any of them runs. */
const EARLIER_FIRST =
  "Where an earlier migration that has not run yet changes it, apply that one first with `nextly migrate --step 1`.";

/**
 * Why the drop of `target` must not run where `standing` is what it would reach, and what to do; or
 * undefined where it may. `column` is the one the index stands on when it is asked.
 */
function refusalOf(
  target: IndexDropTarget,
  standing: readonly StandingObject[],
  dialect: SupportedDialect,
  column: string | undefined
): { why: string; next: string } | undefined {
  for (const found of standing) {
    if (column === undefined || !isAsWritten(target, found, column, dialect)) {
      return {
        why: `on this database "${target.index}" ${describeStanding(found)}, and ${describeWritten(target, column)}`,
        next:
          `If it must stay, give it another name on this database (on SQLite, drop it and make it again under another name), or take its drop out of the file, which \`nextly migrate:check\` then reports as edited. If it is the one to drop, drop it by hand. Then run \`nextly migrate\` again. ` +
          EARLIER_FIRST,
      };
    }
    const neededBy = found.kind === "index" ? found.neededBy : [];
    if (target.kind === "leftover" && neededBy.length > 0) {
      return {
        why: `"${target.index}" on ${target.table} (${column}) is needed by ${neededBy.join(" and ")}, which points at a column that must stay unique or indexed`,
        next: `Remove that foreign key first, or keep the field unique. Then run \`nextly migrate\` again. ${EARLIER_FIRST}`,
      };
    }
  }
  return undefined;
}

/** The refusal of a drop, `at` saying where the file stands and what stayed applied. */
function dropRefused(
  target: IndexDropTarget,
  at: string,
  changed: string,
  refusal: { why: string; next: string }
): NextlyError {
  return NextlyError.conflict({
    message: `${at}: it drops the index "${target.index}" by its name, but ${refusal.why}, so ${changed}. ${refusal.next}`,
    logContext: {
      reason: "field-change-removes-others-elements",
      indexes: [{ table: target.table, name: target.index }],
    },
  });
}

/** What the run's look at one file finds: why it is refused, or what it drops here. */
export interface JudgedDrops {
  refusal?: NextlyError;
  /** Each older unique index the file drops on this database (`leftoverDropNotice`). */
  notices: string[];
}

/**
 * Looks each drop of `drops` up on the database as it stands before the run (see the module).
 * `entity` names the file: "Migration x.sql".
 */
export async function judgeIndexDrops(args: {
  db: unknown;
  dialect: SupportedDialect;
  entity: string;
  drops: readonly IndexDropTarget[];
  read?: typeof readStandingObjects;
}): Promise<JudgedDrops> {
  const read = args.read ?? readStandingObjects;
  const notices: string[] = [];
  for (const target of args.drops) {
    const { table, index, column } = target;
    const served = args.dialect === "mysql" && target.indexedAfter === true;
    const standing = (await read(args.db, args.dialect, table, index)).map(
      found =>
        served && found.kind === "index" ? { ...found, neededBy: [] } : found
    );
    const refusal = refusalOf(target, standing, args.dialect, column);
    if (refusal !== undefined) {
      return {
        refusal: dropRefused(
          target,
          args.entity,
          "no migration file ran",
          refusal
        ),
        notices: [],
      };
    }
    if (target.kind === "leftover" && standing.length > 0 && column) {
      notices.push(leftoverDropNotice({ table, index, column }));
    }
  }
  return { notices };
}

/**
 * The same look, made again just before each statement of each drop the unit carries
 * (`MigrationUnit.indexDrops`), through the handle the statements run on. Undefined where the unit
 * drops none by its exact statements, so any other unit pays nothing.
 *
 * What it leaves open, by database: on SQLite, nothing, in a transaction, which holds the one write
 * lock. On PostgreSQL the file's earlier drop of Nextly's own index has locked the table until the
 * transaction ends, so only an index of the name made on another table in the instant between the
 * look and the drop is missed. On MySQL the drop's own query looks again (`guardedIndexDrop`), and
 * only a change between that query and the drop, on the same table, is missed.
 */
export function indexDropCheckpoint(
  statements: readonly string[],
  dialect: SupportedDialect,
  unit: MigrationUnit
): ((db: unknown, index: number) => Promise<void>) | undefined {
  const at = new Map<number, IndexDropTarget>();
  for (const target of unit.indexDrops ?? []) {
    for (const drop of dropTexts(target, dialect)) {
      const start = runStart(statements, drop);
      if (start < 0) continue;
      drop.forEach((_, i) => at.set(start + i, target));
      break;
    }
  }
  if (at.size === 0) return undefined;
  return async (db, index) => {
    const target = at.get(index);
    if (target === undefined) return;
    const standing = await readStandingObjects(
      db,
      dialect,
      target.table,
      target.index
    );
    const refusal = refusalOf(
      target,
      standing,
      dialect,
      target.renamedTo ?? target.column
    );
    if (refusal === undefined) return;
    const undone = unit.transaction && dialect !== "mysql";
    throw dropRefused(
      target,
      `${unit.source}, at statement ${index + 1}`,
      undone
        ? "the file was rolled back"
        : `it stopped there. Its first ${index} statement(s) ran and stay applied`,
      refusal
    );
  };
}

/** The texts a file may drop `target` with: as written now, and before the column was named. */
function dropTexts(
  target: IndexDropTarget,
  dialect: SupportedDialect
): string[][] {
  return [
    dropStatements(target, dialect, true),
    dropStatements({ ...target, column: undefined }, dialect, true),
    dropStatements(target, dialect, false),
  ];
}
