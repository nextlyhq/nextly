/**
 * The entries a delete takes with the entry it moves to the trash: those of collections whose
 * relation deletes its entries with their target (`cascade`), at every depth, read on the
 * delete's transaction before it removes anything.
 *
 * Only a relation the database itself deletes through counts: its foreign key is read from the
 * catalogue (`cascadingKeys`), as the database will act on it, so a relation that says `cascade`
 * but has no key (a code-first collection's) takes nothing, and nothing is kept that the delete
 * leaves standing. A key from a table that is no collection's own (an entry's rows per language,
 * a junction) is the entry's own record's, kept with it already.
 *
 * Each entry is kept whole, as the trashed entry is (`captureEntry`), in the order found, and its
 * row is locked for update as it is found, so a save of it waits for the delete. A cycle is followed once. A delete that would
 * take more than `MAX_MEMBERS` entries, or reach deeper than `MAX_DEPTH`, is refused before
 * anything is removed, rather than keeping only part of it; so is one whose entries' required
 * relations name each other, which no restore could put back in any order (`putBackOrder`).
 *
 * Each time the walk finds entries not reached yet, the caller is asked whether they may delete
 * them, before any of them is read, each judged in the languages it holds, the deleted entry's
 * own collection too: the delete was judged for the one entry it names. One they may not delete
 * refuses the whole delete, naming none, and no later refusal names a collection to a person.
 *
 * @module domains/trash/capture-deleted-with
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";

import { NextlyError } from "../../errors/nextly-error";
import {
  buildEntryRevalidationIntent,
  readRevalidateConfig,
} from "../../revalidation/intent-builders";
import type { RevalidationIntent } from "../../revalidation/types";
import { DASHBOARD_PINS_TABLE } from "../../schemas/dashboard-pins/table-name";
import { MEDIA_USAGE_TABLE } from "../../schemas/media-usage/table-name";
import { REVIEW_STATES_TABLE } from "../../schemas/review-states";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import { TRANSLATION_PROVENANCE_TABLE } from "../../schemas/translation-provenance/table-name";
import { TRANSLATION_SOURCES_TABLE } from "../../schemas/translation-sources/table-name";
import type { DeletedWithMember } from "../../schemas/trash";
import { VERSION_VIEWS_TABLE } from "../../schemas/version-views";
import { VERSIONS_TABLE } from "../../schemas/versions/types";
import { cascadingKeys } from "../collections/services/entry-still-referenced";
import { mergeIntents } from "../data/held-effects/held-writes";
import { COMPANION_LOCALE_COLUMN } from "../i18n/companion-columns";
import { querySqlRows } from "../schema/pipeline/classifier/count-helpers";
import type { SupportedDialect } from "../schema/services/runtime-schema-generator";
import { VERSION_PINS_TABLE } from "../versions/version-pins";

import { captureEntry, type CaptureEntryInput } from "./capture-entry";
import { storedFields } from "./capture-incoming";
import { requireGroupGranted } from "./group-permission";
import { keptColumn } from "./kept-values";
import { holdsPendingEdits } from "./pending-edits";
import {
  putBackOrder,
  requiredTargets,
  type PutBackNode,
} from "./put-back-order";
import { idFolding, relationColumnsOf, targetKey } from "./restore-relations";

/** The most entries one delete may take with it into the trash. */
const MAX_MEMBERS = 500;

/**
 * The deepest a delete may follow relations that delete with their target.
 * MySQL deletes through a chain of at most 14 foreign keys, and each entry's
 * rows per language and links are one more below it, so 13 is the deepest
 * every database deletes through: deeper is refused on each alike, before
 * anything is removed, rather than failing on MySQL alone.
 */
const MAX_DEPTH = 13;

/** A collection, as the walk reads it: by its own table. */
interface CollectionAtTable {
  slug: string;
  id: string | undefined;
  fields: CaptureEntryInput["fields"];
  /** Its registry row's `revalidate` setting, which its cached reads are dropped by. */
  revalidate: unknown;
}

/**
 * Every collection, by its own table, read through `reads`: the current-read
 * view, as the walk reads the foreign keys and the entries, so a collection
 * made after a MySQL transaction's snapshot is known for the entries the
 * cascade deletes from its table.
 */
