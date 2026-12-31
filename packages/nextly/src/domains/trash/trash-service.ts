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
import { z } from "zod";

import { superAdminRefusedOn } from "../../auth/access/closed-to-super-admin-refusal";
import type { AuthenticatedScope } from "../../auth/authenticated-scope";
import { callerHoldsPermission } from "../../auth/entity-read-access";
import { actorForWrite, type RequestActor } from "../../auth/request-actor";
import { getService } from "../../di/service-access";
import { NextlyError } from "../../errors";
import { getEventBus } from "../../events/event-bus";
import {
  entryForListeners,
  type ListenerEntry,
} from "../../events/listener-entry";
import { getNextlyLogger } from "../../observability/logger";
import {
  buildEntryRevalidationIntent,
  readRevalidateConfig,
} from "../../revalidation/intent-builders";
import { permissionSlug } from "../../schemas/_zod/rbac";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import {
  TRASH_TABLE,
  type IncomingSource,
  type KeptIncoming,
} from "../../schemas/trash";
import type { CollectionEntryService } from "../../services/collections/collection-entry-service";
import { readableSlugAllowlist } from "../../services/lib/readable-slug-allowlist";
import type { NamedField } from "../../shared/lib/password-fields";
import type { UserContext } from "../collections/services/collection-types";
import { collectionTableName } from "../collections/services/collection-utils";
import { mayReadDeletedDocument } from "../content-events/deleted-document-access";
import {
  COMPANION_LOCALE_COLUMN,
  COMPANION_PARENT_COLUMN,
} from "../i18n/companion-columns";
import { restoreAddressWork } from "../public-addresses/trash-address-calls";
import { callerMayReadReleases } from "../releases/caller-may-read-releases";
import {
  type ReleaseEventActor,
  SYSTEM_RELEASE_EVENT_ACTOR,
} from "../releases/release-events";
import { ReleasesRepository } from "../releases/releases-repository";
import { expandComponentFields } from "../webhooks/expand-component-fields";
import { sensitiveFieldPaths } from "../webhooks/sensitive-fields";

import { collectionOf, collectionsNowOf } from "./collections-now";
import { deletedReaderOf, mayReadDeletedOf } from "./deleted-read";
import { endMemberLives } from "./end-member-lives";
import { keptValueAnswerable } from "./field-read-rule";
import { requireGroupGranted } from "./group-permission";
import { ID_CHUNK, idChunks } from "./id-chunks";
import { TRASH_LABEL_FIELDS } from "./move-to-trash";
import { referrerIntents } from "./referrers";
import { restoreAddressDeps, restoreRefusalFor } from "./restore-addresses";
import {
  restorePreflight,
  restoreTrashedEntry,
  type RestoreCollection,
  type RestoreEntryResult,
} from "./restore-entry";
import {
  isTrashSeededRow,
  TRASH_EMPTY_ACTION,
  TRASH_RESTORE_ACTION,
} from "./trash-actions";
import {
  deletedWithOf,
  collectionsHoldingItem,
  labelFieldsOf,
  listItemOfRecord,
  listTrash,
  readTrashRecord,
  removeFromTrash,
  type CollectionNow,
  type DeletedWithEntry,
  type TrashListItem,
  type TrashPosition,
  type TrashRecord,
  type TrashSelection,
} from "./trash-records";
import { recordEmptied } from "./trash-removal-activity";

/** The two permissions the trash adds to every collection. */
const RESTORE_ACTION = TRASH_RESTORE_ACTION;
const EMPTY_ACTION = TRASH_EMPTY_ACTION;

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
  /**
   * The `nextBefore` the page before answered: this page holds the records
   * trashed before the one that page ended on, so a record trashed or removed
   * between the two pages neither repeats one nor skips one.
   */
  before?: string;
}

/** A page of the trash, as the service reads it. */
export interface TrashListPage {
  items: TrashListItem[];
  /** Every record the caller may see under the query, whichever page this is. */
  total: number;
  limit: number;
  /** Whether the query named a `before`: this is not the first page. */
  continued: boolean;
  /** The `before` that reads the next page; absent on the last. */
  nextBefore?: string;
}

/** A cursor as `trashCursorOf` writes it: the record's trash time and id. */
const TrashCursor = z.tuple([z.string().datetime(), z.string().min(1)]);

/**
 * The cursor naming where a page that ended on `item` stops: opaque to its
 * caller, who hands it back as `before`. It carries the record's place in the
 * list's order, not a count, so it stays right as the trash changes.
 */
function trashCursorOf(item: Pick<TrashListItem, "trashedAt" | "id">): string {
  return Buffer.from(
    JSON.stringify([item.trashedAt.toISOString(), item.id])
  ).toString("base64url");
}

/**
 * The place `cursor` names, parsed rather than trusted; one this list did
 * not write is refused naming `before`.
 */
