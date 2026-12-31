/**
 * The references a restore puts back, beside the entry's own rows: the links
 * it held, and what other entries held pointing at it. Each goes back only
 * where the entry at its other end is still there, and the restore says how
 * many it could not put back, rather than failing on one.
 *
 * And the one reference it clears: a relation column of the entry's own row
 * whose target has been deleted since. The database would have cleared it
 * (`set null`) had the entry not been in the trash, and putting the id back
 * would be refused by the relation's foreign key every time.
 *
 * @module domains/trash/put-back-references
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";

import { missingSchemaObject } from "../../database/missing-column";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type { KeptIncoming, KeptLinks } from "../../schemas/trash";
import { COMPANION_PARENT_COLUMN } from "../i18n/companion-columns";
import { fieldsStoredOnRow } from "../schema/services/field-column-descriptor";

import type { CapturedField } from "./capture-entry";
import {
  otherLinksOf,
  singleRelationTarget,
  tolerantly,
} from "./capture-incoming";
import { ID_CHUNK } from "./id-chunks";
import type { IdFold } from "./restore-relations";

/** What putting references back needs of the database. */
export type ReferencesDb = Pick<
  DrizzleAdapter,
  "tableExistsThrough" | "getCapabilities"
>;

/**
 * The ids of `table` among `ids` that are there now, each as the table spells
 * it: on MySQL an id asked in another case is answered as stored.
 */
export async function idsPresent(
  tx: Pick<TransactionContext, "select">,
  table: string,
  ids: readonly string[]
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  try {
    const present = new Set<string>();
    // In bounded statements, as the capture reads: a long list of links
    // would pass a driver's limit on bound values in one.
    for (let at = 0; at < ids.length; at += ID_CHUNK) {
      const rows = await tx.select<{ id: unknown }>(table, {
        where: {
          and: [
            { column: "id", op: "IN", value: ids.slice(at, at + ID_CHUNK) },
          ],
        },
        columns: ["id"],
      });
      for (const row of rows) present.add(String(row.id));
    }
    return present;
  } catch (error) {
    // A table this process has not registered holds no row it could read.
    if (missingSchemaObject(error)?.object === "unregistered") return new Set();
    throw error;
  }
}

/** One junction row, written as the relationship service writes a link. */
async function insertLink(
  tx: TransactionContext,
  db: ReferencesDb,
  link: {
    table: string;
    sourceColumn: string;
    targetColumn: string;
    sourceId: string;
    targetId: string;
  }
): Promise<void> {
  const { dialect } = db.getCapabilities();
  const idColumn = sql.identifier("id");
  // SQLite keeps the junction's time as whole seconds; the others take a
  // date, as the relationship service binds it.
  const createdAt =
    dialect === "sqlite" ? Math.floor(Date.now() / 1000) : new Date();
  const conflict =
    dialect === "mysql"
      ? sql`ON DUPLICATE KEY UPDATE ${idColumn} = ${idColumn}`
      : sql`ON CONFLICT DO NOTHING`;
  await tx.runStatement(
    sql`INSERT INTO ${sql.identifier(link.table)} (${idColumn}, ${sql.identifier(link.sourceColumn)}, ${sql.identifier(link.targetColumn)}, ${sql.identifier("created_at")}) VALUES (${crypto.randomUUID()}, ${link.sourceId}, ${link.targetId}, ${createdAt}) ${conflict}`
  );
}

/**
 * Put back the links one many-to-many field of the entry held, to the
 * entries still there. Answers how many it could not.
 */
export async function putBackLinks(
  tx: TransactionContext,
  db: ReferencesDb,
  links: KeptLinks,
  entryId: string,
  targetTable: string | undefined,
  fold: IdFold
): Promise<number> {
  if (
    targetTable === undefined ||
    !(await db.tableExistsThrough(tx, links.table))
  ) {
    return links.targetIds.length;
  }
  // The database answers each target in its own spelling; on MySQL a link
  // kept in another spelling of the same id still names it.
  const present = new Set(
    [...(await idsPresent(tx, targetTable, links.targetIds))].map(fold)
  );
  let missing = 0;
  for (const targetId of links.targetIds) {
    if (!present.has(fold(targetId))) {
      missing += 1;
      continue;
    }
    await insertLink(tx, db, {
      table: links.table,
      sourceColumn: links.sourceColumn,
      targetColumn: links.targetColumn,
      sourceId: entryId,
      targetId,
    });
  }
  return missing;
}

