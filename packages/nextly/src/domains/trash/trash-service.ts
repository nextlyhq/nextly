/**
 * The trash as a caller uses it: list, restore and empty, each asked of the
 * one access decision.
 *
 * - A caller sees a trashed entry only where they may read a deleted
 *   document of its collection (`mayReadDeletedDocument`): the entry's row is
 *   gone, so a read rule that needs the row admits super-admin authority
 *   alone, as a deleted document's history does.
 * - Restoring needs that, and `restore-<collection>`.
 * - Emptying needs `empty-<collection>` for each collection emptied;
 *   emptying with no collection named empties those the caller may.
 *
 * An entry the caller may not read is answered as one not in the trash.
 * Trusted server code (`overrideAccess`) skips every check, as everywhere.
 *
 * @module domains/trash/trash-service
 */
import type { WhereClause } from "@nextlyhq/adapter-drizzle/types";

import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import {
  callerHoldsPermission,
  readAccessCaller,
  type ReadAccessCaller,
} from "../../auth/entity-read-access";
import { actorForWrite, type RequestActor } from "../../auth/request-actor";
import { getService } from "../../di/service-access";
import { NextlyError } from "../../errors";
import { getEventBus } from "../../events/event-bus";
import {
  buildEntryRevalidationIntent,
  readRevalidateConfig,
} from "../../revalidation/intent-builders";
import { permissionSlug } from "../../schemas/_zod/rbac";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import { TRASH_TABLE, type IncomingSourceKind } from "../../schemas/trash";
import { readableSlugAllowlist } from "../../services/lib/readable-slug-allowlist";
import { applyFieldWriteAccess } from "../../shared/lib/field-level-registry";
import type { UserContext } from "../collections/services/collection-types";
import { collectionTableName } from "../collections/services/collection-utils";
import { mayReadDeletedDocument } from "../content-events/deleted-document-access";
import { COMPANION_PARENT_COLUMN } from "../i18n/companion-columns";

import {
  restoreTrashedEntry,
  type RestoreCollection,
  type RestoreEntryResult,
} from "./restore-entry";
import {
  collectionsHoldingItem,
  listTrash,
  readTrashRecord,
  removeFromTrash,
  type TrashListItem,
} from "./trash-records";

/** The two permissions the trash adds to every collection. */
const RESTORE_ACTION = "restore";
const EMPTY_ACTION = "empty";

/** Who is asking, as every collection operation takes it. */
export interface TrashCaller {
  /** Trusted server code: every access check is skipped. */
  overrideAccess?: boolean;
  /** The resolved person, needed unless `overrideAccess`. */
  user?: UserContext;
  /** A scoped API key's own grants, when the caller is one. */
  authenticatedScope?: AuthenticatedScope;
  /** Who acts, as the history and the site's events record them. */
  actor?: RequestActor;
}

/** A page of the trash. */
export interface TrashListQuery {
  /** Only this collection's entries. */
  collection?: string;
  /** 1 to 100; 25 when left out. */
  limit?: number;
  /** From 1; 1 when left out. */
  page?: number;
}

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

/** The caller as an entity-level decision reads it. */
function readerOf(caller: TrashCaller): ReadAccessCaller {
  return readAccessCaller({
    // An anonymous caller is refused by every decision below.
    user: caller.user ?? { id: "" },
    ...(caller.authenticatedScope === undefined
      ? {}
      : { authenticatedScope: caller.authenticatedScope }),
  });
}

/** Who acts, as the history records them. */
function actorOf(caller: TrashCaller): RequestActor {
  return actorForWrite(caller.actor, caller.user);
}

/**
 * The collections whose trashed entries the caller may see: every one for
 * trusted code; otherwise those whose deleted documents they may read. Asked
 * of the collections they may read at all first, which is the cheaper
 * question and a superset.
 */
async function visibleCollections(
  caller: TrashCaller,
  named?: string
): Promise<string[] | undefined> {
  if (caller.overrideAccess === true) {
    return named === undefined ? undefined : [named];
  }
  const reader = readerOf(caller);
  const readable = (await readableSlugAllowlist(reader, "collection")) ?? [];
  const asked =
    named === undefined ? readable : readable.filter(s => s === named);
  const visible: string[] = [];
  for (const slug of asked) {
    if (await mayReadDeletedDocument({ kind: "collection", slug }, reader)) {
      visible.push(slug);
    }
  }
  return visible;
}