async function collectionsByTable(
  tx: TransactionContext
): Promise<Map<string, CollectionAtTable>> {
  const rows = await tx.select<{
    id: string | number | null;
    slug: string;
    tableName: string;
    fields: unknown;
    revalidate: unknown;
  }>("dynamic_collections", {
    columns: ["id", "slug", "tableName", "fields", "revalidate"],
  });
  return new Map(
    rows.map(row => [
      row.tableName,
      {
        slug: row.slug,
        id: row.id === null ? undefined : String(row.id),
        fields: storedFields(row.fields),
        revalidate: row.revalidate,
      },
    ])
  );
}

/** An entry the walk has reached: its table and id. */
interface Reached {
  tableName: string;
  entryId: string;
}

/** The entry deleted: its collection, and the entries its required relations name. */
interface Root extends Reached {
  slug: string;
  needs: readonly string[];
}

/** What the capture reads besides the transaction. */
type CaptureContext = Pick<
  CaptureEntryInput,
  "fieldGroupTables" | "fieldGroups" | "tableExists"
> & {
  dialect: SupportedDialect;
  /**
   * Whether the caller may delete `entryIds` of `collection`, asked each time
   * the walk finds entries of a collection not reached yet, the deleted
   * entry's own collection included, before any of them is read: each is
   * judged in the languages it holds itself. One it may not delete refuses
   * the whole delete, naming none (`requireGroupGranted`). Left out for
   * trusted code, which is not asked.
   */
  mayDeleteWith?: (
    collection: string,
    entryIds: readonly string[]
  ) => Promise<boolean>;
  /**
   * Whether the walk runs only to ask and lock, on a database with no trash
   * table yet, where the delete keeps nothing: a group no restore could put
   * back in order is then no reason to refuse it, and a delete past the
   * bounds is refused in words that name no trash. The bounds still hold,
   * since every entry found is asked about and locked.
   */
  askOnly?: boolean;
};

/**
 * Whether a refusal met past the delete permissions may name collections:
 * to trusted code, which is not asked, yes; to a person, never, as no group
 * refusal does, and the log keeps them. Decided without a read, which on the
 * delete's open transaction could wait for a connection the delete holds.
 */
function namesCollections(context: CaptureContext): boolean {
  return context.mayDeleteWith === undefined;
}

/**
 * The lock a cascade's rows are found under, held to the end of the delete's
 * transaction: on PostgreSQL and MySQL each row is locked for update as it is
 * found, so a save of it waits for the delete rather than committing after
 * its copy is taken and before the database deletes it, which would lose the
 * save. On MySQL a locking read also reads the rows as they stand, not the
 * transaction's first snapshot. SQLite runs one writing transaction at a
 * time, so no save can come between.
 */
function lockForUpdate(dialect: SupportedDialect): SQL {
  return dialect === "sqlite" ? sql`` : sql` FOR UPDATE`;
}

/**
 * The ids of `key.table`'s rows pointing at `parent` through `key.column`, each locked, up to
 * `bound` of them. A full answer may leave rows unread (and unlocked), so it is asked only for a
 * bound that a full answer proves the walk past its cap (`readBound`): the delete is then refused
 * whatever the rest are.
 */
async function rowsPointingAt(
  reads: TransactionContext,
  dialect: SupportedDialect,
  key: { table: string; column: string },
  parent: Reached,
  bound: number
): Promise<string[]> {
  const rows = await querySqlRows<{ id: string | number }>(
    reads.getDrizzle(),
    dialect,
    sql`SELECT ${sql.identifier("id")} FROM ${sql.identifier(key.table)}
        WHERE ${sql.identifier(key.column)} = ${parent.entryId}
        LIMIT ${bound}${lockForUpdate(dialect)}`
  );
  return rows.map(row => String(row.id));
}

/**
 * How many rows pointing at a parent the walk reads at most: room for every member it may still
 * keep, plus every entry it has reached (each of which may be among the rows and is passed over),
 * plus one. A full answer then holds more entries not yet reached than the walk has room for, so
 * `reach` refuses the delete before the last of them; a shorter one is every row there is.
 */
function readBound(walk: Walk): number {
  return MAX_MEMBERS - walk.members.length + walk.seen.size + 1;
}