/**
 * Put back one kind of reference other entries held to the entry: their
 * junction rows, for those still there; and the entry's id into their
 * column, where it still holds nothing, so a later edit is never undone.
 * Answers how many it could not.
 */
async function putBackOneIncoming(
  tx: TransactionContext,
  db: ReferencesDb,
  incoming: KeptIncoming,
  entryId: string,
  removed: RemovedWith
): Promise<number> {
  if (incoming.kind === "column") {
    return putBackColumn(tx, incoming, entryId);
  }
  if (!(await db.tableExistsThrough(tx, incoming.table))) {
    return incoming.sourceIds.length;
  }
  const present = await idsPresent(
    tx,
    incoming.sourceTable,
    incoming.sourceIds
  );
  const unchanged = await linksUnchangedSince(
    tx,
    incoming,
    present,
    entryId,
    removed
  );
  // Each source as the database compares ids: on MySQL a kept link may
  // spell a source otherwise than its row does.
  let missing = 0;
  for (const sourceId of incoming.sourceIds) {
    if (!unchanged.has(removed.fold(sourceId))) {
      missing += 1;
      continue;
    }
    await insertLink(tx, db, {
      table: incoming.table,
      sourceColumn: incoming.sourceColumn,
      targetColumn: incoming.targetColumn,
      sourceId,
      targetId: entryId,
    });
  }
  return missing;
}

/** The ids the same delete removed, keyed by `fold`, and how the database compares ids. */
interface RemovedWith {
  removedWith: ReadonlySet<string>;
  fold: IdFold;
}

/**
 * Those of `present` whose links in the junction are as the delete left
 * them: what else each linked then (`othersBySource`), exactly. One an
 * editor gave other links since keeps them as set, and its link to the
 * entry is not put back. A record kept before that was recorded puts back
 * every one still there. Links to `removedWith` (the other entries the same
 * delete removed, which the restore brings back together) are left out of
 * both sides: the delete removed them, not an editor, and whether they are
 * back yet depends only on the order the restore puts them back in.
 */
async function linksUnchangedSince(
  tx: TransactionContext,
  incoming: Extract<KeptIncoming, { kind: "links" }>,
  present: ReadonlySet<string>,
  entryId: string,
  { removedWith, fold }: RemovedWith
): Promise<Set<string>> {
  const kept = incoming.othersBySource;
  // Answered by `fold`'s key, as the database compares ids.
  if (kept === undefined) return new Set([...present].map(fold));
  const now = await otherLinksOf(tx, incoming, [...present], entryId, fold);
  const keptBy = new Map(
    Object.entries(kept).map(([id, others]) => [fold(id), others])
  );
  const nowBy = new Map([...now].map(([id, others]) => [fold(id), others]));
  // Compared as the database compares ids: on MySQL a junction may hold
  // another spelling of an id the same delete removed.
  const outside = (ids: readonly string[]) =>
    ids
      .map(fold)
      .filter(id => !removedWith.has(id))
      .sort();
  const same = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((id, at) => id === b[at]);
  return new Set(
    [...present]
      .map(fold)
      .filter(id =>
        same(outside(nowBy.get(id) ?? []), outside(keptBy.get(id) ?? []))
      )
  );
}

/** How many rows of a statement's answer `n` counts. */
async function counted(
  tx: TransactionContext,
  statement: SQL
): Promise<number> {
  const [row] = await tx.queryStatement<{ n: unknown }>(statement);
  return Number(row?.n ?? 0);
}

/**
 * The entry's id back into another entity's relation column, where it still
 * holds nothing: on the entity's own rows, and on its rows per language for
 * a translated relation. A row gone or changed since is left as it is, and
 * counted: answers how many references it could not put back. Built
 * statements, as the capture read them: the language table is keyed by its
 * entity and language, not an id.
 */