/** Whether the caller holds `action` on the collection `slug`. */
async function holds(
  caller: TrashCaller,
  action: string,
  slug: string
): Promise<boolean> {
  if (caller.overrideAccess === true) return true;
  return callerHoldsPermission(permissionSlug(action, slug), readerOf(caller));
}

/** The database the trash lives in. */
function adapter() {
  return getService("adapter");
}

/**
 * Whether the trash is there to use; a database `nextly migrate` has not
 * reached yet has none, and every delete there is still permanent.
 */
async function requireTrash(): Promise<void> {
  if (!(await adapter().tableExists(TRASH_TABLE))) {
    throw NextlyError.conflict({
      message:
        "This database has no trash yet: deleted entries are removed for good. Run `nextly migrate` to add it.",
      logContext: { table: TRASH_TABLE },
    });
  }
}

/** A page of the trash the caller may see, newest first. */
export async function listTrashFor(
  caller: TrashCaller,
  query: TrashListQuery = {}
): Promise<{
  items: TrashListItem[];
  total: number;
  page: number;
  limit: number;
}> {
  await requireTrash();
  const limit = Math.min(
    Math.max(Math.trunc(query.limit ?? DEFAULT_PAGE_SIZE), 1),
    MAX_PAGE_SIZE
  );
  const page = Math.max(Math.trunc(query.page ?? 1), 1);
  const collections = await visibleCollections(caller, query.collection);
  const { items, total } = await listTrash(
    adapter(),
    collections === undefined ? {} : { collections },
    { limit, offset: (page - 1) * limit }
  );
  return { items, total, page, limit };
}

/** The collection `slug` as a restore reads it now; undefined where gone. */
async function collectionOf(
  slug: string
): Promise<RestoreCollection | undefined> {
  const record = await getService(
    "collectionRegistryService"
  ).getCollectionBySlug(slug);
  if (record === null) return undefined;
  return {
    tableName: collectionTableName(record, slug),
    fields: record.fields ?? [],
    lifecycle: record.status === true,
    id: record.id,
  };
}

/**
 * Refuses a new value that is not a plain one (text, a number, a boolean or
 * nothing): a restore replaces a taken value, such as a slug, and an object
 * would be written to its column unchecked.
 */
function refuseNonPlainValues(
  values: Readonly<Record<string, unknown>> | undefined
): void {
  const plain = (value: unknown): boolean =>
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean";
  const errors = Object.entries(values ?? {})
    .filter(([, value]) => !plain(value))
    .map(([field]) => ({
      path: `values.${field}`,
      code: "invalid_type",
      message: "A new value is text, a number, a boolean or null.",
    }));
  if (errors.length > 0) throw NextlyError.validation({ errors });
}

/**
 * The in-process `collection.<slug>.created` event of a committed restore,
 * as a create announces one, so what reacted to the delete (a search index,
 * say) learns the entry is back. Its data is the entry as a trusted read
 * gives it now. Best-effort, as every collection event is: a failure never
 * reaches the restore's caller.
 */
async function announceRestored(
  collection: string,
  id: string,
  user: UserContext | undefined
): Promise<void> {
  try {
    const read = await getService("collectionsHandler").getEntry({
      collectionName: collection,
      entryId: id,
      depth: 0,
      overrideAccess: true,
    });
    if (!read.success || read.data === null || read.data === undefined) {
      return;
    }
    getEventBus().emit(`collection.${collection}.created`, {
      collection,
      id,
      data: structuredClone(read.data),
      user: user === undefined ? null : structuredClone(user),
    });
  } catch {
    // Best-effort, as every collection event is.
  }
}

/** The `slug` column of `table`'s rows matching `where`, where it has one. */
async function slugsIn(table: string, where: WhereClause): Promise<string[]> {
  try {
    const rows = await adapter().select<{ slug?: unknown }>(table, { where });
    return rows
      .map(row => row.slug)
      .filter(
        (slug): slug is string => typeof slug === "string" && slug !== ""
      );
  } catch {
    // A table this process does not hold has no slug to invalidate.
    return [];
  }
}

/**
 * The slugs a restored entry is addressed by: its own row's, or, where the
 * slug is translated, each language's. A page cached under one of them while
 * the entry was gone (a "not found") is invalidated with them.
 */
async function slugsOfRestored(
  tableName: string,
  id: string
): Promise<{ slug?: string; localizedSlugs?: string[] }> {
  const [slug] = await slugsIn(tableName, {
    and: [{ column: "id", op: "=", value: id }],
  });
  const localizedSlugs = await slugsIn(
    `${tableName}${STORAGE_FORMAT.companionSuffix}`,
    { and: [{ column: COMPANION_PARENT_COLUMN, op: "=", value: id }] }
  );
  return {
    ...(slug === undefined ? {} : { slug }),
    ...(localizedSlugs.length === 0 ? {} : { localizedSlugs }),
  };
}