/**
 * The member `entryId` of `child`'s table, kept whole as the trashed entry is:
 * only the rows the delete removes with it, through their keys (its own row,
 * its rows per language, its links) or in code as it removes the entry's
 * (`sweepTaken`: its field-group rows, its unpublished versions, its records
 * in core tables, and its translation records), so a restore puts back
 * exactly what the delete took. Whether it held unpublished edits is noted
 * too. Undefined where its row cannot be read.
 */
async function captureMember(
  reads: TransactionContext,
  context: CaptureContext,
  child: CollectionAtTable & { tableName: string },
  entryId: string
): Promise<DeletedWithMember | undefined> {
  const captured = await captureEntry(reads, {
    ...context,
    collection: child.slug,
    tableName: child.tableName,
    entryId,
    fields: child.fields,
  });
  if (captured === undefined) return undefined;
  // What the delete removes with it: its own rows and its rows per language,
  // through their keys, and what it removes in code as it does the entry's
  // (`sweepTaken`): its field-group rows (a unique value in one would stay
  // taken), its version pins and markers, readers' dashboard pins of it, its
  // record of the media it used, its review state, and where its translated
  // values came from with the source text they were made from (emptying the
  // trash removes only the record, so text left outside it would outlive it).
  const removed = new Set([
    child.tableName,
    `${child.tableName}${STORAGE_FORMAT.companionSuffix}`,
    // Each field group's table and its rows per language, which deleting the
    // group's rows takes with them through their key.
    ...context.fieldGroupTables.flatMap(table => [
      table,
      `${table}${STORAGE_FORMAT.companionSuffix}`,
    ]),
    // Its unpublished versions (working drafts and recovery points), which
    // the capture reads and the delete removes as it does the entry's.
    VERSIONS_TABLE,
    VERSION_PINS_TABLE,
    VERSION_VIEWS_TABLE,
    DASHBOARD_PINS_TABLE,
    MEDIA_USAGE_TABLE,
    REVIEW_STATES_TABLE,
    TRANSLATION_PROVENANCE_TABLE,
    TRANSLATION_SOURCES_TABLE,
  ]);
  return {
    collection: child.slug,
    ...(child.id === undefined ? {} : { collectionId: child.id }),
    tableName: child.tableName,
    entryId,
    stored: {
      tables: captured.tables.filter(kept => removed.has(kept.table)),
      links: captured.links,
      languageRevisions: captured.languageRevisions,
      // What other entries held pointing at it, which the delete cleared or
      // removed: put back as the entry's own is.
      incoming: captured.incoming,
      ...(holdsPendingEdits(captured) ? { pendingEdits: true as const } : {}),
    },
  };
}

/** The walk's state: what it has kept, and every entry it has reached. */
interface Walk {
  root: Reached;
  depth: number;
  members: DeletedWithMember[];
  /** Each member to order for a restore, by its collection's slug. */
  nodes: PutBackNode<string>[];
  /** The cached reads of each entry kept, to drop once the delete commits. */
  revalidation: (RevalidationIntent | undefined)[];
  seen: Set<string>;
  /** See `CaptureContext.askOnly`. */
  askOnly: boolean;
}

/** What a delete takes with the entry: each entry kept, and the cached reads to drop. */
export interface DeletedWith {
  members: DeletedWithMember[];
  /**
   * The tags of every entry taken (its collection, id and slug), as a delete
   * of each would drop them, for the delete to drop once it commits; undefined
   * where it takes none, or none of its collections revalidates.
   */
  revalidation: RevalidationIntent | undefined;
}

/**
 * The cached reads of `member` a delete of it drops, by its collection's own
 * setting: its id and slug, and each language's, from its rows per language
 * (a read cached for one language is tagged with it, and a localized slug can
 * differ by language).
 */
