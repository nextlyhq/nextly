/**
 * What picks a page of the media library, said once for every reader of it:
 * the list, a folder's contents, and the counts beside the folders.
 *
 * A folder, a search, a type and a view each narrow the items; the list and a
 * folder's contents apply the same narrowing and page it in the database, and
 * the sidebar's counts are of the same views, so a count and the list it
 * stands for cannot disagree. The services load it when they read, not when
 * they are loaded; what a request may ask for is parsed at the boundary by
 * the schemas in `types/media`.
 *
 * @module domains/media/media-library-query
 */

import { caseInsensitiveContains } from "@nextlyhq/adapter-drizzle/text-match";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import {
  and,
  or,
  sql,
  type AnyColumn,
  type SQL,
  type Table,
} from "drizzle-orm";

import type { MediaView } from "../../types/media";

import {
  DOCUMENT_MIME_TYPES,
  MEDIA_TYPE_PREFIXES,
  type MediaCategory,
} from "./media-categories";
import { PENDING_DELETE_KEY_PREFIX } from "./pending-delete";

/** The `media` columns the narrowing reads. */
export interface MediaQueryColumns {
  id: AnyColumn;
  folderId: AnyColumn;
  mimeType: AnyColumn;
  filename: AnyColumn;
  originalFilename: AnyColumn;
  altText: AnyColumn;
  caption: AnyColumn;
  /** The item's address, as the library gives it out. */
  url: AnyColumn;
}

/** The usage table, as the `unused` view reads it. */
export type MediaUsageQueryTable = Table & { mediaId: AnyColumn };

/**
 * A record outside content that keeps a media item chosen from the library by
 * its address: a user's avatar, the email brand's logo, the site's logos. The
 * usage record covers content alone, so the `unused` view asks each of these
 * as well, or it would offer a logo in use for deletion.
 */
export interface MediaAddressHolder {
  table: Table;
  /** Its columns that may hold an item's address. */
  columns: readonly AnyColumn[];
  /**
   * `exact` for a column holding the address as the library gave it out (an
   * avatar). `suffix` for one that may hold it made absolute against the
   * site (the email logo stores `https://site/uploads/a.png` for
   * `/uploads/a.png`), so a value ending in the address names the item: a
   * match too many keeps an item out of the view, never one in use in it.
   */
  match: "exact" | "suffix";
}

/** What decides which items are unused. */
export interface UnusedSources {
  usage: MediaUsageQueryTable;
  holders: readonly MediaAddressHolder[];
  /** How a value ending in another is asked, which differs by dialect. */
  dialect: "postgresql" | "mysql" | "sqlite";
}

/** What narrows a page of items. */
export interface MediaQueryFilter {
  /** A folder's id; `null` or "root" for the items in no folder. */
  folderId?: string | null;
  search?: string;
  /** A kind of file, as the library names it (`media-categories`). */
  type?: MediaCategory;
  view?: MediaView;
}

/** An image whose alt text is missing or blank. */
export function missingAltText(media: MediaQueryColumns): SQL {
  return sql`(${media.mimeType} LIKE ${"image/%"} AND (${media.altText} IS NULL OR TRIM(${media.altText}) = ${""}))`;
}

/** A MIME type that starts with `prefix`, which holds no LIKE wildcard. */
function mimeStartsWith(media: MediaQueryColumns, prefix: string): SQL {
  return sql`${media.mimeType} LIKE ${`${prefix}%`}`;
}

/** The items of one kind of file, as `mediaCategoryOf` names each item. */
function mediaCategoryCondition(
  media: MediaQueryColumns,
  category: MediaCategory
): SQL {
  const named = Object.entries(MEDIA_TYPE_PREFIXES) as Array<
    [MediaCategory, string]
  >;
  const document = or(
    ...DOCUMENT_MIME_TYPES.exact.map(type => sql`${media.mimeType} = ${type}`),
    ...DOCUMENT_MIME_TYPES.prefixes.map(prefix => mimeStartsWith(media, prefix))
  ) as SQL;
  if (category === "document") {
    // An image's type is never a document's, so the order of the checks
    // `mediaCategoryOf` makes does not change which items this is.
    return document;
  }
  const prefix = named.find(([name]) => name === category)?.[1];
  if (prefix !== undefined) return mimeStartsWith(media, prefix);
  // What no kind names, a missing type included.
  return or(
    sql`${media.mimeType} IS NULL`,
    sql`NOT (${or(...named.map(([, p]) => mimeStartsWith(media, p)), document)})`
  ) as SQL;
}