/**
 * What a committed restore sets going, as any write does: the cached reads
 * of the collection and of the entry, by its id and its slugs, are
 * invalidated, so a list or a page that cached the entry's absence shows it
 * again, and the drain is offered the created event. Neither failure undoes
 * the restore.
 */
async function afterRestore(collection: string, id: string): Promise<void> {
  const record = await getService(
    "collectionRegistryService"
  ).getCollectionBySlug(collection);
  const entries = getService("collectionsHandler").getEntryService();
  // None where the collection opted out of revalidation.
  const intent = buildEntryRevalidationIntent(
    collection,
    readRevalidateConfig(record ?? {}),
    {
      id,
      ...(await slugsOfRestored(
        collectionTableName(record ?? {}, collection),
        id
      )),
    }
  );
  if (intent !== undefined) await entries.flushRevalidationIntents([intent]);
  await entries.offerPostCommitTxMaintenance({
    committedWrite: true,
    recordedEvent: true,
  });
}

/** Every field group's table and fields, as the registry holds them now. */
async function fieldGroups(): Promise<
  { tableName: string; fields: RestoreCollection["fields"] }[]
> {
  const groups = await getService(
    "fieldGroupRegistryService"
  ).getAllComponents();
  return groups.map(group => ({
    tableName: group.tableName,
    fields: (group.fields ?? []) as RestoreCollection["fields"],
  }));
}

/** A collection's, Single's or field group's fields, as its registry holds them now. */
async function entityFieldsOf(
  kind: IncomingSourceKind,
  slug: string
): Promise<RestoreCollection["fields"] | undefined> {
  const record =
    kind === "collection"
      ? await getService("collectionRegistryService").getCollectionBySlug(slug)
      : kind === "single"
        ? await getService("singleRegistryService").getSingleBySlug(slug)
        : await getService("fieldGroupRegistryService").getComponentBySlug(
            slug
          );
  return record === null ? undefined : (record.fields ?? []);
}

/** What a restore names: a trash record, or a trashed entry by its id. */
export type TrashItemRef =
  | { trashId: string }
  | { itemId: string; collection?: string };

/**
 * The record a restore call names: exactly one of the entry's own `id` and
 * the trash record's `trashId`. Both, or neither, is refused rather than one
 * picked; REST and the Direct API read a call through this one rule.
 */
export function trashItemRefOf(call: {
  id?: string;
  trashId?: string;
  collection?: string;
}): TrashItemRef {
  const named = (value: string | undefined) =>
    value !== undefined && value !== "";
  if (named(call.id) === named(call.trashId)) {
    throw NextlyError.validation({
      errors: [
        {
          path: "id",
          code: "invalid",
          message:
            "Name the entry by `id`, or its trash record by `trashId`: one of them.",
        },
      ],
    });
  }
  if (named(call.trashId)) return { trashId: String(call.trashId) };
  return {
    itemId: String(call.id),
    ...(call.collection === undefined ? {} : { collection: call.collection }),
  };
}

/**
 * The trash record `ref` names that the caller may see. An entry in the
 * trash more than once (deleted, recreated under its id, deleted again) is
 * its latest record.
 */
async function recordFor(
  caller: TrashCaller,
  ref: TrashItemRef
): Promise<TrashListItem> {
  const visible = await visibleCollections(
    caller,
    "collection" in ref ? ref.collection : undefined
  );
  if ("trashId" in ref) {
    const record = await readTrashRecord(adapter(), ref.trashId);
    if (
      record !== undefined &&
      (visible === undefined || visible.includes(record.scopeSlug))
    ) {
      return record;
    }
  } else {
    const selection = {
      itemIds: [ref.itemId],
      ...(visible === undefined ? {} : { collections: visible }),
    };
    // Every collection holding a trashed entry of this id, however many
    // times one of them trashed it: two collections make it ambiguous.
    const kinds = await collectionsHoldingItem(adapter(), selection);
    if (kinds.size > 1) {
      throw NextlyError.validation({
        errors: [
          {
            path: "collection",
            code: "ambiguous",
            message: `More than one collection has a trashed entry "${ref.itemId}"; name the collection.`,
          },
        ],
        logContext: { itemId: ref.itemId },
      });
    }
    const { items } = await listTrash(adapter(), selection, {
      limit: 1,
      offset: 0,
    });
    if (items[0] !== undefined) return items[0];
  }
  throw NextlyError.notFound({
    logContext: { ref, reason: "trash-item-not-found" },
  });
}

