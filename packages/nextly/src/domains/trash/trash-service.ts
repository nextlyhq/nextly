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
  buildSingleRevalidationIntent,
  readRevalidateConfig,
} from "../../revalidation/intent-builders";
import type { RevalidationIntent } from "../../revalidation/types";
import { permissionSlug } from "../../schemas/_zod/rbac";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import {
  TRASH_TABLE,
  type IncomingSourceKind,
  type KeptIncoming,
} from "../../schemas/trash";
import { readableSlugAllowlist } from "../../services/lib/readable-slug-allowlist";
import { applyFieldWriteAccess } from "../../shared/lib/field-level-registry";
import { fieldTrustOf } from "../collections/services/collection-query-service";
import type { UserContext } from "../collections/services/collection-types";
import { collectionTableName } from "../collections/services/collection-utils";
import { mayReadDeletedDocument } from "../content-events/deleted-document-access";
import { applyFieldGroupWriteAccessToDocument } from "../field-groups/field-group-write-access";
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
  type TrashRecord,
  type TrashSelection,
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
  /**
   * Field write rules kept for a trusted call (`overrideAccess`), as a
   * collection write keeps them: a new value is judged as `fieldAccessUser`
   * (else `user`).
   */
  enforceFieldAccess?: boolean;
  fieldAccessUser?: UserContext;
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

/**
 * A selection of `collections`' records, as they are now: each collection's
 * current registry id with it, so a record a collection made again under the
 * same slug did not trash is left out of what a caller sees and empties.
 * Trusted server code is not narrowed.
 */
async function ofCollectionsNow(
  caller: TrashCaller,
  collections: readonly string[] | undefined
): Promise<Pick<TrashSelection, "collections" | "collectionIds">> {
  if (collections === undefined) return {};
  // Trusted server code sees every record under the slugs it names.
  if (caller.overrideAccess === true) return { collections };
  const registry = getService("collectionRegistryService");
  const ids: string[] = [];
  for (const slug of collections) {
    const record = await registry.getCollectionBySlug(slug);
    if (record !== null && typeof record.id === "string") ids.push(record.id);
  }
  return { collections, collectionIds: ids };
}

/**
 * Whether `record` was trashed by the collection its slug names now, by the
 * registry id it kept; a record kept without one is judged by its slug.
 */
async function keptByCollectionNow(record: TrashRecord): Promise<boolean> {
  const kept = record.stored.collectionId;
  if (kept === undefined) return true;
  const now = await getService("collectionRegistryService").getCollectionBySlug(
    record.scopeSlug
  );
  return now !== null && now.id === kept;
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
    await ofCollectionsNow(caller, collections),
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
/** Names a path may not hold: each reaches an object's prototype. */
const PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);

/** Whether `key` is a field name, or a path of them: `meta.badge.code`. */
function isFieldPath(key: string): boolean {
  return key
    .split(".")
    .every(
      part => /^[A-Za-z_$][\w$]*$/.test(part) && !PROTOTYPE_KEYS.has(part)
    );
}

