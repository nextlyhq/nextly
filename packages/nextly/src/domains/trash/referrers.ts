/**
 * The other entries whose reference to an entry a delete cleared, or a
 * restore wrote back: each collection entry and Single that held it, and for
 * a field group's row, the entry holding the row. Their cached reads drop as
 * their own write would drop them, so a page that cached one with the
 * relation set (before a delete) or empty (before a restore) shows it as it is.
 *
 * One answer for both: the delete reads through its own transaction, before
 * it commits, and the restore through the pool, after its commit.
 *
 * @module domains/trash/referrers
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import {
  buildEntryRevalidationIntent,
  buildSingleRevalidationIntent,
  readRevalidateConfig,
} from "../../revalidation/intent-builders";
import type { RevalidationIntent } from "../../revalidation/types";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type { IncomingSource, KeptIncoming } from "../../schemas/trash";
import {
  COMPANION_LOCALE_COLUMN,
  COMPANION_PARENT_COLUMN,
} from "../i18n/companion-columns";

import { idChunks } from "./id-chunks";
import { idsPresent } from "./put-back-references";

/** What the answer reads rows through: the delete's transaction, or the pool. */
export type RowReader = Pick<TransactionContext, "select">;

/** An entity holding references: a collection or a Single, by slug. */
interface Entity {
  kind: "collection" | "single";
  slug: string;
}

/** An entity whose references to the entry changed, with the entries that held them. */
interface Referrer extends Entity {
  ids: string[];
}

/** What the answer asks of the registries besides the rows. */
export interface ReferrerLookup {
  /** Every collection's and Single's own table, with what it belongs to. */
  owners(): Promise<ReadonlyMap<string, Entity>>;
  /** The entity's slug now. */
  slugOf(source: IncomingSource): Promise<string>;
  /** The entity's `revalidate` setting, as its registry row keeps it. */
  revalidateOf(entity: Entity): Promise<unknown>;
  /**
   * A collection's table of rows per language, where it has one: asked
   * before it is read, since a read of a missing table would abort the
   * delete's transaction on PostgreSQL.
   */
  languageTableOf(entity: Entity): Promise<string | undefined>;
  /**
   * Whether a table is there: asked of a field group's table before it is
   * read, since one removed after the delete is gone at the restore, and a
   * read of it would abort the transaction it ran in on PostgreSQL.
   */
  tableExists(table: string): Promise<boolean>;
}

/** The languages each of `ids` has rows in, in `table` (a collection's rows per language). */
async function languagesOf(
  reader: RowReader,
  table: string | undefined,
  ids: readonly string[]
): Promise<Map<string, string[]>> {
  const byId = new Map<string, string[]>();
  if (table === undefined || ids.length === 0) return byId;
  // In bounded statements: an entry can be referred to by many more
  // entries than a delete takes with it.
  const rows: { _parent?: unknown; _locale?: unknown }[] = [];
  for (const part of idChunks(ids)) {
    rows.push(
      ...(await reader.select<{ _parent?: unknown; _locale?: unknown }>(table, {
        columns: [COMPANION_PARENT_COLUMN, COMPANION_LOCALE_COLUMN],
        where: {
          and: [{ column: COMPANION_PARENT_COLUMN, op: "IN", value: part }],
        },
      }))
    );
  }
  for (const row of rows) {
    if (typeof row._parent !== "string" || typeof row._locale !== "string") {
      continue;
    }
    byId.set(row._parent, [...(byId.get(row._parent) ?? []), row._locale]);
  }
  return byId;
}