function positionOfCursor(cursor: string): TrashPosition {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    decoded = undefined;
  }
  const parsed = TrashCursor.safeParse(decoded);
  if (!parsed.success) {
    throw NextlyError.validation({
      errors: [
        {
          path: "before",
          code: "invalid",
          message:
            "`before` takes the `nextBefore` a page of the trash answered.",
        },
      ],
    });
  }
  const [trashedAt, id] = parsed.data;
  return { trashedAt: new Date(trashedAt), id };
}

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

/**
 * Whether the caller may read deleted entries of a collection, asked as a
 * listing asks it, of each collection of what a deletion took: a restore and
 * its preview never name one the caller may not read, nor answer a value of
 * it. None for trusted code, which is shown everything.
 */
function deletedReadOf(caller: TrashCaller): {
  mayReadDeleted?: (slug: string) => Promise<boolean>;
} {
  const mayReadDeleted = mayReadDeletedOf(caller);
  return mayReadDeleted === undefined ? {} : { mayReadDeleted };
}

/** Who acts, as the history records them. */
/**
 * Who a release records a change by, for the restore's actor: a person or a
 * key by id, and the system for anything else (a plugin-defined person, the
 * system itself), as the releases' own events name no other kind.
 */
function releaseEventActorOfRequest(actor: RequestActor): ReleaseEventActor {
  if (actor.type === "user" && actor.id !== undefined) {
    return { kind: "person", userId: actor.id };
  }
  if (actor.type === "apiKey" && actor.id !== undefined) {
    return { kind: "apiKey", keyId: actor.id };
  }
  return SYSTEM_RELEASE_EVENT_ACTOR;
}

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
  const reader = deletedReaderOf(caller);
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

/**
 * The caller's standing on the trash's permission `action` on the
 * collection `slug`: held or lacking, or `another` where a permission of
 * that name is one the trash's own seeding did not make, which the trash
 * does not act on. Super-admin authority holds none on a collection closed to
 * it, as it may delete none of its entries. Trusted code holds every one.
 */
async function standingOn(
  caller: TrashCaller,
  action: string,
  slug: string
): Promise<"held" | "lacking" | "another"> {
  if (caller.overrideAccess === true) return "held";
  const closed = await superAdminRefusedOn(slug, {
    ...(caller.user === undefined ? {} : { userId: caller.user.id }),
    ...(caller.authenticatedScope === undefined
      ? {}
      : { scope: caller.authenticatedScope }),
  });
  if (closed) return "lacking";
  if (await heldByAnother(action, slug)) return "another";
  return (await callerHoldsPermission(
    permissionSlug(action, slug),
    deletedReaderOf(caller)
  ))
    ? "held"
    : "lacking";
}

/**
 * Whether the caller holds `action` on the collection `slug`, one they
 * named or one whose trash they see. A permission another holds fails the
 * collection closed, naming why.
 */
async function holds(
  caller: TrashCaller,
  action: string,
  slug: string
): Promise<boolean> {
  const standing = await standingOn(caller, action, slug);
  if (standing === "another") {
    throw NextlyError.trashPermissionHeldByAnother({
      permission: permissionSlug(action, slug),
      collection: slug,
    });
  }
  return standing === "held";
}

/**
 * Whether the caller holds `action` on `slug`, a collection of a group in
 * the trash they did not name: as `holds`, but a permission another holds
 * counts as not held, and is named in the log only, since the refusal must
 * not name a collection the caller may not be allowed to read.
 */
async function holdsForGroup(
  caller: TrashCaller,
  action: string,
  slug: string
): Promise<boolean> {
  const standing = await standingOn(caller, action, slug);
  if (standing === "another") {
    getNextlyLogger().warn({
      kind: "trash-group-permission-held-by-another",
      message:
        "A trash permission on a collection in a deleted group was not made by the trash, so the trash does not act on it, and the group is refused",
      permission: permissionSlug(action, slug),
      collection: slug,
    });
  }
  return standing === "held";
}

/**
 * The slugs those of `now` still there have now, each once per entry: a
 * collection gone since has none.
 */
function slugsOf(
  now: ReadonlyMap<DeletedWithEntry, CollectionNow | undefined>
): string[] {
  return [...now.values()].flatMap(collection =>
    collection === undefined ? [] : [collection.slug]
  );
}

/**
 * Whether the trash's permission `action` on `slug` is a row the trash's own
 * seeding did not make (`isTrashSeededRow`), such as one made by hand
 * through the permissions API or by a review workflow's step: the seeder
 * leaves such a row as it is, with its grants, and the trash does not take
 * it for its own. No row at all is not another's: the trash's own is then
 * simply not seeded yet, and nobody holds it.
 */
async function heldByAnother(action: string, slug: string): Promise<boolean> {
  const [row] = await adapter().select<{
    owner: unknown;
    permissionGroup: unknown;
  }>("permissions", {
    columns: ["owner", "permissionGroup"],
    where: {
      and: [
        { column: "action", op: "=", value: action },
        { column: "resource", op: "=", value: slug },
      ],
    },
    limit: 1,
  });
  return (
    row !== undefined &&
    !isTrashSeededRow({
      owner: typeof row.owner === "string" ? row.owner : null,
      group:
        typeof row.permissionGroup === "string" ? row.permissionGroup : null,
    })
  );
}

