/**
 * An entry's pick of an alternate template, kept in step with every delete:
 * picking, and what deleting an entry, an alternate or a default does to
 * picks, each in the write's own transaction, by every path a delete takes
 * (the admin, REST, the Direct API, a bulk delete).
 *
 * - **Deleting an entry** deletes its pick, so no pick is left naming an
 *   entry that is gone.
 * - **Deleting an alternate** deletes every pick naming it, so those entries
 *   fall back to the collection's default.
 * - **Deleting a default** is refused while the collection has an alternate:
 *   the default is what every entry that picks nothing is drawn with, and an
 *   alternate is an alternate to it. Deleting the collection itself deletes
 *   its alternates first (`collection-delete`).
 *
 * A pick written while either is deleted is not lost or left behind: the
 * pick's write holds the entry's row and the alternate's row for share on its
 * own transaction ({@link writePick}), which a delete locks for update
 * before it removes the row. So the pick committed first and the delete's
 * walk finds it, or the pick waits and is refused, the row gone.
 *
 * @experimental Settles when collection templates ship.
 * @module templates/template-picks
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";

import { entryDesignKey } from "../collections/templates";
import { asOverwrite } from "../document-version";

import { isAlternate } from "./entry-designs";
import {
  PICK_ENTRY_COLLECTION_FIELD,
  PICK_ENTRY_FIELD,
  PICK_ENTRY_ID_FIELD,
  PICK_TEMPLATE_FIELD,
} from "./template-picks-contract";
import {
  TEMPLATE_ALTERNATE_OF_FIELD,
  TEMPLATE_COLLECTION_FIELD,
} from "./template-preview-contract";

/** How many picks one read of a walk takes. */
const PAGE = 100;

/** List options, as the services take them. */
interface ListOptions {
  where: Record<string, unknown>;
  pagination: { limit: number };
  depth: number;
}

/** The reads and writes picks are kept with, all on one transaction. */
export interface PickServices<Tx> {
  /** The RESOLVED picks slug: a host may rename it. */
  readonly picks: string;
  /** The RESOLVED templates slug. */
  readonly templates: string;
  /** Rows of the plugin's own `slug` matching `options`, read on `tx` for update. */
  listForUpdate(
    tx: Tx,
    slug: string,
    options: ListOptions
  ): Promise<{ data: readonly unknown[] }>;
  /** Rows of the plugin's own `slug` matching `options`, read on `tx` with a shared lock. */
  list(
    tx: Tx,
    slug: string,
    options: ListOptions
  ): Promise<{ data: readonly unknown[] }>;
  create(tx: Tx, data: Record<string, unknown>): Promise<unknown>;
  update(tx: Tx, id: string, data: Record<string, unknown>): Promise<unknown>;
  /**
   * Delete pick `id`; `cascade` marks a delete a cascade makes (see
   * `PICK_CASCADE_CONTEXT`).
   */
  delete(tx: Tx, id: string, cascade?: boolean): Promise<unknown>;
  /**
   * Hold the row `id` of `collection` for share until `tx` ends, answering
   * whether it exists: a delete locks it for update before removing it.
   */
  hold(tx: Tx, collection: string, id: string): Promise<boolean>;
}

/** A listed row's id as text, or undefined. */
function idOf(row: unknown): string | undefined {
  const id = (row as { id?: unknown } | null)?.id;
  return typeof id === "string" || typeof id === "number"
    ? String(id)
    : undefined;
}

/** A row as a record, or null. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/** The where clause finding the pick of the entry keyed `key`. */
function pickOfEntryWhere(key: string): Record<string, unknown> {
  return { [PICK_ENTRY_FIELD]: { equals: key } };
}

/** The where clause finding the picks naming the alternate `id`. */
function picksOfTemplateWhere(id: string): Record<string, unknown> {
  return { [PICK_TEMPLATE_FIELD]: { equals: id } };
}

