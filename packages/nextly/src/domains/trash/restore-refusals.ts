/**
 * The refusals a restore makes before it writes anything, for kept rows the
 * entry's collection could not take back as they were: field-group rows kept
 * under a field changed since the delete, and a published entry with
 * unpublished edits. Each is asked of the restored entry and of every entry
 * the deletion took with it, by the restore and its preview alike, and an
 * entry the caller may not read the collection of is refused without naming
 * it, its fields or its field groups.
 *
 * @module domains/trash/restore-refusals
 */
import { NextlyError } from "../../errors";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import type { KeptRow, TrashedEntry } from "../../schemas/trash";
import {
  extractFieldGroupReferences,
  fieldGroupSlugList,
  isFieldGroupFieldType,
} from "../field-groups/storage/field-group-field-type";

import { keptColumn, keptRowsOf, textOf } from "./kept-values";
import { TRASH_KEEP_DAYS } from "./move-to-trash";
import type {
  RestoreCollection,
  RestoreField,
  RestoreFieldGroup,
} from "./restore-types";
import type { TrashRecord } from "./trash-records";

/** The status a published entry's kept rows hold. */
export const PUBLISHED = "published";

/**
 * The field groups one field holds: its group, or a dynamic zone's groups.
 * A field definition may name them in more than one spelling, so they are
 * read where every other reader of a definition reads them.
 */
function groupSlugsOf(field: object): Set<string> {
  return new Set(
    isFieldGroupFieldType((field as { type?: unknown }).type)
      ? fieldGroupSlugList(field)
      : []
  );
}

/** The field groups a field holds, and whether it holds one row of them. */
interface GroupSlot {
  slugs: Set<string>;
  /**
   * Neither repeatable nor holding several kinds of group: a read of the
   * slot shows one row per parent, as the field-group reads decide it.
   */
  single: boolean;
}

/**
 * The field groups each field in `fields` holds, by field name, inside
 * unnamed containers too; a field that holds no group holds none.
 */
function groupsHeldIn(fields: readonly RestoreField[]): Map<string, GroupSlot> {
  const held = new Map<string, GroupSlot>();
  const walk = (list: readonly unknown[]) => {
    for (const field of list) {
      if (typeof field !== "object" || field === null) continue;
      const {
        name,
        fields: nested,
        repeatable,
      } = field as {
        name?: unknown;
        fields?: unknown;
        repeatable?: unknown;
      };
      if (typeof name === "string") {
        held.set(name, {
          slugs: groupSlugsOf(field),
          single:
            repeatable !== true &&
            extractFieldGroupReferences(field).many === undefined,
        });
      }
      if (Array.isArray(nested)) walk(nested);
    }
  };
  walk(fields);
  return held;
}

/** How long a refused entry can still be restored, for a refusal to end on. */
const LEAVES_THE_TRASH = `It stays in the trash, and is removed for good ${TRASH_KEEP_DAYS} days after the delete.`;

/**
 * Whose rows a refusal is about: the restored entry's own, or an
 * entry the deletion took with it, `named` where the caller may read its
 * collection ({@link membersUnread}).
 */
export interface RestoreRefusal {
  trashId: string;
  member?: { collection: string; id: string; named: boolean };
}

/**
 * The refusal of rows kept under a field that changed since the delete. An
 * entry the caller may not read the collection of is refused in general
 * words: its collection, field and field group go to the log only, as every
 * other refusal of a restore keeps them.
 */
function fieldsChangedError(
  refused: RestoreRefusal,
  told: (who: string) => string,
  at: { table: string; field: string; slug?: string }
): NextlyError {
  const { member } = refused;
  const who =
    member === undefined
      ? "This entry"
      : `An entry of "${member.collection}" deleted together with this one`;
  return NextlyError.conflict({
    message:
      member?.named === false
        ? `An entry deleted together with this one kept values under a field that was changed after the delete. Nothing was restored. ${LEAVES_THE_TRASH}`
        : told(who),
    logContext: {
      trashId: refused.trashId,
      table: at.table,
      field: at.field,
      ...(at.slug === undefined ? {} : { fieldGroup: at.slug }),
      ...(member === undefined
        ? {}
        : { member: member.id, memberCollection: member.collection }),
      reason: "restore-fields-changed",
    },
  });
}

/**
 * Counts a kept row of a field group in a slot that holds one row: a second
 * under the same parent, field and language (kept while the slot held a
 * list) is refused, since a read of the slot would show one of them and the
 * other would be lost once the trash record is gone.
 */