/**
 * An item's address, as a holder is asked about it: the `media` row's own
 * column, or an address already read from it.
 */
export type MediaAddress = AnyColumn | string;

/**
 * Whether `value` ends in `suffix`, on `dialect`. A suffix given as a string
 * is measured here, in characters, as each dialect's own length counts them.
 */
function endsWith(
  value: AnyColumn,
  suffix: MediaAddress,
  dialect: UnusedSources["dialect"]
): SQL {
  if (typeof suffix === "string") {
    const length = [...suffix].length;
    return dialect === "sqlite"
      ? sql`SUBSTR(${value}, ${-length}) = ${suffix}`
      : sql`RIGHT(${value}, ${length}) = ${suffix}`;
  }
  if (dialect === "postgresql") {
    return sql`RIGHT(${value}, LENGTH(${suffix})) = ${suffix}`;
  }
  if (dialect === "mysql") {
    // MySQL's LENGTH counts bytes; RIGHT counts characters.
    return sql`RIGHT(${value}, CHAR_LENGTH(${suffix})) = ${suffix}`;
  }
  return sql`SUBSTR(${value}, -LENGTH(${suffix})) = ${suffix}`;
}

/**
 * The rows of one holder that keep `address`: the condition on its table.
 * The `unused` view asks it of each item's own address, and Replace of the
 * address it is about to stop serving.
 */
export function holderKeeps(
  holder: MediaAddressHolder,
  address: MediaAddress,
  dialect: UnusedSources["dialect"]
): SQL {
  const names = holder.columns.map(column =>
    holder.match === "exact"
      ? sql`${column} = ${address}`
      : endsWith(column, address, dialect)
  );
  return or(...names) as SQL;
}

/** Whether one holder keeps the item. */
function heldBy(
  media: MediaQueryColumns,
  holder: MediaAddressHolder,
  dialect: UnusedSources["dialect"]
): SQL {
  return sql`EXISTS (SELECT 1 FROM ${holder.table} WHERE ${holderKeeps(holder, media.url, dialect)})`;
}

/**
 * An item no document uses, by the usage record's index on the item, and no
 * record outside content keeps by its address.
 */
export function unusedItem(
  media: MediaQueryColumns,
  sources: UnusedSources
): SQL {
  const { usage } = sources;
  const notRecorded = sql`NOT EXISTS (SELECT 1 FROM ${usage} WHERE ${usage.mediaId} = ${media.id})`;
  const held = sources.holders.map(
    holder => sql`NOT ${heldBy(media, holder, sources.dialect)}`
  );
  return and(notRecorded, ...held) as SQL;
}

/**
 * An item no one has deleted inside the Undo window: one with no
 * `media.deleting:<id>` mark in `nextly_meta`. Every library read applies it,
 * so a deleted item leaves the list, a folder, the views and the counts at
 * once while its row and files wait for the window to end. The mark's key is
 * built from the item's id and matched exactly, so `nextly_meta`'s primary
 * key answers each item with one lookup, however many marks are waiting.
 */
export function notPendingDelete(media: Pick<MediaQueryColumns, "id">): SQL {
  return sql`NOT ${pendingDelete(media)}`;
}

/**
 * An item deleted inside the Undo window: one with a `media.deleting:<id>`
 * mark. Hidden from every library read ({@link notPendingDelete}), but still
 * there, so what would move or remove it, a folder's delete, asks this.
 */
export function pendingDelete(media: Pick<MediaQueryColumns, "id">): SQL {
  // Under an alias of its own, since the counting query also joins
  // `nextly_meta` for another row.
  const meta = sql.identifier("nextly_meta");
  const mark = sql.identifier("pending_mark");
  const key = sql.identifier("key");
  return sql`EXISTS (SELECT 1 FROM ${meta} ${mark} WHERE ${mark}.${key} = ${markKeyOf(media.id)})`;
}