/** The entry service, whose reads and writes every entry's go through. */
function entryService(): CollectionEntryService {
  return getService("collectionsHandler").getEntryService();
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

/**
 * A page of the trash the caller may see, newest first, walked by cursor:
 * from the newest, or from the record before the one `before` names.
 */
export async function listTrashFor(
  caller: TrashCaller,
  query: TrashListQuery = {}
): Promise<TrashListPage> {
  await requireTrash();
  const limit = Math.min(
    Math.max(Math.trunc(query.limit ?? DEFAULT_PAGE_SIZE), 1),
    MAX_PAGE_SIZE
  );
  // Read before anything else: a cursor this list did not write is refused
  // whoever asks.
  const after =
    query.before === undefined ? undefined : positionOfCursor(query.before);
  const collections = await visibleCollections(caller, query.collection);
  // One record past the page, read to know whether another page follows.
  const { items: read, total } = await listTrash(
    adapter(),
    await ofCollectionsNow(caller, collections),
    { limit: limit + 1, offset: 0, ...(after === undefined ? {} : { after }) }
  );
  const items = read.slice(0, limit);
  const last = items.at(-1);
  return {
    items: await labelsAnswered(caller, items),
    total,
    limit,
    continued: after !== undefined,
    ...(read.length > limit && last !== undefined
      ? { nextBefore: trashCursorOf(last) }
      : {}),
  };
}

/**
 * The restored document as its event hands it on, by the rule every content
 * event follows: the document holds its field groups' values whole, so those
 * directly on the entry are followed too.
 */
async function restoredForListeners(
  collection: string,
  document: Record<string, unknown>
): Promise<ListenerEntry> {
  // Every stored field has a type, which the restore's own view leaves open.
  const typed = (fields: RestoreCollection["fields"] | undefined) =>
    fields as readonly NamedField[] | undefined;
  const fields = typed((await collectionOf(collection))?.fields);
  if (fields === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "restored-collection-unknown", collection },
    });
  }
  return entryForListeners(document, fields, async () => {
    const groups = await fieldGroups();
    return {
      fieldsOf: slug =>
        typed(groups.find(group => group.slug === slug)?.fields),
      direct: true,
    };
  });
}

/**
 * The in-process `collection.<slug>.created` event of a committed restore,
 * as a create announces one, so what reacted to the delete (a search index,
 * say) learns the entry is back. Its data is the document the restore wrote,
 * detached from its transaction, as a create announces its own: never a
 * later read, which a save since or a read hook could make another document.
 * Best-effort, as every collection event is: a failure is logged and never
 * reaches the restore's caller.
 */
async function announceRestored(
  collection: string,
  id: string,
  document: Record<string, unknown>,
  user: UserContext | undefined
): Promise<void> {
  try {
    getEventBus().emit(`collection.${collection}.created`, {
      collection,
      id,
      data: await restoredForListeners(collection, document),
      user: user === undefined ? null : structuredClone(user),
    });
  } catch (error) {
    // The restore has committed. Logged, so a plugin that heard nothing can
    // be explained: which entry, and the kind of failure.
    getNextlyLogger().warn({
      kind: "restore-event-not-sent",
      message:
        "An entry was restored from the trash, but its created event could not be sent, so no plugin was told",
      collection,
      id,
      error: error instanceof Error ? error.name : typeof error,
    });
  }
}

/** The text `column` holds in `table`'s rows matching `where`, where it has one. */
async function textsIn(
  table: string,
  where: WhereClause,
  column = "slug"
): Promise<string[]> {
  try {
    const rows = await adapter().select<Record<string, unknown>>(table, {
      where,
    });
    return rows
      .map(row => row[column])
      .filter(
        (text): text is string => typeof text === "string" && text !== ""
      );
  } catch {
    // A table this process does not hold has nothing to invalidate.
    return [];
  }
}

/**
 * What a restored entry is addressed by: its own row's slug, or, where the
 * slug is translated, each language's, and each language it has rows in (a
 * read cached for one language is tagged with it). A page cached under one of
 * them while the entry was gone (a "not found") is invalidated with them.
 */