async function putBackColumn(
  tx: TransactionContext,
  incoming: Extract<KeptIncoming, { kind: "column" }>,
  entryId: string
): Promise<number> {
  let leftOut = 0;
  const column = sql.identifier(incoming.column);
  for (let at = 0; at < incoming.ids.length; at += ID_CHUNK) {
    const ids = incoming.ids.slice(at, at + ID_CHUNK);
    const rows = sql`${sql.identifier("id")} IN (${sql.join(
      ids.map(id => sql`${id}`),
      sql`, `
    )})`;
    // Those still there and holding nothing are written, and those still
    // holding the entry (a relation with no foreign key to clear it) hold it
    // already; the rest were deleted or set to something else since. Under a
    // savepoint: a column moved since (made translated, or shared again) is
    // not there to write, and its references are counted, not the restore's
    // failure.
    const holding = await tolerantly(tx, async () => {
      const n = await counted(
        tx,
        sql`SELECT COUNT(*) AS n FROM ${sql.identifier(incoming.table)} WHERE ${rows} AND (${column} IS NULL OR ${column} = ${entryId})`
      );
      await tx.runStatement(
        sql`UPDATE ${sql.identifier(incoming.table)} SET ${column} = ${entryId} WHERE ${rows} AND ${column} IS NULL`
      );
      return n;
    });
    leftOut += ids.length - (holding ?? 0);
  }
  const companion = sql.identifier(
    `${incoming.table}${STORAGE_FORMAT.companionSuffix}`
  );
  for (const row of incoming.languageRows ?? []) {
    const language = sql`${sql.identifier(COMPANION_PARENT_COLUMN)} = ${row.parent} AND ${sql.identifier("_locale")} = ${row.locale}`;
    // Under a savepoint, as above: a translated column made shared since,
    // or its table gone, leaves the reference counted, not the restore
    // failed.
    const written = await tolerantly(tx, async () => {
      if (
        (await counted(
          tx,
          sql`SELECT COUNT(*) AS n FROM ${companion} WHERE ${language} AND (${column} IS NULL OR ${column} = ${entryId})`
        )) === 0
      ) {
        return false;
      }
      await tx.runStatement(
        sql`UPDATE ${companion} SET ${column} = ${entryId} WHERE ${language} AND ${column} IS NULL`
      );
      return true;
    });
    if (written !== true) leftOut += 1;
  }
  return leftOut;
}

/** How many references `incoming` holds. */
function referencesIn(incoming: KeptIncoming): number {
  return incoming.kind === "links"
    ? incoming.sourceIds.length
    : incoming.ids.length + (incoming.languageRows?.length ?? 0);
}

/**
 * {@link putBackOneIncoming} for each one `stillHolds` (the field that held
 * it still exists and still points at this collection, checked against the
 * current definitions before the transaction); answers how many it could not.
 * `removedWith` holds the ids of the entries of the same collection deleted
 * with this one, which the restore brings back with it, each as `fold` keys it
 * (how the database compares ids).
 */
export async function putBackIncoming(
  tx: TransactionContext,
  db: ReferencesDb,
  incoming: readonly KeptIncoming[],
  entryId: string,
  stillHolds: (kept: KeptIncoming) => boolean,
  removedWith: ReadonlySet<string>,
  fold: IdFold
): Promise<number> {
  let leftOut = 0;
  for (const each of incoming) {
    if (!stillHolds(each)) {
      leftOut += referencesIn(each);
      continue;
    }
    try {
      leftOut += await putBackOneIncoming(tx, db, each, entryId, {
        removedWith,
        fold,
      });
    } catch (error) {
      // A table this process has not registered: refused before any
      // statement, so the transaction is still usable, and nothing of it
      // could be put back.
      if (missingSchemaObject(error)?.object !== "unregistered") throw error;
      leftOut += referencesIn(each);
    }
  }
  return leftOut;
}

/** The collections the entry's own single relation columns point at. */
export function relationTargetsOf(
  fields: readonly CapturedField[]
): Map<string, string> {
  const targets = new Map<string, string>();
  for (const field of fieldsStoredOnRow(fields)) {
    const target = singleRelationTarget(field);
    if (target !== undefined && typeof field.name === "string") {
      targets.set(field.name, target);
    }
  }
  return targets;
}