/** The parent row of each field-group row named, by its table and id. */
async function parentsOf(
  reader: RowReader,
  rows: readonly { table: string; ids: string[] }[]
): Promise<{ table: string; id: string }[]> {
  const parents: { table: string; id: string }[] = [];
  for (const { table, ids } of rows) {
    if (ids.length === 0) continue;
    const found: { _parent_table?: unknown; _parent_id?: unknown }[] = [];
    for (const part of idChunks(ids)) {
      found.push(
        ...(await reader.select<{
          _parent_table?: unknown;
          _parent_id?: unknown;
        }>(table, {
          columns: ["_parent_table", "_parent_id"],
          where: { and: [{ column: "id", op: "IN", value: part }] },
        }))
      );
    }
    for (const row of found) {
      parents.push({
        table: typeof row._parent_table === "string" ? row._parent_table : "",
        id: typeof row._parent_id === "string" ? row._parent_id : "",
      });
    }
  }
  return parents;
}

/**
 * `owner`, the entity a group row's chain ends at, with the entry `parent`
 * names, tagged by its id as its row stores it: a group row may point at it
 * in another spelling (MySQL compares ids without case), as a junction may,
 * and a cached read is keyed by the stored id. The pointer as it is where the
 * row cannot be found.
 */
async function ownerReferrer(
  reader: RowReader,
  owner: Entity,
  parent: { table: string; id: string }
): Promise<Referrer> {
  const stored = [...(await idsPresent(reader, parent.table, [parent.id]))];
  return { ...owner, ids: stored.length > 0 ? stored : [parent.id] };
}

/**
 * The entry a field-group row of `table` belongs to: its parent row, walked
 * up through any enclosing group to the collection's or Single's own table.
 */