async function addressOfRestored(
  tableName: string,
  id: string
): Promise<{ slug?: string; localizedSlugs?: string[]; locales: string[] }> {
  const [slug] = await textsIn(tableName, {
    and: [{ column: "id", op: "=", value: id }],
  });
  const languageRows = `${tableName}${STORAGE_FORMAT.companionSuffix}`;
  const ofEntry: WhereClause = {
    and: [{ column: COMPANION_PARENT_COLUMN, op: "=", value: id }],
  };
  const localizedSlugs = await textsIn(languageRows, ofEntry);
  const locales = [
    ...new Set(await textsIn(languageRows, ofEntry, COMPANION_LOCALE_COLUMN)),
  ];
  return {
    ...(slug === undefined ? {} : { slug }),
    ...(localizedSlugs.length === 0 ? {} : { localizedSlugs }),
    locales,
  };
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
  incoming: readonly KeptIncoming[],
  sources: SourceLookup
): Promise<void> {
  try {
    const intents = await referrerIntents(adapter(), incoming, {
      owners: entityTables,
      slugOf: source => sources.slugOf(source),
      revalidateOf: async entity =>
        entity.kind === "single"
          ? (
              await getService("singleRegistryService").getSingleBySlug(
                entity.slug
              )
            )?.revalidate
          : (
              await getService("collectionRegistryService").getCollectionBySlug(
                entity.slug
              )
            )?.revalidate,
      languageTableOf: async entity => {
        if (entity.kind !== "collection") return undefined;
        const record = await getService(
          "collectionRegistryService"
        ).getCollectionBySlug(entity.slug);
        const table = `${collectionTableName(record ?? {}, entity.slug)}${STORAGE_FORMAT.companionSuffix}`;
        return (await adapter().tableExists(table)) ? table : undefined;
      },
      tableExists: table => adapter().tableExists(table),
    });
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
  // Looked up inside each step: the service is made on first use, and a
  // failure to make it is a failed step, not a failed restore.
  const entries = () => getService("collectionsHandler").getEntryService();
  // Each step on its own: a failed invalidation never keeps the drain from
  // being offered the created event.
  await bestEffort(async () => {
    const record = await getService(
      "collectionRegistryService"
    ).getCollectionBySlug(collection);
    // None where the collection opted out of revalidation.
    const config = readRevalidateConfig(record ?? {});
    const { locales, ...address } = await addressOfRestored(
      collectionTableName(record ?? {}, collection),
      id
    );
    const fields = { id, ...address };
    // Its id and slugs, and each language's own tag.
    const intents = [
      buildEntryRevalidationIntent(collection, config, fields),
      ...locales.map(locale =>
        buildEntryRevalidationIntent(collection, config, { ...fields, locale })
      ),
    ].filter(intent => intent !== undefined);
    if (intents.length > 0) await entries().flushRevalidationIntents(intents);
  });
  await bestEffort(() =>
    entries().offerPostCommitTxMaintenance({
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

/**
 * Whether a label kept from a field of `collection` may be answered now,
 * asked of the collection's definition as it is now, its field groups
 * expanded, by the one test a kept value is answered by
 * (`keptValueAnswerable`).
 */
async function labelJudgeOf(
  collection: string
): Promise<(field: string) => boolean> {
  const record = await getService(
    "collectionRegistryService"
  ).getCollectionBySlug(collection);
  const fields = (record?.fields ?? []) as RestoreCollection["fields"];
  const groups = await fieldGroups();
  const expanded = await expandComponentFields(fields, slug =>
    Promise.resolve(groups.find(group => group.slug === slug)?.fields ?? null)
  );
  const sensitive = new Set(sensitiveFieldPaths(expanded));
  return field => keptValueAnswerable(collection, field, fields, sensitive);
}

/**
 * `items` as the caller is answered: a label is left out where the field it
 * came from may not be answered under the rules as they are now (a read rule
 * of its own, or hidden, since the delete). Trusted server code, which no
 * rule limits, is answered every label. Only a record whose collection now
 * holds such a field among the label's fields has the field it came from
 * read; one kept before it was recorded is judged by all of them.
 */
async function labelsAnswered(
  caller: TrashCaller,
  items: TrashListItem[]
): Promise<TrashListItem[]> {
  if (caller.overrideAccess === true) return items;
  const labelled = items.filter(item => item.label !== null);
  const judges = new Map<string, (field: string) => boolean>();
  for (const slug of new Set(labelled.map(item => item.scopeSlug))) {
    judges.set(slug, await labelJudgeOf(slug));
  }
  const answerable = (slug: string, field: string) =>
    judges.get(slug)?.(field) ?? false;
  const suspect = labelled.filter(item =>
    TRASH_LABEL_FIELDS.some(field => !answerable(item.scopeSlug, field))
  );
  if (suspect.length === 0) return items;
  const fieldOf = await labelFieldsOf(
    adapter(),
    suspect.map(item => item.id)
  );
  const withheld = new Set(
    suspect
      .filter(item => {
        const field = fieldOf.get(item.id);
        return field === undefined
          ? TRASH_LABEL_FIELDS.some(each => !answerable(item.scopeSlug, each))
          : !answerable(item.scopeSlug, field);
      })
      .map(item => item.id)
  );
  return items.map(item =>
    withheld.has(item.id) ? { ...item, label: null } : item
  );
}

/**
 * The registry record of the entity a kept reference came from, as its
 * registry holds it now. A collection or Single is found by the registry id
 * the reference kept, where it kept one: a rename since moves the slug and
 * keeps the id, and a collection made again under the slug has another id.
 * A field group, and a reference kept without an id, are found by slug.
 */
async function sourceRecordOf(
  source: IncomingSource
): Promise<
  { slug: string; fields?: RestoreCollection["fields"] | null } | undefined
> {
  if (source.kind === "collection") {
    const registry = getService("collectionRegistryService");
    return source.id === undefined
      ? ((await registry.getCollectionBySlug(source.slug)) ?? undefined)
      : (await registry.getAllCollections()).find(
          record => record.id === source.id
        );
  }
  if (source.kind === "single") {
    const registry = getService("singleRegistryService");
    return source.id === undefined
      ? ((await registry.getSingleBySlug(source.slug)) ?? undefined)
      : (await registry.getAllSingles()).find(
          record => record.id === source.id
        );
  }
  return (
    (await getService("fieldGroupRegistryService").getComponentBySlug(
      source.slug
    )) ?? undefined
  );
}

/**
 * The entities one restore's kept references came from, each looked up once
 * (`sourceRecordOf`): the restore reads their fields from the answer, and
 * the invalidation after it their slug as it is now, so the two always name
 * the same entity, a renamed one included.
 */
interface SourceLookup {
  /** The entity's fields as its registry holds them now; undefined where gone. */
  fieldsOf(
    source: IncomingSource
  ): Promise<RestoreCollection["fields"] | undefined>;
  /** The entity's slug now; the kept one where it is gone. */
  slugOf(source: IncomingSource): Promise<string>;
}

function sourceLookup(): SourceLookup {
  const found = new Map<string, ReturnType<typeof sourceRecordOf>>();
  const recordOf = (source: IncomingSource) => {
    const key = `${source.kind}\u0000${source.id ?? ""}\u0000${source.slug}`;
    const known = found.get(key) ?? sourceRecordOf(source);
    found.set(key, known);
    return known;
  };
  return {
    fieldsOf: async source => {
      const record = await recordOf(source);
      return record === undefined ? undefined : (record.fields ?? []);
    },
    slugOf: async source => (await recordOf(source))?.slug ?? source.slug,
  };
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
  const record =
    "trashId" in ref
      ? await recordByTrashId(caller, visible, ref.trashId)
      : await latestRecordOfItem(caller, visible, ref);
  if (record !== undefined) return record;
  throw NextlyError.notFound({
    logContext: { ref, reason: "trash-item-not-found" },
  });
}

/**
 * The trash record `trashId`, where it is one of `visible`'s collections and
 * was trashed by the collection its slug names now; undefined otherwise.
 * Trusted server code (`visible` undefined) sees every record.
 */
async function recordByTrashId(
  caller: TrashCaller,
  visible: readonly string[] | undefined,
  trashId: string
): Promise<TrashListItem | undefined> {
  const record = await readTrashRecord(adapter(), trashId);
  if (record === undefined) return undefined;
  // As a list shows it: the rows it keeps never reach a caller.
  const item = listItemOfRecord(record);
  if (visible === undefined) return item;
  if (!visible.includes(record.scopeSlug)) return undefined;
  if (caller.overrideAccess === true) return item;
  return (await keptByCollectionNow(record)) ? item : undefined;
}

/**
 * The latest trash record of the entry `ref` names, in `visible`'s
 * collections as they are now. An id trashed by two collections is refused
 * as ambiguous until the call names one.
 */
async function latestRecordOfItem(
  caller: TrashCaller,
  visible: readonly string[] | undefined,
  ref: { itemId: string }
): Promise<TrashListItem | undefined> {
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
  return items[0];
}

/**
 * What a restore's answer says, the same through every door: restored, or
 * the values taken since named, to be freed before restoring again, since a
 * restore takes no new value.
 */
export function restoreMessageOf(result: { restored: boolean }): string {
  return result.restored
    ? "Restored from the trash, as a draft where it had been published."
    : "A value this entry held is taken by another entry now: free it on the entry that holds it now, then restore again.";
}

/**
 * Refuses new values given to a restore, which it no longer takes: a value
 * the entry held that another entry holds now is answered as a conflict,
 * and the restore is asked again once the value is free. Said plainly
 * rather than passed over, so a caller written for new values learns they
 * were not written.
 */
export function refuseNewValues(values: unknown): void {
  if (values === undefined) return;
  const message =
    "A restore takes no new values. Free the value it names as taken (change it on the entry that holds it now), then restore again.";
  // Each field given is named; anything else is named as the whole.
  const fields =
    typeof values === "object" && values !== null && !Array.isArray(values)
      ? Object.keys(values)
      : [];
  throw NextlyError.validation({
    errors: (fields.length > 0 ? fields : [""]).map(field => ({
      path: field === "" ? "values" : `values.${field}`,
      code: "not_supported",
      message,
    })),
  });
}

/**
 * The trash record a restore of `ref` would bring back, refused as that
 * restore is: not found where the caller may not see it, ambiguous where two
 * collections trashed the id, and forbidden, naming `restore-<collection>`,
 * where they may not restore it. A restore and the answer to what one would
 * do (`describeRestoreFor`) both start here, so the two cannot disagree.
 */
async function restorableRecordFor(
  caller: TrashCaller,
  ref: TrashItemRef
): Promise<TrashListItem> {
  await requireTrash();
  const record = await recordFor(caller, ref);
  if (!(await holds(caller, RESTORE_ACTION, record.scopeSlug))) {
    throw NextlyError.forbidden({
      // The caller may read this deleted entry, so naming what they lack
      // tells them nothing they may not know.
      publicData: {
        reason: "no-permission",
        permission: permissionSlug(RESTORE_ACTION, record.scopeSlug),
      },
      logContext: {
        reason: "restore-not-granted",
        collection: record.scopeSlug,
      },
    });
  }
  await requireGroupRestorable(caller, record);
  return record;
}

/**
 * Refuses, before anything is written, a restore by a caller who may not
 * restore every collection of what the entry's delete took with it: one
 * restore brings the whole group back, so it needs `restore-<collection>` on
 * each (`holdsForGroup`, which names none of them). Each collection is
 * judged under its slug now, found by its registry id as the restore finds
 * it, so a rename since the delete is judged by the name it has; one gone
 * since is left to the restore, which refuses it. Trusted code is not asked.
 */
async function requireGroupRestorable(
  caller: TrashCaller,
  record: TrashListItem
): Promise<void> {
  if (caller.overrideAccess === true) return;
  const members =
    (await deletedWithOf(adapter(), [record.id])).get(record.id) ?? [];
  const now = await collectionsNowOf(members);
  await requireGroupGranted(
    "restore",
    slugsOf(now).filter(slug => slug !== record.scopeSlug),
    slug => holdsForGroup(caller, RESTORE_ACTION, slug),
    { collection: record.scopeSlug }
  );
}

/**
 * What a restore of `ref` would bring back, writing nothing: the record, as
 * a list shows it, or the refusal the restore would meet, from the same
 * checks in the same order: the caller's (`restorableRecordFor`), then every
 * one that does not depend on the write (`restorePreflight`). Whether a value
 * it held is taken since is found only by the restore itself, which names it
 * and writes nothing.
 */
export async function describeRestoreFor(
  caller: TrashCaller,
  ref: TrashItemRef
): Promise<TrashListItem> {
  const record = await restorableRecordFor(caller, ref);
  await restorePreflight(
    { adapter: adapter(), collectionOf, fieldGroups, ...deletedReadOf(caller) },
    record.id
  );
  const [answered] = await labelsAnswered(caller, [record]);
  return answered;
}

/**
 * Restore a trashed entry the caller may restore. Where a unique value it
 * held is taken, nothing is written and the conflicts are answered: restore
 * it again once the value is free.
 */
export async function restoreFor(
  caller: TrashCaller,
  ref: TrashItemRef
): Promise<RestoreEntryResult> {
  const record = await restorableRecordFor(caller, ref);
  // The record as kept, read before the restore removes it: whose other
  // entries' cached reads to invalidate once it commits.
  const kept = await readTrashRecord(adapter(), record.id);
  const actor = actorOf(caller);
  // Its write runs on the restore's transaction. After the commit its
  // `revalidateReleases` drops the shared memo of release transitions, which
  // it does with no revalidator wired; the restored entry's own pages are
  // flushed by `afterRestore`, and no other document's release changes.
  const releases = new ReleasesRepository(adapter());
  // Each entity holding a reference to the entry, looked up once for both
  // the restore and the invalidation after it.
  const sources = sourceLookup();
  // The entry as the write events carry it, read back on the restore's
  // transaction: what its created events and its answer carry.
  const readDocument = await entryService().eventDocumentReader(
    record.scopeSlug
  );
  // Where a plugin keeps a record of who holds each public address, the
  // restore re-claims what the entry and each entry put back with it hold.
  const addressDeps = await restoreAddressDeps(await restoreAddressWork(), {
    trashId: record.id,
    slug: record.scopeSlug,
    reader: readDocument,
    deletedWith: kept?.stored.deletedWith ?? [],
    readerOf: slug => entryService().eventDocumentReader(slug),
  });
  const { result, document, members } = await restoreTrashedEntry(
    {
      ...addressDeps,
      adapter: adapter(),
      collectionOf,
      fieldGroups,
      entityFieldsOf: source => sources.fieldsOf(source),
      ...deletedReadOf(caller),
      // Each release changed records it as the person, or key, who restored.
      withdrawFromReleases: (tx, entry) =>
        releases.withdrawFromOpenReleasesOn(
          tx,
          {
            scopeKind: "collection",
            scopeSlug: entry.collection,
            entryId: entry.id,
          },
          releaseEventActorOfRequest(actor)
        ),
      eventDocument: readDocument,
    },
    {
      trashId: record.id,
      actor,
      actorName: caller.user?.name ?? null,
    }
  ).catch(async (error: unknown) => {
    // An address another page took meanwhile, named as far as the caller
    // may be told, now that the restore has rolled back.
    throw await restoreRefusalFor(error, caller, record.id);
  });
  if (result.restored) {
    // The restore has committed: what follows is best-effort, and a failure
    // of it never turns a committed restore into an error its caller could
    // not retry.
    await afterRestore(result.collection, result.id);
    // The releases it was taken out of read their members afresh.
    const changed = result.notPutBack?.releases ?? [];
    if (changed.length > 0) {
      await bestEffort(() =>
        releases.revalidateReleases(changed.map(release => release.releaseId))
      );
    }
    if (document !== undefined) {
      await announceRestored(
        result.collection,
        result.id,
        document,
        caller.user
      );
    }
    // And each entry the deletion took with it, back with it: its own pages,
    // and the entries whose references to it were put back.
    for (const member of members ?? []) {
      await afterRestore(member.collection, member.id);
    }
    await invalidateTouchedSources(
      [
        ...(kept?.stored.incoming ?? []),
        ...(members ?? []).flatMap(member => member.incoming),
      ],
      sources
    );
  }
  return answeredTo(caller, result);
}

/**
 * A restore's answer as `caller` may see it: the releases it took the entry
 * and what was deleted with it out of are named only to a caller who may read
 * releases, by the releases service's own decision. Their ids are read in
 * full before this, to revalidate them.
 */
async function answeredTo(
  caller: TrashCaller,
  result: RestoreEntryResult
): Promise<RestoreEntryResult> {
  if (!result.restored || result.notPutBack === undefined) return result;
  if (result.notPutBack.releases.length === 0) return result;
  if (await callerMayReadReleases(caller)) return result;
  const notPutBack = { ...result.notPutBack, releases: [] };
  const { notPutBack: _all, ...rest } = result;
  return notPutBack.links > 0 || notPutBack.relationsCleared.length > 0
    ? { ...rest, notPutBack }
    : rest;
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
 *
 * Each entry removed, and each entry its deletion took with it, is recorded
 * in the activity log as a delete by the caller, in the transaction that
 * removed it (`recordEmptied`), so a refused emptying, or one that removed
 * nothing, records nothing. Each entry a removed record's deletion took has
 * its history ended there too, as the caller's (`endMemberLives`).
 */
export async function emptyTrashFor(
  caller: TrashCaller,
  query: EmptyTrashQuery = {}
): Promise<TrashListItem[]> {
  const plan = await emptyPlanFor(caller, query);
  const actor = actorOf(caller);
  const removed = await removeFromTrash(adapter(), plan.selection, {
    record: async (tx, batch) => {
      await recordEmptied(
        tx,
        batch,
        actor,
        plan.deletedWith,
        plan.collectionsNow
      );
      // Each entry a removed record's deletion took goes for good with it
      // now: its history ends here, as the emptying's, on this transaction.
      await endMemberLives(tx, adapter(), batch, plan, {
        actor,
        personName: caller.user?.name ?? null,
      });
    },
  });
  // The removal has committed: a failure judging the labels never turns it
  // into an error its caller could not retry. Each label it could not judge
  // is left out instead.
  try {
    return await labelsAnswered(caller, removed);
  } catch {
    return removed.map(item => ({ ...item, label: null }));
  }
}

/** An emptying, as it was judged before anything is removed. */
interface EmptyPlan {
  /** Exactly the records judged, by id: the emptying removes no other. */
  selection: TrashSelection;
  /** Those records, newest first. */
  records: TrashListItem[];
  /** What each record's deletion took with it, by record id. */
  deletedWith: Map<string, DeletedWithEntry[]>;
  /** The collection each of those entries is in now; none where it is gone. */
  collectionsNow: ReadonlyMap<DeletedWithEntry, CollectionNow | undefined>;
}

/**
 * The records an emptying of `query` takes, refused as that emptying is: an
 * emptying and the answer to what one would remove (`describeEmptyFor`) both
 * start here, so the two cannot disagree.
 *
 * Each record goes for good with the entries its deletion took, so the
 * emptying needs `empty-<collection>` on each of their collections too
 * (`holdsForGroup`, which names none of them): refused whole, before
 * anything is removed, where one is not held. A collection gone since is
 * not asked: its entries cannot be restored, so removing them loses nothing
 * a restore could bring back. The records are then removed by the ids
 * judged, so one trashed meanwhile, its group not judged, stays.
 */
async function emptyPlanFor(
  caller: TrashCaller,
  query: EmptyTrashQuery
): Promise<EmptyPlan> {
  await requireTrash();
  const collections = await collectionsToEmpty(caller, query.collection);
  const records = await recordsOf({
    ...(await ofCollectionsNow(caller, collections)),
    ...(query.ids === undefined ? {} : { ids: query.ids }),
  });
  const ids = records.map(record => record.id);
  const deletedWith = await deletedWithOf(adapter(), ids);
  // Each entry taken, under the slug its collection has now: asked under it,
  // and recorded under it when the emptying removes it.
  const now = await collectionsNowOf([...deletedWith.values()].flat());
  if (caller.overrideAccess !== true) {
    // Those it empties as named were asked already (`collectionsToEmpty`).
    const asked = new Set(collections);
    await requireGroupGranted(
      "empty",
      slugsOf(now).filter(slug => !asked.has(slug)),
      slug => holdsForGroup(caller, EMPTY_ACTION, slug),
      { collection: query.collection ?? null, records: ids.length }
    );
  }
  return { selection: { ids }, records, deletedWith, collectionsNow: now };
}

/** The most records one read of `recordsOf` takes. */
const RECORDS_PAGE = 100;

/**
 * Every record `selection` takes, newest first, then by id, as the list
 * orders them. A selection naming more ids than one statement binds
 * (`ID_CHUNK`) is read in parts of that many, each in its own pages, as the
 * removal itself goes, so no read passes a driver's limit on bound values.
 */
async function recordsOf(selection: TrashSelection): Promise<TrashListItem[]> {
  const { ids } = selection;
  if (ids === undefined || ids.length <= ID_CHUNK) {
    return recordsPaged(selection);
  }
  const records: TrashListItem[] = [];
  for (const part of idChunks([...new Set(ids)])) {
    records.push(...(await recordsPaged({ ...selection, ids: part })));
  }
  return records.sort(
    (a, b) =>
      b.trashedAt.getTime() - a.trashedAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * Every record `selection` takes, newest first, page after page by the
 * list's own order, so no record is read twice.
 */
async function recordsPaged(
  selection: TrashSelection
): Promise<TrashListItem[]> {
  const records: TrashListItem[] = [];
  for (let after: TrashPosition | undefined; ; ) {
    const { items } = await listTrash(adapter(), selection, {
      limit: RECORDS_PAGE,
      offset: 0,
      ...(after === undefined ? {} : { after }),
    });
    records.push(...items);
    const last = items.at(-1);
    if (items.length < RECORDS_PAGE || last === undefined) return records;
    after = { trashedAt: last.trashedAt, id: last.id };
  }
}

/**
 * What an emptying of `query` would remove for good, newest first, removing
 * nothing: exactly the records it takes, or the refusal it would meet. Each
 * says how many entries its deletion took, which go with it, so a person is
 * told before they empty: counted only in collections whose deleted entries
 * they may read, as a listing shows them, with `deletedWithMore` where there
 * are others besides.
 */
export async function describeEmptyFor(
  caller: TrashCaller,
  query: EmptyTrashQuery = {}
): Promise<TrashListItem[]> {
  const plan = await emptyPlanFor(caller, query);
  const shown = await deletedWithShown(caller, plan.deletedWith);
  return labelsAnswered(
    caller,
    plan.records.map(record => ({ ...record, ...shown.get(record.id) }))
  );
}

/**
 * How much of what each record's deletion took the caller is told of, by
 * record id: how many entries in collections whose deleted entries they may
 * read (`mayReadDeletedDocument`, asked once per collection), and whether
 * there are others besides, in collections they may not read or gone since.
 */
async function deletedWithShown(
  caller: TrashCaller,
  deletedWith: ReadonlyMap<string, readonly DeletedWithEntry[]>
): Promise<
  Map<string, Pick<TrashListItem, "deletedWith" | "deletedWithMore">>
> {
  const now = await collectionsNowOf([...deletedWith.values()].flat());
  const readable = new Map<string, boolean>();
  const ask = mayReadDeletedOf(caller);
  const mayRead = async (slug: string | undefined): Promise<boolean> => {
    // Trusted code is told of every entry, one of a collection gone since
    // too.
    if (ask === undefined) return true;
    if (slug === undefined) return false;
    if (!readable.has(slug)) readable.set(slug, await ask(slug));
    return readable.get(slug) === true;
  };
  const shown = new Map<
    string,
    Pick<TrashListItem, "deletedWith" | "deletedWithMore">
  >();
  for (const [id, members] of deletedWith) {
    let count = 0;
    for (const member of members) {
      if (await mayRead(now.get(member)?.slug)) count += 1;
    }
    shown.set(id, {
      ...(count > 0 ? { deletedWith: count } : {}),
      ...(count < members.length ? { deletedWithMore: true as const } : {}),
    });
  }
  return shown;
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
    // With no collection named, one the trash does not act on (its
    // permission another's) is left alone, as one the caller may not empty
    // is; named, it is refused, naming why (`holds`).
    if (named === undefined && (await heldByAnother(EMPTY_ACTION, slug))) {
      continue;
    }
    if (await holds(caller, EMPTY_ACTION, slug)) allowed.push(slug);
  }
  if (named === undefined || allowed.length > 0) return allowed;
  if (visible.length === 0) {
    throw NextlyError.notFound({
      logContext: { collection: named, reason: "trash-item-not-found" },
    });
  }
  throw NextlyError.forbidden({
    // The caller may see this collection's trash, so naming what they lack
    // tells them nothing they may not know.
    publicData: {
      reason: "no-permission",
      permission: permissionSlug(EMPTY_ACTION, named),
    },
    logContext: { reason: "empty-not-granted", collection: named },
  });
}
