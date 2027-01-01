/**
 * What a delete does with the translations and link tables something else names too: asked once,
 * before anything is removed, by every delete of a collection, a Single or a field group, whose
 * every step then follows the one answer.
 *
 * @module domains/schema/ownership/shared-companions
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { NextlyError } from "../../../errors/nextly-error";
import type { Logger } from "../../../shared/types";
import type {
  DependentsAdapter,
  FieldOwner,
} from "../../collections/services/collection-dependents";
import type { IdentifierCase } from "../utils/resolve-catalog-name";

import type { FoundUse, SharedCompanions, TableUse } from "./table-uses";

/** What the question is asked through: the database, or a delete's transaction on it. */
export type SharedCompanionsAdapter = DependentsAdapter & {
  dialect: SupportedDialect;
  getDrizzle<T = unknown>(): T;
};

/** What a judgement of shared tables asks of the database: what is registered, and how tables look. */
async function recordsOf(
  adapter: SharedCompanionsAdapter,
  logger: Pick<Logger, "warn">
) {
  // Loaded when a delete runs: everything that holds one would load every registry's readers.
  const [
    { tableIdentifierCase },
    { readFieldOwners },
    { introspectLiveSnapshot },
  ] = await Promise.all([
    import("../migrate/entity-coverage"),
    import("../../collections/services/collection-dependents"),
    import("../pipeline/diff/introspect-live"),
  ]);
  const db: unknown = adapter.getDrizzle();
  const { dialect } = adapter;
  return {
    identifierCase: await tableIdentifierCase(db, dialect),
    /** Everything registered but `gone`. */
    othersThan: async (
      gone: readonly Pick<FieldOwner, "entityType" | "entitySlug">[]
    ) =>
      (await readFieldOwners(adapter)).filter(
        owner =>
          !gone.some(
            each =>
              each.entityType === owner.entityType &&
              each.entitySlug === owner.entitySlug
          )
      ),
    columnsOf: async (tables: readonly string[]) => {
      try {
        const live = await introspectLiveSnapshot(db, dialect, [...tables]);
        return new Map(
          live.tables.map(table => [
            table.name,
            table.columns.map(column => column.name),
          ])
        );
      } catch (error) {
        // Not known, so each table stays.
        logger.warn(
          `The columns of ${tables.join(", ")} could not be read, so a delete leaves ${tables.length === 1 ? "it" : "them"}: ${error instanceof Error ? error.message : String(error)}`
        );
        return new Map<string, string[]>();
      }
    },
  };
}

/**
 * What becomes of the translations and link tables of the entities `going` that something outside
 * them names too (`judgeCompanions`): each stays with every row in it where the other really uses
 * it, or where that can't be told.
 */
export async function judgeSharedCompanions({
  adapter,
  going,
  logger,
}: {
  adapter: SharedCompanionsAdapter;
  going: ReadonlyArray<FieldOwner & { readonly table: string }>;
  logger: Pick<Logger, "warn">;
}): Promise<SharedCompanions> {
  const { judgeCompanions } = await import("./table-uses");
  const { identifierCase, othersThan, columnsOf } = await recordsOf(
    adapter,
    logger
  );
  return judgeCompanions({
    going,
    others: await othersThan(going),
    identifierCase,
    columnsOf,
  });
}

/** Which of the collections `going` have an own table that something else really uses, by table. */
export async function ownTablesOthersUse({
  adapter,
  going,
  logger,
}: {
  adapter: SharedCompanionsAdapter;
  going: readonly { slug: string; tableName: string }[];
  logger: Pick<Logger, "warn">;
}): Promise<ReadonlyMap<string, FoundUse>> {
  const { ownTablesInUse } = await import("./table-uses");
  const { identifierCase, othersThan, columnsOf } = await recordsOf(
    adapter,
    logger
  );
  return ownTablesInUse({
    tables: going.map(({ tableName }) => tableName),
    others: await othersThan(
      going.map(({ slug }) => ({ entityType: "collection", entitySlug: slug }))
    ),
    identifierCase,
    columnsOf,
  });
}

/**
 * {@link judgeSharedCompanions}, for a delete.
 *
 * @throws NextlyError (conflict) where one that stays holds a key into a table that goes: MySQL
 *   refuses that drop and SQLite the file it is in, each with the entities off the list by then,
 *   and PostgreSQL would strip the key and leave links to nothing. So it is refused on all three,
 *   before anything is removed
 */
export async function sharedCompanionsOf(
  args: Parameters<typeof judgeSharedCompanions>[0]
): Promise<SharedCompanions> {
  const judged = await judgeSharedCompanions(args);
  if (judged.stays.size === 0) return judged;
  const { adapter, going } = args;
  const db: unknown = adapter.getDrizzle();
  const { dialect } = adapter;
  const { tableIdentifierCase } = await import("../migrate/entity-coverage");
  await refuseKeysFrom(
    { db, dialect, identifierCase: await tableIdentifierCase(db, dialect) },
    [...judged.stays.keys()],
    going.map(({ table }) => table)
  );
  return judged;
}

/** Refuses a delete whose own tables one of `tables`, which it would leave, holds a key into. */
async function refuseKeysFrom(
  {
    db,
    dialect,
    identifierCase,
  }: { db: unknown; dialect: SupportedDialect; identifierCase: IdentifierCase },
  tables: readonly string[],
  goingTables: readonly string[]
): Promise<void> {
  const [{ readReferencingTables }, { tableKeyAmong }] = await Promise.all([
    import("../pipeline/live-table-facts"),
    import("../migrate/entity-coverage"),
  ]);
  for (const going of goingTables) {
    const referencing = await readReferencingTables(db, dialect, going);
    // The database may answer a name in another case than the one it is asked by.
    const key = tableKeyAmong([...tables, ...referencing], identifierCase);
    const held = tables.find(table =>
      referencing.some(other => key(other) === key(table))
    );
    if (held === undefined) continue;
    throw NextlyError.conflict({
      reason: "state",
      message: `Nothing was deleted, because the table "${held}" stays, since something else uses or names it, and it has a foreign key to "${going}". Drop that key, or give the other field a link table of its own, then try again.`,
      logContext: {
        reason: "delete-kept-table-references",
        table: held,
        references: going,
      },
    });
  }
}

/** What an answer says of those of `tables` something outside the delete names too. */
export interface SharedTables {
  /** Left with every row in them, each with what uses it. */
  tablesLeft?: Array<{ table: string; usedBy: TableUse }>;
  /** Gone with the collection, each with a field that stays and named it, but kept no links in it. */
  tablesAlsoNamed?: Array<{ table: string; namedBy: TableUse }>;
}

/** What an answer says of `tables`, or of every shared table where none are given. */
export function sharedTablesOf(
  shared: SharedCompanions | undefined,
  tables: readonly string[] = [
    ...(shared?.stays.keys() ?? []),
    ...(shared?.goes.keys() ?? []),
  ]
): SharedTables {
  const tablesLeft = tables.flatMap(table => {
    const usedBy = shared?.stays.get(table);
    return usedBy === undefined ? [] : [{ table, usedBy }];
  });
  const tablesAlsoNamed = tables.flatMap(table => {
    const namedBy = shared?.goes.get(table);
    return namedBy === undefined ? [] : [{ table, namedBy }];
  });
  return {
    ...(tablesLeft.length === 0 ? {} : { tablesLeft }),
    ...(tablesAlsoNamed.length === 0 ? {} : { tablesAlsoNamed }),
  };
}