/** What a pick's write asks for: an entry, and the alternate, or null for the default. */
export interface PickWrite {
  readonly collection: string;
  readonly entry: string;
  /** The alternate picked, by id; null picks the default, which is no row. */
  readonly template: string | null;
}

/**
 * Record, in `tx`, the template the entry picked: the row naming the
 * alternate, or no row for the default. The entry's row is held first and
 * the alternate's after, each for share, so a delete of either takes turns
 * with the pick (see the module's note); an entry or an alternate gone by
 * then refuses the pick as not found. Whether the alternate is one of the
 * entry's collection's is the caller's to have asked; it is asked again
 * here, on the row as held.
 */
export async function writePick<Tx>(
  services: PickServices<Tx>,
  tx: Tx,
  pick: PickWrite
): Promise<void> {
  if (!(await services.hold(tx, pick.collection, pick.entry))) {
    throw NextlyError.notFound({
      logContext: { reason: "template-pick-missing-entry" },
    });
  }
  if (pick.template !== null) {
    await holdAlternateOf(services, tx, pick.collection, pick.template);
  }
  const key = entryDesignKey(pick.collection, pick.entry);
  const found = await services.listForUpdate(tx, services.picks, {
    where: pickOfEntryWhere(key),
    pagination: { limit: 1 },
    depth: 0,
  });
  const held = found.data.find(
    row => recordOf(row)?.[PICK_ENTRY_FIELD] === key
  );
  const heldId = held === undefined ? undefined : idOf(held);
  if (pick.template === null) {
    if (heldId !== undefined) await services.delete(tx, heldId);
    return;
  }
  if (heldId !== undefined) {
    // Overwrites what is stored: a pick has no versions to be stale against.
    await services.update(
      tx,
      heldId,
      asOverwrite({ [PICK_TEMPLATE_FIELD]: pick.template })
    );
    return;
  }
  await services.create(tx, {
    [PICK_ENTRY_FIELD]: key,
    [PICK_ENTRY_COLLECTION_FIELD]: pick.collection,
    [PICK_ENTRY_ID_FIELD]: pick.entry,
    [PICK_TEMPLATE_FIELD]: pick.template,
  });
}

/**
 * Hold alternate `id` for share on `tx`, and refuse unless it is there and
 * is an alternate of `collection`: the default is picked as no row, and an
 * own design or another collection's template is no template the entry may
 * pick.
 */
async function holdAlternateOf<Tx>(
  services: PickServices<Tx>,
  tx: Tx,
  collection: string,
  id: string
): Promise<void> {
  const found = (await services.hold(tx, services.templates, id))
    ? await services.list(tx, services.templates, {
        where: { id: { equals: id } },
        pagination: { limit: 1 },
        depth: 0,
      })
    : { data: [] };
  const row = recordOf(found.data[0]);
  if (row === null || row[TEMPLATE_ALTERNATE_OF_FIELD] !== collection) {
    throw notAnAlternate(collection);
  }
}

/** The refusal of a pick naming no alternate of the entry's collection. */
export function notAnAlternate(collection: string): NextlyError {
  return NextlyError.validation({
    errors: [
      {
        path: "template",
        code: "NOT_AN_ALTERNATE",
        message: `That is not one of the templates of "${collection}". Pick one of its templates, or its default.`,
      },
    ],
    logContext: { reason: "template-pick-not-an-alternate" },
  });
}

/** The slice of an in-transaction write the cascade reads. */
interface DeletedWrite<Tx> {
  readonly collection: string;
  readonly operation: "create" | "update" | "delete";
  readonly id: string;
  readonly transaction: Tx;
  /** For a delete, the document as it was just before it was removed. */
  readonly data?: unknown;
}

/** Where the cascade is registered: core's in-transaction phase. */
interface InTransactionHooks<Tx> {
  onInTransaction(
    collection: string,
    handler: (write: DeletedWrite<Tx>) => Promise<void>
  ): void;
}