/**
 * The `media.deleting:<id>` key of the item in `id`'s row, built in the query,
 * as each dialect joins strings: `CONCAT` on MySQL, where `||` means "or", and
 * `||` on PostgreSQL and SQLite. The dialect is the column's own, read from its
 * Drizzle type (`MySql…` on MySQL), so every caller gets the right one without
 * passing it.
 */
function markKeyOf(id: AnyColumn): SQL {
  return id.columnType.startsWith("MySql")
    ? sql`CONCAT(${PENDING_DELETE_KEY_PREFIX}, ${id})`
    : sql`(${PENDING_DELETE_KEY_PREFIX} || ${id})`;
}

/**
 * The condition `filter` puts on the items: never one deleted inside the
 * Undo window ({@link notPendingDelete}).
 * `unused` is what the `unused` view reads, or `null` before `nextly migrate`
 * has created the usage table, when the view can say nothing and matches no
 * item.
 */
export function mediaQueryCondition(
  media: MediaQueryColumns,
  unused: UnusedSources | null,
  filter: MediaQueryFilter,
  dialect: SupportedDialect
): SQL | undefined {
  const conditions: SQL[] = [notPendingDelete(media)];
  if (filter.folderId !== undefined) {
    conditions.push(
      filter.folderId === null || filter.folderId === "root"
        ? sql`${media.folderId} IS NULL`
        : sql`${media.folderId} = ${filter.folderId}`
    );
  }
  if (filter.search) {
    // The text as typed, without regard to case on every dialect, through the
    // one rule for it: `dialect` decides how case folds, since SQLite's own
    // lower() folds ASCII letters only.
    const text = filter.search;
    const search = or(
      caseInsensitiveContains(dialect, media.filename, text),
      caseInsensitiveContains(dialect, media.originalFilename, text),
      caseInsensitiveContains(dialect, media.altText, text),
      caseInsensitiveContains(dialect, media.caption, text)
    );
    if (search) conditions.push(search);
  }
  if (filter.type) {
    conditions.push(mediaCategoryCondition(media, filter.type));
  }
  if (filter.view === "missing-alt") conditions.push(missingAltText(media));
  if (filter.view === "unused") {
    conditions.push(unused ? unusedItem(media, unused) : sql`1 = 0`);
  }
  return and(...conditions);
}

/** The sidebar's counts. */
export interface MediaLibraryCounts {
  /** Every item. */
  all: number;
  /** Images with no alt text. */
  missingAltText: number;
  /**
   * Items no document uses and no avatar or logo keeps; `null` before the
   * usage table exists.
   */
  unused: number | null;
  /**
   * Whether the usage record has been built for content written before it
   * existed. Until it has, `unused` can count an item that content uses.
   */
  usageRecorded: boolean;
  /** The items in no folder. */
  root: number;
  /** Each folder's own items (not its subfolders'), by the folder's id. */
  folders: Record<string, number>;
}

/** One group of the counting query: one folder's items. */
export interface MediaCountGroup {
  folderId: unknown;
  items: number | string | null;
  missingAlt: number | string | null;
  unused: number | string | null;
}

/**
 * The counts from the counting query's groups. A dialect returns a sum as a
 * number or as a string (MySQL's DECIMAL, PostgreSQL's BIGINT), so each is
 * read as a number. `usage` says whether the usage table is there and whether
 * its record is built (`readWithinOneBuild`); a library with no items has
 * nothing to count and nothing to be unused, so its record is complete.
 */
export function mediaLibraryCountsOf(
  groups: readonly MediaCountGroup[],
  usage: { present: boolean; recorded: boolean }
): MediaLibraryCounts {
  const counts: MediaLibraryCounts = {
    all: 0,
    missingAltText: 0,
    unused: usage.present ? 0 : null,
    usageRecorded: usage.present && (usage.recorded || groups.length === 0),
    root: 0,
    folders: {},
  };
  for (const group of groups) addGroup(counts, group);
  return counts;
}

/** One folder's group, added to the counts. */
function addGroup(counts: MediaLibraryCounts, group: MediaCountGroup): void {
  const items = Number(group.items ?? 0);
  counts.all += items;
  counts.missingAltText += Number(group.missingAlt ?? 0);
  if (counts.unused !== null) counts.unused += Number(group.unused ?? 0);
  if (typeof group.folderId === "string") {
    counts.folders[group.folderId] = items;
  } else {
    counts.root += items;
  }
}