function refuseNonPlainValues(
  values: Readonly<Record<string, unknown>> | undefined
): void {
  const plain = (value: unknown): boolean =>
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean";
  const errors = Object.entries(values ?? {}).flatMap(([field, value]) => {
    // A field's name, or a field-group field's path of names: never a key
    // that reaches an object's prototype when the path is walked.
    if (!isFieldPath(field)) {
      return [
        {
          path: "values",
          code: "invalid_key",
          message:
            "A new value is named by a field, or a field-group field's path of names.",
        },
      ];
    }
    return plain(value)
      ? []
      : [
          {
            path: `values.${field}`,
            code: "invalid_type",
            message: "A new value is text, a number, a boolean or null.",
          },
        ];
  });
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

/** An entity a restore may have written a reference back into. */
interface TouchedSource {
  kind: "collection" | "single";
  slug: string;
  ids: string[];
}

/**
 * The entry a field-group row of `table` belongs to: its parent row, walked
 * up through any enclosing group to the collection's or Single's own table.
 */
async function entriesHoldingGroupRows(
  table: string,
  ids: readonly string[],
  owners: ReadonlyMap<string, { kind: "collection" | "single"; slug: string }>
): Promise<TouchedSource[]> {
  const found: TouchedSource[] = [];
  // Up to the entity's own row, however deep the groups go; a row seen
  // twice ends the walk, so a malformed chain cannot loop.
  const seen = new Set<string>();
  let level = [{ table, ids: [...ids] }];
  while (level.length > 0) {
    const next: { table: string; ids: string[] }[] = [];
    for (const parent of await parentsOf(level)) {
      const key = `${parent.table}\u0000${parent.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const owner = owners.get(parent.table);
      if (owner !== undefined) found.push({ ...owner, ids: [parent.id] });
      else if (parent.table !== "") {
        next.push({ table: parent.table, ids: [parent.id] });
      }
    }
    level = next;
  }
  return found;
}

/** The parent row of each field-group row named, by its table and id. */
async function parentsOf(
  rows: readonly { table: string; ids: string[] }[]
): Promise<{ table: string; id: string }[]> {
  const parents: { table: string; id: string }[] = [];
  for (const { table, ids } of rows) {
    if (ids.length === 0) continue;
    const found = await adapter().select<{
      _parent_table?: unknown;
      _parent_id?: unknown;
    }>(table, {
      columns: ["_parent_table", "_parent_id"],
      where: { and: [{ column: "id", op: "IN", value: ids }] },
    });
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
 * The other entries whose relation to the restored entry a restore may have
 * written back, from what its trash record kept: each collection entry and
 * Single that held it, and for a field group's row, the entry that holds the
 * row. A reference kept before its source was recorded is passed over.
 */
async function touchedSources(
  incoming: readonly KeptIncoming[]
): Promise<TouchedSource[]> {
  const touched: TouchedSource[] = [];
  let owners:
    | Map<string, { kind: "collection" | "single"; slug: string }>
    | undefined;
  for (const kept of incoming) {
    const source = kept.source;
    if (source === undefined) continue;
    const ids =
      kept.kind === "links"
        ? [...kept.sourceIds]
        : [...kept.ids, ...(kept.languageRows ?? []).map(row => row.parent)];
    if (source.kind !== "fieldGroup") {
      touched.push({ kind: source.kind, slug: source.slug, ids });
      continue;
    }
    owners ??= await entityTables();
    touched.push(...(await entriesHoldingGroupRows(kept.table, ids, owners)));
  }
  return touched;
}

/** Every collection's and Single's own table, with what it belongs to. */
async function entityTables(): Promise<
  Map<string, { kind: "collection" | "single"; slug: string }>
> {
  const owners = new Map<
    string,
    { kind: "collection" | "single"; slug: string }
  >();
  for (const record of await getService(
    "collectionRegistryService"
  ).getAllCollections()) {
    owners.set(collectionTableName(record, record.slug), {
      kind: "collection",
      slug: record.slug,
    });
  }
  for (const record of await getService(
    "singleRegistryService"
  ).getAllSingles()) {
    if (typeof record.tableName === "string") {
      owners.set(record.tableName, { kind: "single", slug: record.slug });
    }
  }
  return owners;
}

/**
 * The cached reads of the other entries a restore wrote a reference back
 * into, invalidated as their own write would invalidate them: a page that
 * cached one with the relation empty shows it again. Best-effort: a failure
 * never undoes the restore.
 */
async function invalidateTouchedSources(
  incoming: readonly KeptIncoming[]
): Promise<void> {
  try {
    const intents: RevalidationIntent[] = [];
    for (const source of await touchedSources(incoming)) {
      if (source.kind === "single") {
        const record = await getService(
          "singleRegistryService"
        ).getSingleBySlug(source.slug);
        const intent = buildSingleRevalidationIntent(
          source.slug,
          readRevalidateConfig(record ?? {})
        );
        if (intent !== undefined) intents.push(intent);
        continue;
      }
      const record = await getService(
        "collectionRegistryService"
      ).getCollectionBySlug(source.slug);
      for (const id of new Set(source.ids)) {
        const intent = buildEntryRevalidationIntent(
          source.slug,
          readRevalidateConfig(record ?? {}),
          { id }
        );
        if (intent !== undefined) intents.push(intent);
      }
    }
    if (intents.length === 0) return;
    await getService("collectionsHandler")
      .getEntryService()
      .flushRevalidationIntents(intents);
  } catch {
    // Best-effort, as the restored entry's own invalidation is.
  }
}

/**
 * What a committed restore sets going, as any write does: the cached reads
 * of the collection and of the entry, by its id and its slugs, are
 * invalidated, so a list or a page that cached the entry's absence shows it
 * again, and the drain is offered the created event. Neither failure undoes
 * the restore.
 */
async function afterRestore(collection: string, id: string): Promise<void> {
  const entries = getService("collectionsHandler").getEntryService();
  // Each step on its own: a failed invalidation never keeps the drain from
  // being offered the created event.
  await bestEffort(async () => {
    const record = await getService(
      "collectionRegistryService"
    ).getCollectionBySlug(collection);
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
  });
  await bestEffort(() =>
    entries.offerPostCommitTxMaintenance({
      committedWrite: true,
      recordedEvent: true,
    })
  );
}

/** `step`, run after a committed restore: its failure is not the restore's. */
async function bestEffort(step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch {
    // The restore has committed; what follows it is best-effort.
  }
}

/** Every field group's table and fields, as the registry holds them now. */
async function fieldGroups(): Promise<
  { slug: string; tableName: string; fields: RestoreCollection["fields"] }[]
> {
  const groups = await getService(
    "fieldGroupRegistryService"
  ).getAllComponents();
  return groups.map(group => ({
    slug: group.slug,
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
      (visible === undefined ||
        (visible.includes(record.scopeSlug) &&
          (caller.overrideAccess === true ||
            (await keptByCollectionNow(record)))))
    ) {
      return record;
    }
  } else {
    const selection = {
      itemIds: [ref.itemId],
      ...(await ofCollectionsNow(caller, visible)),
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
  // The record as kept, read before the restore removes it: the entry the
  // new values are judged in, and whose other entries' cached reads to
  // invalidate once it commits.
  const kept = await readTrashRecord(adapter(), record.id);
  await refuseValuesNotWritable(
    caller,
    record,
    values,
    kept?.stored.document ?? {}
  );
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
    // The restore has committed: what follows is best-effort, and a failure
    // of it never turns a committed restore into an error its caller could
    // not retry.
    await afterRestore(result.collection, result.id);
    await announceRestored(result.collection, result.id, caller.user);
    await invalidateTouchedSources(kept?.stored.incoming ?? []);
  }
  return result;
}

/**
 * Puts `value` at `path` in `data`, making each group on the way, and in
 * every row of a repeatable group the path goes through.
 */
function putAtPath(
  data: Record<string, unknown>,
  path: readonly string[],
  value: unknown
): void {
  const [head, ...rest] = path;
  if (head === undefined) return;
  if (rest.length === 0) {
    data[head] = value;
    return;
  }
  const next = Object.prototype.hasOwnProperty.call(data, head)
    ? data[head]
    : undefined;
  if (Array.isArray(next)) {
    for (const row of next) {
      if (typeof row === "object" && row !== null) {
        putAtPath(row as Record<string, unknown>, rest, value);
      }
    }
    return;
  }
  const group =
    typeof next === "object" && next !== null
      ? (next as Record<string, unknown>)
      : {};
  data[head] = group;
  putAtPath(group, rest, value);
}

/** Whether `data` still holds something at `path`, in every row on the way. */
function holdsAtPath(
  data: Record<string, unknown>,
  path: readonly string[]
): boolean {
  const [head, ...rest] = path;
  if (head === undefined || !Object.prototype.hasOwnProperty.call(data, head)) {
    return false;
  }
  if (rest.length === 0) return true;
  const next = data[head];
  if (Array.isArray(next)) {
    return next.every(
      row =>
        typeof row === "object" &&
        row !== null &&
        holdsAtPath(row as Record<string, unknown>, rest)
    );
  }
  return (
    typeof next === "object" &&
    next !== null &&
    holdsAtPath(next as Record<string, unknown>, rest)
  );
}

/**
 * Refuses, before anything is written, a new value for a field the caller may
 * not write: judged as an update of the entry is, by the collection's field
 * rules and by every field group's own rules for a field inside a group
 * (given by its path, `meta.badge.code`). Asked of a copy of the entry as it
 * was kept, with the new values put in, so each group is the instance the
 * restore writes back and is judged as an update of it. The values a restore
 * puts back unasked are the entry's own; only a value the caller gives is a
 * write of theirs. Trusted server work is not asked, as no write of it is.
 */
async function refuseValuesNotWritable(
  caller: TrashCaller,
  record: { scopeSlug: string; itemId: string },
  values: Readonly<Record<string, unknown>> | undefined,
  document: Record<string, unknown>
): Promise<void> {
  // Trusted work is not asked unless it keeps field rules enforced, as a
  // collection write's are (`fieldTrustOf`), judged then as the user named.
  if (fieldTrustOf(caller) || values === undefined) return;
  const user = caller.fieldAccessUser ?? caller.user;
  const probe = structuredClone(document);
  for (const [key, value] of Object.entries(values)) {
    putAtPath(probe, key.split("."), structuredClone(value));
  }
  await applyFieldWriteAccess({
    kind: "collection",
    slug: record.scopeSlug,
    data: probe,
    operation: "update",
    user,
    authenticatedScope: caller.authenticatedScope,
    overrideAccess: false,
    id: record.itemId,
  });
  const collection = await getService(
    "collectionRegistryService"
  ).getCollectionBySlug(record.scopeSlug);
  const groupFields = new Map(
    (await getService("fieldGroupRegistryService").getAllComponents()).map(
      group => [group.slug, group.fields ?? []]
    )
  );
  await applyFieldGroupWriteAccessToDocument({
    document: probe,
    fields: collection?.fields ?? [],
    fieldGroupFields: { get: slug => groupFields.get(slug) },
    access: {
      overrideAccess: false,
      user,
      authenticatedScope: caller.authenticatedScope,
    },
    live: structuredClone(document),
  });
  const refused = Object.keys(values).filter(
    field => !holdsAtPath(probe, field.split("."))
  );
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
    ...(await ofCollectionsNow(caller, collections)),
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