async function entriesHoldingGroupRows(
  reader: RowReader,
  table: string,
  ids: readonly string[],
  lookup: ReferrerLookup,
  owners: ReadonlyMap<string, Entity>
): Promise<Referrer[]> {
  const found: Referrer[] = [];
  // Up to the entity's own row, however deep the groups go; a row seen
  // twice ends the walk, so a malformed chain cannot loop.
  const seen = new Set<string>();
  let level = [{ table, ids: [...ids] }];
  while (level.length > 0) {
    const next: { table: string; ids: string[] }[] = [];
    // A group's table removed since holds no row to walk up from: passed
    // over, so the other referrers are still answered.
    const standing: { table: string; ids: string[] }[] = [];
    for (const rows of level) {
      if (await lookup.tableExists(rows.table)) standing.push(rows);
    }
    for (const parent of await parentsOf(reader, standing)) {
      const key = `${parent.table}\u0000${parent.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const owner = owners.get(parent.table);
      if (owner !== undefined) {
        found.push(await ownerReferrer(reader, owner, parent));
      } else if (parent.table !== "") {
        next.push({ table: parent.table, ids: [parent.id] });
      }
    }
    level = next;
  }
  return found;
}

/**
 * The ids of the rows holding one kept reference. A junction may spell a
 * source's id otherwise than its row (MySQL compares ids without case), and
 * a cached read is tagged with the id as stored, so each is answered by its
 * row, where its table is still there. The column kind's ids are read from
 * the rows themselves.
 */
async function referringIds(
  reader: RowReader,
  kept: KeptIncoming,
  lookup: ReferrerLookup
): Promise<string[]> {
  if (kept.kind !== "links") {
    return [...kept.ids, ...(kept.languageRows ?? []).map(row => row.parent)];
  }
  if (!(await lookup.tableExists(kept.sourceTable))) return [];
  return [...(await idsPresent(reader, kept.sourceTable, kept.sourceIds))];
}

/**
 * The entities holding the references `incoming` kept. A reference kept
 * before its source was recorded is passed over.
 */
async function referrersOf(
  reader: RowReader,
  incoming: readonly KeptIncoming[],
  lookup: ReferrerLookup
): Promise<Referrer[]> {
  const referrers: Referrer[] = [];
  let owners: ReadonlyMap<string, Entity> | undefined;
  for (const kept of incoming) {
    const source = kept.source;
    if (source === undefined) continue;
    const ids = await referringIds(reader, kept, lookup);
    if (source.kind !== "fieldGroup") {
      // Under the slug it has now: a rename since the delete moved its
      // cached reads to the new name.
      referrers.push({
        kind: source.kind,
        slug: await lookup.slugOf(source),
        ids,
      });
      continue;
    }
    owners ??= await lookup.owners();
    referrers.push(
      ...(await entriesHoldingGroupRows(
        reader,
        kept.table,
        ids,
        lookup,
        owners
      ))
    );
  }
  return referrers;
}

/**
 * The cached reads of one referrer, as its own write would drop them: a
 * Single as a whole, a collection's entries each by id and in each language
 * it has (a read cached for one language is tagged with it).
 */
async function intentsOfReferrer(
  reader: RowReader,
  referrer: Referrer,
  lookup: ReferrerLookup
): Promise<RevalidationIntent[]> {
  const config = readRevalidateConfig({
    revalidate: await lookup.revalidateOf(referrer),
  });
  if (referrer.kind === "single") {
    const intent = buildSingleRevalidationIntent(referrer.slug, config);
    return intent === undefined ? [] : [intent];
  }
  const ids = [...new Set(referrer.ids)];
  const languages = await languagesOf(
    reader,
    await lookup.languageTableOf(referrer),
    ids
  );
  return ids.flatMap(id =>
    [undefined, ...new Set(languages.get(id))].flatMap(locale => {
      const intent = buildEntryRevalidationIntent(referrer.slug, config, {
        id,
        ...(locale === undefined ? {} : { locale }),
      });
      return intent === undefined ? [] : [intent];
    })
  );
}

/**
 * The cached reads of the entities holding the references `incoming` kept,
 * as each one's own write would drop them. None where one opted out of
 * revalidation.
 */
export async function referrerIntents(
  reader: RowReader,
  incoming: readonly KeptIncoming[],
  lookup: ReferrerLookup
): Promise<RevalidationIntent[]> {
  const intents: RevalidationIntent[] = [];
  for (const referrer of await referrersOf(reader, incoming, lookup)) {
    intents.push(...(await intentsOfReferrer(reader, referrer, lookup)));
  }
  return intents;
}

/** A stored JSON setting, read whichever way the dialect hands it back. */
function parsedSetting(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The registries as `reader` reads them: the delete's own transaction, so
 * nothing is asked of the pool while it holds its locks.
 */
export async function registryLookup(
  reader: RowReader,
  tableExists: (table: string) => Promise<boolean>
): Promise<ReferrerLookup> {
  const read = (table: string) =>
    reader.select<{ slug: string; tableName: string; revalidate: unknown }>(
      table,
      { columns: ["slug", "tableName", "revalidate"] }
    );
  const [collections, singles] = await Promise.all([
    read("dynamic_collections"),
    read("dynamic_singles"),
  ]);
  const owners = new Map<string, Entity>([
    ...collections.map(
      row => [row.tableName, { kind: "collection", slug: row.slug }] as const
    ),
    ...singles.map(
      row => [row.tableName, { kind: "single", slug: row.slug }] as const
    ),
  ]);
  const settings = new Map<string, unknown>([
    ...collections.map(
      row => [`collection:${row.slug}`, row.revalidate] as const
    ),
    ...singles.map(row => [`single:${row.slug}`, row.revalidate] as const),
  ]);
  return {
    owners: () => Promise.resolve(owners),
    slugOf: source => Promise.resolve(source.slug),
    languageTableOf: async entity => {
      const own = collections.find(row => row.slug === entity.slug)?.tableName;
      if (entity.kind !== "collection" || own === undefined) return undefined;
      const table = `${own}${STORAGE_FORMAT.companionSuffix}`;
      return (await tableExists(table)) ? table : undefined;
    },
    revalidateOf: entity =>
      Promise.resolve(
        parsedSetting(settings.get(`${entity.kind}:${entity.slug}`))
      ),
    tableExists,
  };
}