function revalidationOf(
  member: DeletedWithMember,
  revalidate: unknown
): RevalidationIntent | undefined {
  const own = member.stored.tables
    .find(kept => kept.table === member.tableName)
    ?.rows.at(0);
  const slug = own === undefined ? undefined : keptColumn(own, "slug");
  const languageRows =
    member.stored.tables.find(
      kept =>
        kept.table === `${member.tableName}${STORAGE_FORMAT.companionSuffix}`
    )?.rows ?? [];
  const texts = (column: string) => [
    ...new Set(
      languageRows
        .map(row => keptColumn(row, column))
        .filter(
          (value): value is string =>
            typeof value === "string" && value.trim() !== ""
        )
    ),
  ];
  const config = readRevalidateConfig({
    revalidate: parsedSetting(revalidate),
  });
  const fields = {
    id: member.entryId,
    ...(typeof slug === "string" && slug !== "" ? { slug } : {}),
    localizedSlugs: texts("slug"),
  };
  return mergeIntents([
    buildEntryRevalidationIntent(member.collection, config, fields),
    ...texts(COMPANION_LOCALE_COLUMN).map(locale =>
      buildEntryRevalidationIntent(member.collection, config, {
        ...fields,
        locale,
      })
    ),
  ]);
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
 * Marks `entryId` of `table` reached; false where it was already. Refuses a
 * new entry past the walk's bounds: asked only of an entry not reached yet,
 * so a cycle closing, or a last level with nothing below it, never counts
 * as one too deep.
 */
/** How the walk keys an entry it has reached: its table and its id. */
function seenKeyOf(table: string, entryId: string): string {
  return `${table}\u0000${entryId}`;
}

function reach(walk: Walk, table: string, entryId: string): boolean {
  const seenKey = seenKeyOf(table, entryId);
  if (walk.seen.has(seenKey)) return false;
  walk.seen.add(seenKey);
  if (walk.depth > MAX_DEPTH) {
    throw tooMuch(walk, walk.members.length, walk.depth);
  }
  if (walk.members.length >= MAX_MEMBERS) {
    throw tooMuch(walk, walk.members.length + 1, walk.depth);
  }
  return true;
}

/**
 * The entries deleting `root` takes with it, each kept whole, in the order
 * found, so each comes after what it is deleted with, and their cached reads. `reads` is the view the
 * delete's capture reads through (current rows, on MySQL too).
 */
export async function captureDeletedWith(
  tx: TransactionContext,
  reads: TransactionContext,
  root: Root,
  context: CaptureContext
): Promise<DeletedWith> {
  const walk: Walk = {
    root,
    depth: 1,
    members: [],
    nodes: [],
    revalidation: [],
    seen: new Set([seenKeyOf(root.tableName, root.entryId)]),
    askOnly: context.askOnly === true,
  };
  let collections: Map<string, CollectionAtTable> | undefined;
  for (let level: Reached[] = [root]; level.length > 0; walk.depth += 1) {
    const next: Reached[] = [];
    for (const parent of level) {
      for (const key of await cascadingKeys(
        tx.getDrizzle(),
        context.dialect,
        parent.tableName
      )) {
        collections ??= await collectionsByTable(reads);
        const child = collections.get(key.table);
        if (child === undefined) continue;
        next.push(
          ...(await takeChildren(walk, reads, context, {
            child: { ...child, tableName: key.table },
            key,
            parent,
          }))
        );
      }
    }
    level = next;
  }
  // A group no order can put back is never deleted: refused here, as the
  // restore would be, before anything is removed. Where nothing is kept,
  // there is no restore to refuse for.
  if (walk.askOnly) {
    return {
      members: walk.members,
      revalidation: mergeIntents(walk.revalidation),
    };
  }
  const placed = putBackOrder([
    {
      item: root.slug,
      key: targetKey(root.slug, root.entryId, idFolding(context.dialect)),
      needs: root.needs,
    },
    ...walk.nodes,
  ]);
  if ("cycle" in placed) {
    throw requireEachOther(
      root,
      placed.cycle,
      namesCollections(context) ? [...new Set(placed.cycle)] : []
    );
  }
  return {
    members: walk.members,
    revalidation: mergeIntents(walk.revalidation),
  };
}

/**
 * The entries of `child`'s table pointing at `parent` through `key`, each
 * reached for the first time kept on the walk; answers them, to walk on from.
 */
async function takeChildren(
  walk: Walk,
  reads: TransactionContext,
  context: CaptureContext,
  at: {
    child: CollectionAtTable & { tableName: string };
    key: { table: string; column: string };
    parent: Reached;
  }
): Promise<Reached[]> {
  const taken: Reached[] = [];
  const found = await rowsPointingAt(
    reads,
    context.dialect,
    at.key,
    at.parent,
    readBound(walk)
  );
  // Asked of the entries not reached yet: one reached already is the deleted
  // entry itself, judged by the delete, or one asked about when first found.
  // Not even the entry's own collection is taken as granted: the delete was
  // judged for the one entry it names, and a rule may allow that one and not
  // the others of its collection ("your own entries").
  const fresh = found.filter(
    entryId => !walk.seen.has(seenKeyOf(at.key.table, entryId))
  );
  if (fresh.length > 0) {
    await requireMayDelete(walk, context, at.child.slug, fresh);
  }
  for (const entryId of found) {
    if (!reach(walk, at.key.table, entryId)) continue;
    const member = await captureMember(reads, context, at.child, entryId);
    // Found and locked, so the cascade deletes it; a row the trash cannot
    // read is never deleted for good in its place.
    if (member === undefined) {
      throw notReadable(walk.root, at.child.slug, namesCollections(context));
    }
    walk.members.push(member);
    walk.nodes.push({
      item: at.child.slug,
      key: targetKey(at.child.slug, entryId, idFolding(context.dialect)),
      needs: requiredTargets(
        member.stored.tables.find(kept => kept.table === at.key.table),
        relationColumnsOf(
          { tableName: at.key.table, fields: at.child.fields },
          []
        ),
        idFolding(context.dialect)
      ),
    });
    walk.revalidation.push(revalidationOf(member, at.child.revalidate));
    taken.push({ tableName: at.key.table, entryId });
  }
  return taken;
}

/**
 * Refuses the delete, before any of `entryIds` is read, where the caller may
 * not delete them (`context.mayDeleteWith`), naming no collection.
 */
async function requireMayDelete(
  walk: Walk,
  context: CaptureContext,
  collection: string,
  entryIds: readonly string[]
): Promise<void> {
  const { mayDeleteWith } = context;
  if (mayDeleteWith === undefined) return;
  await requireGroupGranted(
    "delete",
    [collection],
    slug => mayDeleteWith(slug, entryIds),
    { table: walk.root.tableName, entryId: walk.root.entryId }
  );
}

/**
 * The refusal of a delete that would take an entry the trash cannot read,
 * naming its collection only where `named` ({@link namesCollections}).
 */
function notReadable(
  root: Reached,
  collection: string,
  named: boolean
): NextlyError {
  return NextlyError.conflict({
    message: `Deleting this entry would also delete an entry ${named ? `of "${collection}" ` : ""}that the trash cannot read, so nothing was deleted.`,
    logContext: {
      reason: "trash-deleted-with-unreadable",
      table: root.tableName,
      entryId: root.entryId,
      collection,
    },
  });
}

/**
 * The refusal of a delete whose entries' required relations name each other,
 * naming of their collections only `shown` ({@link namesCollections}).
 */
function requireEachOther(
  root: Reached,
  collections: string[],
  shown: readonly string[]
): NextlyError {
  const named =
    shown.length === 0
      ? ""
      : ` (in ${shown.map(slug => `"${slug}"`).join(", ")})`;
  return NextlyError.conflict({
    message: `Deleting this entry would also delete entries that each require another of them${named}, and the trash could not put them back, so nothing was deleted. Make one of those relations optional first.`,
    logContext: {
      reason: "trash-deleted-with-required-cycle",
      table: root.tableName,
      entryId: root.entryId,
      collections,
    },
  });
}

/**
 * The refusal of a delete that would take more than the walk's bounds: more
 * than the trash keeps whole, or, where nothing is kept (`askOnly`), more
 * than one delete asks about and locks at once.
 */
function tooMuch(walk: Walk, count: number, depth: number): NextlyError {
  const { root } = walk;
  const reach = `more than ${MAX_MEMBERS} other entries, or entries more than ${MAX_DEPTH} relations away`;
  return NextlyError.conflict({
    message: walk.askOnly
      ? `Deleting this entry would also delete ${reach}, which is more than one delete takes. Delete some of them first.`
      : `Deleting this entry would also delete ${reach}, which the trash does not keep whole. Delete some of them first.`,
    logContext: {
      reason: "trash-deleted-with-too-many",
      askOnly: walk.askOnly,
      table: root.tableName,
      entryId: root.entryId,
      count,
      depth,
    },
  });
}