function countInSingleSlot(
  counted: Map<string, number>,
  row: KeptRow,
  slot: { parent: string; field: string; table: string },
  refused: RestoreRefusal
): void {
  const key = [
    slot.parent,
    textOf(keptColumn(row, "_parent_id")),
    slot.field,
    textOf(keptColumn(row, "_locale")),
  ].join("\u0000");
  const seen = (counted.get(key) ?? 0) + 1;
  counted.set(key, seen);
  if (seen < 2) return;
  throw fieldsChangedError(
    refused,
    who =>
      `${who} kept a list in its field "${slot.field}", which holds only one field group now: the field was changed after the delete. Nothing was restored. Let the field hold a list again, then restore the entry. ${LEAVES_THE_TRASH}`,
    slot
  );
}

/**
 * Refuses, writing nothing, a restore whose field-group rows were written
 * under a field their parent no longer has holding that group: one renamed,
 * removed, or turned into another kind of field or another group since the
 * delete. Put back, such a row would sit where nothing reads it, and the
 * entry would come back without that group's values. The entry stays in the
 * trash; a later change follows the rename.
 */
export function refuseGroupRowsPlacedElsewhere(
  record: TrashRecord,
  collection: RestoreCollection,
  groups: readonly RestoreFieldGroup[],
  refused: RestoreRefusal
): void {
  const fieldsOf = new Map<string, readonly RestoreField[]>(
    groups.map(group => [group.tableName, group.fields])
  );
  fieldsOf.set(collection.tableName, collection.fields);
  const slugOf = new Map(groups.map(group => [group.tableName, group.slug]));
  // Each parent's slots, read once, however many rows it holds.
  const held = new Map<string, Map<string, GroupSlot>>();
  const slotsOf = (parent: string) => {
    const fields = fieldsOf.get(parent);
    if (fields !== undefined && !held.has(parent)) {
      held.set(parent, groupsHeldIn(fields));
    }
    return held.get(parent);
  };
  const counted = new Map<string, number>();
  for (const kept of record.stored.tables) {
    const slug = slugOf.get(kept.table);
    if (slug === undefined) continue;
    for (const row of kept.rows) {
      const parent = textOf(keptColumn(row, "_parent_table"));
      const field = textOf(keptColumn(row, "_parent_field"));
      const slot = slotsOf(parent)?.get(field);
      const at = { parent, field, table: kept.table };
      refuseRowNotHeld(slot, slug, at, refused);
      if (slot?.single === true) countInSingleSlot(counted, row, at, refused);
    }
  }
}

/**
 * Refuses a kept field-group row whose slot no longer holds its group: the
 * field renamed, removed, or made another kind of field or group since.
 */
function refuseRowNotHeld(
  slot: GroupSlot | undefined,
  slug: string,
  at: { field: string; table: string },
  refused: RestoreRefusal
): void {
  if (slot?.slugs.has(slug) === true) return;
  throw fieldsChangedError(
    refused,
    who =>
      `${who} kept the field group "${slug}" in its field "${at.field}", which doesn't hold that group now: the field was renamed, removed or changed after the delete. Nothing was restored. Declare "${at.field}" with that field group again, then restore the entry. ${LEAVES_THE_TRASH}`,
    { ...at, slug }
  );
}

/**
 * Refuses, writing nothing, the restore of an entry that was published, in
 * itself or in a language, and held unpublished edits (a working draft):
 * coming back as a draft, its pending edits would have to be folded into
 * the restored row as an unpublish folds them, which a restore does not do
 * yet. Putting the draft back beside a draft row would let a later publish
 * promote the old edits over newer ones. The entry stays in the trash as it
 * was.
 */
export function refusePublishedWithPendingEdits(
  stored: Pick<TrashedEntry, "tables">,
  collection: RestoreCollection,
  pending: boolean,
  refused: RestoreRefusal
): void {
  if (!collection.lifecycle || !pending) return;
  const companion = `${collection.tableName}${STORAGE_FORMAT.companionSuffix}`;
  const published =
    keptRowsOf(stored, collection.tableName)
      .slice(0, 1)
      .some(row => keptColumn(row, "status") === PUBLISHED) ||
    keptRowsOf(stored, companion).some(
      row => keptColumn(row, "_status") === PUBLISHED
    );
  if (!published) return;
  const { member } = refused;
  throw NextlyError.conflict({
    message:
      member === undefined
        ? "This entry was published and has unpublished edits. Restoring it is not available yet; it stays in the trash."
        : `An entry ${member.named ? `of "${member.collection}" ` : ""}deleted together with this one was published and has unpublished edits. Restoring them is not available yet; they stay in the trash.`,
    logContext: {
      trashId: refused.trashId,
      ...(member === undefined
        ? {}
        : { member: member.id, memberCollection: member.collection }),
      reason: "published-with-pending-edits",
    },
  });
}