/** What the cascade needs beside the services. */
export interface PickCascadeSetup<Tx> {
  readonly services: PickServices<Tx>;
  /** The page builder's own collections, whose entries pick no template. */
  readonly ownCollections: () => ReadonlySet<string>;
  /**
   * Bring the entries `ids` of `collection`, whose picks a deleted
   * alternate took with it, to what they hold now that the default draws
   * them, all together on `tx`.
   */
  readonly settleEntries: (
    tx: Tx,
    collection: string,
    ids: readonly string[]
  ) => Promise<void>;
}

/** Register the picks' cascade on every collection's deletes. */
export function registerTemplatePickCascade<Tx>(
  hooks: InTransactionHooks<Tx>,
  setup: PickCascadeSetup<Tx>
): void {
  hooks.onInTransaction("*", write => keepPicksInStep(write, setup));
}

/** What one delete takes from the picks, as the module's note lists. */
export async function keepPicksInStep<Tx>(
  write: DeletedWrite<Tx>,
  setup: PickCascadeSetup<Tx>
): Promise<void> {
  if (write.operation !== "delete") return;
  const { services } = setup;
  if (write.collection === services.picks) return;
  if (write.collection === services.templates) {
    const removed = recordOf(write.data) ?? {};
    if (isAlternate(removed)) {
      const repicked = await deleteEvery(
        services,
        write.transaction,
        picksOfTemplateWhere(write.id)
      );
      const collection = removed[TEMPLATE_ALTERNATE_OF_FIELD];
      if (typeof collection === "string" && repicked.length > 0) {
        await setup.settleEntries(write.transaction, collection, repicked);
      }
      return;
    }
    const collection = removed[TEMPLATE_COLLECTION_FIELD];
    if (typeof collection === "string" && collection !== "") {
      await refuseWhileAlternates(services, write.transaction, collection);
    }
    return;
  }
  // A page, a template or any other of the plugin's own documents picks no
  // template.
  if (setup.ownCollections().has(write.collection)) return;
  await deleteEvery(
    services,
    write.transaction,
    pickOfEntryWhere(entryDesignKey(write.collection, write.id))
  );
}

/**
 * Refuse deleting `collection`'s default while an alternate of it remains,
 * reading the alternates on the delete's transaction with a shared lock, so
 * one made meanwhile is seen or waits.
 */
async function refuseWhileAlternates<Tx>(
  services: PickServices<Tx>,
  tx: Tx,
  collection: string
): Promise<void> {
  const found = await services.list(tx, services.templates, {
    where: { [TEMPLATE_ALTERNATE_OF_FIELD]: { equals: collection } },
    pagination: { limit: 1 },
    depth: 0,
  });
  if (found.data.length > 0) throw defaultWithAlternates();
}

/** The refusal of deleting a default while its collection has alternates. */
export function defaultWithAlternates(): NextlyError {
  return NextlyError.conflict({
    reason: "state",
    message:
      "This is the collection's default template, and the collection has other templates. Delete those first: every entry that picks none is drawn with the default.",
    logContext: { reason: "default-template-with-alternates" },
  });
}

/**
 * Delete every pick matching `where` on `tx`, as a cascade (see
 * `PICK_CASCADE_CONTEXT`), the first page again after each is deleted, as
 * what was deleted is gone from the transaction's own reads. Answers the
 * ids of the entries whose picks went.
 */
async function deleteEvery<Tx>(
  services: PickServices<Tx>,
  tx: Tx,
  where: Record<string, unknown>
): Promise<string[]> {
  const entries: string[] = [];
  for (;;) {
    const found = await services.listForUpdate(tx, services.picks, {
      where,
      pagination: { limit: PAGE },
      depth: 0,
    });
    let deleted = 0;
    for (const row of found.data) {
      const id = idOf(row);
      if (id === undefined) continue;
      await services.delete(tx, id, true);
      deleted += 1;
      const entry = recordOf(row)?.[PICK_ENTRY_ID_FIELD];
      if (typeof entry === "string") entries.push(entry);
    }
    if (found.data.length < PAGE || deleted === 0) return entries;
  }
}