/**
 * Restore a trashed entry the caller may restore. Where a unique value it
 * held is taken, nothing is written and the conflicts are answered: ask
 * again with `values` holding new ones.
 */
export async function restoreFor(
  caller: TrashCaller,
  ref: TrashItemRef,
  values?: Readonly<Record<string, unknown>>
): Promise<RestoreEntryResult> {
  refuseNonPlainValues(values);
  await requireTrash();
  const record = await recordFor(caller, ref);
  if (!(await holds(caller, RESTORE_ACTION, record.scopeSlug))) {
    throw NextlyError.forbidden({
      logContext: {
        reason: "restore-not-granted",
        collection: record.scopeSlug,
      },
    });
  }
  await refuseValuesNotWritable(caller, record, values);
  const result = await restoreTrashedEntry(
    { adapter: adapter(), collectionOf, fieldGroups, entityFieldsOf },
    {
      trashId: record.id,
      ...(values === undefined ? {} : { values }),
      actor: actorOf(caller),
      actorName: caller.user?.name ?? null,
    }
  );
  if (result.restored) {
    await afterRestore(result.collection, result.id);
    await announceRestored(result.collection, result.id, caller.user);
  }
  return result;
}

/**
 * Refuses, before anything is written, a new value for a field the caller may
 * not write: the same field write rules an update of the entry is judged by,
 * asked of a copy so the values given are left as they are. The values a
 * restore puts back unasked are the entry's own, as it was deleted; only a
 * value the caller gives is a write of theirs. Trusted server work is not
 * asked, as no write of it is.
 */
async function refuseValuesNotWritable(
  caller: TrashCaller,
  record: { scopeSlug: string; itemId: string },
  values: Readonly<Record<string, unknown>> | undefined
): Promise<void> {
  if (caller.overrideAccess === true || values === undefined) return;
  const probe: Record<string, unknown> = structuredClone({ ...values });
  await applyFieldWriteAccess({
    kind: "collection",
    slug: record.scopeSlug,
    data: probe,
    operation: "update",
    user: caller.user,
    authenticatedScope: caller.authenticatedScope,
    overrideAccess: false,
    id: record.itemId,
  });
  const refused = Object.keys(values).filter(field => !(field in probe));
  if (refused.length === 0) return;
  throw NextlyError.validation({
    errors: refused.map(field => ({
      path: `values.${field}`,
      code: "not_writable",
      message:
        "You may not write this field, so it cannot be given a new value.",
    })),
  });
}

/** What an emptying takes. */
export interface EmptyTrashQuery {
  /** Only this collection's entries; every collection the caller may empty where left out. */
  collection?: string;
  /** Only these trash records. */
  ids?: readonly string[];
}

/**
 * Remove trashed entries for good: those `query` names in the collections
 * the caller may see and may empty. Naming a collection the caller may see
 * but not empty is refused; with none named, those they may not empty are
 * left alone. Returns what was removed.
 */
export async function emptyTrashFor(
  caller: TrashCaller,
  query: EmptyTrashQuery = {}
): Promise<TrashListItem[]> {
  await requireTrash();
  const collections = await collectionsToEmpty(caller, query.collection);
  return removeFromTrash(adapter(), {
    ...(collections === undefined ? {} : { collections }),
    ...(query.ids === undefined ? {} : { ids: query.ids }),
  });
}

/**
 * The collections an emptying takes: every one for trusted code (undefined),
 * else those the caller may see and holds `empty` on. A collection
 * named that the caller may not see is not found; one they see but may not
 * empty is refused.
 */
async function collectionsToEmpty(
  caller: TrashCaller,
  named: string | undefined
): Promise<string[] | undefined> {
  const visible = await visibleCollections(caller, named);
  if (visible === undefined) return undefined;
  const allowed: string[] = [];
  for (const slug of visible) {
    if (await holds(caller, EMPTY_ACTION, slug)) allowed.push(slug);
  }
  if (named === undefined || allowed.length > 0) return allowed;
  if (visible.length === 0) {
    throw NextlyError.notFound({
      logContext: { collection: named, reason: "trash-item-not-found" },
    });
  }
  throw NextlyError.forbidden({
    logContext: { reason: "empty-not-granted", collection: named },
  });
}
