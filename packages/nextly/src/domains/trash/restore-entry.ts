/**
 * Bring a trashed entry back as it was: its rows are put back in their
 * tables with the same ids, in every language, with its field-group rows,
 * its links, and the records about it the delete removed. Its version
 * history never left. Where it had been published it comes back as a draft,
 * so nothing reaches the public site until a person publishes it again.
 *
 * Where a unique value it held (its slug, most often) has been taken by
 * another entry since, nothing is written: the restore answers which values
 * conflict, and is asked again once they are free.
 *
 * @module domains/trash/restore-entry
 */
import type {
  SqlParam,
  SupportedDialect,
  TransactionContext,
  WhereClause,
} from "@nextlyhq/adapter-drizzle/types";

import { toDbError } from "../../database/errors";
import { missingSchemaObject } from "../../database/missing-column";
import { NextlyError } from "../../errors";
import { WHOLE_DOCUMENT, withWriteParts } from "../../hooks/hook-language";
import { DASHBOARD_PINS_TABLE } from "../../schemas/dashboard-pins/table-name";
import { MEDIA_USAGE_TABLE } from "../../schemas/media-usage/table-name";
import { STORAGE_FORMAT } from "../../schemas/storage-format";
import {
  TRASH_TABLE,
  type KeptIncoming,
  type KeptRow,
  type TrashedEntry,
} from "../../schemas/trash";
import { VERSION_VIEWS_TABLE } from "../../schemas/version-views";
import { VERSIONS_TABLE } from "../../schemas/versions/types";
import { toCamelCase, toSnakeCase } from "../../shared/lib/case-conversion";
import { reopenEndedLife } from "../content-events/reopen-life";
import { recordWriteEvent } from "../content-events/write-event";
import {
  SLUG_COLUMNS,
  type SlugDerivedColumns,
} from "../entity-rename/slug-columns";
import {
  extractFieldGroupReferences,
  fieldGroupSlugList,
  isFieldGroupFieldType,
} from "../field-groups/storage/field-group-field-type";
import { COMPANION_PARENT_COLUMN } from "../i18n/companion-columns";
import { isTextKind } from "../i18n/migration/companion-unique-indexes";
import { fieldToLocalizedColumnSpec } from "../i18n/migration/field-to-column-spec";
import { toColumn } from "../i18n/runtime/companion-schema-build";
import {
  builderColumnIsUnique,
  fieldProducesColumn,
} from "../schema/field-rules";
import {
  type ColumnOrigin,
  fieldsStoredOnRow,
} from "../schema/services/field-column-descriptor";
import { sanitizedChange } from "../webhooks/envelope";
import { expandComponentFields } from "../webhooks/expand-component-fields";
import { recordMutationEvent } from "../webhooks/record-mutation-event";
import {
  sensitiveFieldPaths,
  type SensitiveFieldSource,
} from "../webhooks/sensitive-fields";

import { keptValueAnswerable } from "./field-read-rule";
import { keptColumn, rowGivenBack } from "./kept-values";
import { holdsPendingEdits } from "./pending-edits";
import { idsPresent } from "./put-back-references";
import { TRASH_KEEP_DAYS } from "./move-to-trash";
import {
  jsonRelationColumnsOf,
  jsonTargetSlugsOf,
} from "./restore-json-relations";
import {
  HeldRelations,
  memberFieldLabel,
  membersUnread,
  memberRecord,
  membersOf,
  putBackMembers,
  restoringOf,
  type RestoreMember,
} from "./restore-members";
import {
  idFolding,
  incomingStillHolding,
  relationColumnsOf,
  targetKey,
  targetSlugsOf,
} from "./restore-relations";
import type {
  RestoreCollection,
  RestoreDeps,
  RestoreEntryInput,
  RestoreEntryResult,
  RestoreField,
  RestoreFieldGroup,
  TrashConflict,
} from "./restore-types";
import { readTrashRecord, type TrashRecord } from "./trash-records";

export type {
  RestoreCollection,
  RestoreDeps,
  TrashConflict,
  RestoreEntryInput,
  NotPutBack,
  RestoreEntryResult,
  RestoreFieldGroup,
} from "./restore-types";

/** The status a restored entry takes where it had been published. */
const DRAFT = "draft";
const PUBLISHED = "published";

/** Whether `error` refuses a table this running instance has not registered. */
function isUnregisteredTable(error: unknown): boolean {
  return missingSchemaObject(error)?.object === "unregistered";
}

/** The kept rows of `table`, or none. */
function keptRowsOf(
  stored: Pick<TrashedEntry, "tables">,
  table: string
): KeptRow[] {
  return stored.tables.find(kept => kept.table === table)?.rows ?? [];
}

/** The system slug, which every collection holding it indexes as unique. */
const SLUG = "slug";

/**
 * A unique field as a conflict names it (`name`) and as the row it is asked
 * of keys and stores it (`column`).
 */
interface UniqueColumn {
  name: string;
  column: string;
}

/**
 * The fields whose value no two entries may share, by name, each with its
 * definition, by where: on the entry's own row, those declared unique and
 * the slug, whose column there is unique whatever its field declares (with
 * no definition where none declares it); in the language rows, those
 * declared unique. Fields inside a group with no name are stored on the row
 * too, so their definitions are read from the same flattened list.
 */
function uniqueFieldsOf(
  fields: readonly RestoreField[],
  onOwnRow: boolean
): Map<string, RestoreField | undefined> {
  const unique = new Map<string, RestoreField | undefined>(
    onOwnRow ? [[SLUG, undefined]] : []
  );
  for (const field of fieldsStoredOnRow(fields)) {
    // The rule the column's unique constraint is made by: declared unique,
    // or a one-to-one relation, unique by its kind.
    if (
      builderColumnIsUnique(field) &&
      typeof field.name === "string" &&
      fieldProducesColumn(field)
    ) {
      unique.set(field.name, field);
    }
  }
  return unique;
}

/**
 * A kept value as a statement parameter: a scalar or a date as itself, and
 * anything else (a JSON value) as its JSON text, which is how a unique
 * column holding one would compare.
 */
function asParam(value: unknown): SqlParam {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    value instanceof Date
  ) {
    return value;
  }
  return JSON.stringify(value);
}

/** Whether another row of `table` than the entry's own holds `value`. */
async function valueTaken(
  tx: TransactionContext,
  table: string,
  where: WhereClause["and"]
): Promise<boolean> {
  const rows = await tx.select<{ id?: unknown }>(table, {
    where: { and: where },
    limit: 1,
  });
  return rows.length > 0;
}

/** One kept row that may hold a unique value, and the language it is in. */
interface UniquePlace {
  table: string;
  row: KeptRow;
  /** Set for a row of the language table. */
  locale?: string;
  /**
   * Set for a field-group row: its group's fields, the field it was written
   * under (what a conflict names it by, as `<field>.<name>`) and its id.
   */
  group?: {
    fields: readonly RestoreField[];
    path: string;
    /** The columns, and their values, that pick this row out of its table. */
    key: Record<string, string>;
  };
}

/** One group on the way from the entry to a field-group row. */
interface GroupLink {
  /** The field the row was written under in its parent. */
  field: string;
  /** The row's own id. */
  rowId: string;
}

/**
 * The entry's own row, its rows in each language, and its field-group rows,
 * where kept.
 */
function placesOf(
  record: TrashRecord,
  collection: RestoreCollection,
  groups: readonly RestoreFieldGroup[]
): UniquePlace[] {
  const companion = `${collection.tableName}${STORAGE_FORMAT.companionSuffix}`;
  const groupOf = new Map(groups.map(group => [group.tableName, group]));
  return [
    ...keptRowsOf(record.stored, collection.tableName)
      .slice(0, 1)
      .map(row => ({ table: collection.tableName, row })),
    ...keptRowsOf(record.stored, companion).map(row => ({
      table: companion,
      row,
      locale: String(keptColumn(row, "_locale")),
    })),
    ...groupPlaces(record, groupOf),
  ];
}

/** A kept column as text: a string or a number as itself, else nothing. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" ? `${value}` : "";
}

/**
 * The entry's field-group rows, each with its group's fields, and their rows
 * per language, where a translated field inside a group keeps its value.
 */
function groupPlaces(
  record: TrashRecord,
  groupOf: ReadonlyMap<string, RestoreFieldGroup>
): UniquePlace[] {
  const chainOf = groupChains(record, groupOf);
  return record.stored.tables.flatMap((kept): UniquePlace[] => {
    const own = groupOf.get(kept.table);
    if (own !== undefined) {
      return kept.rows.map(row => {
        const id = textOf(keptColumn(row, "id"));
        const chain = chainOf(id);
        return {
          table: kept.table,
          row,
          group: {
            fields: own.fields,
            path: pathOfChain(chain),
            key: { id },
          },
        };
      });
    }
    const suffix = STORAGE_FORMAT.companionSuffix;
    const group = kept.table.endsWith(suffix)
      ? groupOf.get(kept.table.slice(0, -suffix.length))
      : undefined;
    if (group === undefined) return [];
    return kept.rows.map(row => {
      const parent = textOf(keptColumn(row, COMPANION_PARENT_COLUMN));
      const locale = textOf(keptColumn(row, "_locale"));
      const chain = chainOf(parent);
      return {
        table: kept.table,
        row,
        locale,
        group: {
          fields: group.fields,
          path: pathOfChain(chain),
          key: { [COMPANION_PARENT_COLUMN]: parent, _locale: locale },
        },
      };
    });
  });
}

/** A chain's path, as a conflict names it: `meta.badge`. */
function pathOfChain(chain: readonly GroupLink[]): string {
  return chain.map(link => link.field).join(".");
}

/**
 * Each kept field-group row's chain of groups from the entry down to it,
 * followed through its parent rows: a group inside another group is named
 * by every group it sits in, not its nearest alone.
 */
function groupChains(
  record: TrashRecord,
  groupOf: ReadonlyMap<string, RestoreFieldGroup>
): (rowId: string) => GroupLink[] {
  const parents = new Map<
    string,
    { field: string; parentId: string; parentIsGroup: boolean }
  >();
  for (const kept of record.stored.tables) {
    if (!groupOf.has(kept.table)) continue;
    for (const row of kept.rows) {
      parents.set(textOf(keptColumn(row, "id")), {
        field: textOf(keptColumn(row, "_parent_field")),
        parentId: textOf(keptColumn(row, "_parent_id")),
        parentIsGroup: groupOf.has(textOf(keptColumn(row, "_parent_table"))),
      });
    }
  }
  return rowId => {
    const chain: GroupLink[] = [];
    // Up to the entity's own row, however deep the groups go; a row seen
    // twice ends the walk, so a malformed chain cannot loop.
    const seen = new Set<string>();
    let at: string | undefined = rowId;
    while (at !== undefined && !seen.has(at)) {
      seen.add(at);
      const step = parents.get(at);
      if (step === undefined) break;
      chain.unshift({ field: step.field, rowId: at });
      at = step.parentIsGroup ? step.parentId : undefined;
    }
    return chain;
  };
}

/**
 * Whether another use of a field group holds `value` in `name` where `place`
 * would put it back: the column is unique across every entry's use of the
 * group, so another row of the group's table, or, on its row per language,
 * another row in the same language. Named by its path, without its value: a
 * field inside a group can carry a read rule of its own.
 */
async function groupConflictAt(
  tx: TransactionContext,
  place: UniquePlace,
  group: NonNullable<UniquePlace["group"]>,
  { name, column }: UniqueColumn,
  value: unknown
): Promise<TrashConflict | undefined> {
  const notThisRow: NonNullable<WhereClause["and"]> =
    place.locale === undefined
      ? [{ column: "id", op: "!=", value: group.key.id }]
      : [
          { column: "_locale", op: "=", value: place.locale },
          {
            column: COMPANION_PARENT_COLUMN,
            op: "!=",
            value: group.key[COMPANION_PARENT_COLUMN],
          },
        ];
  const taken = await valueTaken(tx, place.table, [
    { column, op: "=", value: asParam(value) },
    ...notThisRow,
  ]);
  if (!taken) return undefined;
  return {
    field: `${group.path}.${name}`,
    ...(place.locale === undefined ? {} : { locale: place.locale }),
  };
}

/**
 * Whether another entry holds `value` in `name` on the entry's own table:
 * another row of it, or, on its rows per language, another entry's row in
 * the same language.
 */
async function rowConflictAt(
  tx: TransactionContext,
  place: UniquePlace,
  { name, column }: UniqueColumn,
  value: unknown,
  itemId: string
): Promise<TrashConflict | undefined> {
  const where: NonNullable<WhereClause["and"]> =
    place.locale === undefined
      ? [
          { column, op: "=", value: asParam(value) },
          { column: "id", op: "!=", value: itemId },
        ]
      : [
          { column, op: "=", value: asParam(value) },
          { column: "_locale", op: "=", value: place.locale },
          { column: COMPANION_PARENT_COLUMN, op: "!=", value: itemId },
        ];
  if (!(await valueTaken(tx, place.table, where))) return undefined;
  return place.locale === undefined
    ? { field: name, value }
    : { field: name, value, locale: place.locale };
}

/**
 * Whether another entry holds `value` in `name` where `place` would put it
 * back: in a field group's rows (`groupConflictAt`), or on the entry's own
 * table (`rowConflictAt`). Nothing held is never taken.
 */
async function conflictAt(
  tx: TransactionContext,
  place: UniquePlace,
  unique: UniqueColumn,
  value: unknown,
  itemId: string
): Promise<TrashConflict | undefined> {
  if (value === undefined || value === null) return undefined;
  return place.group === undefined
    ? rowConflictAt(tx, place, unique, value, itemId)
    : groupConflictAt(tx, place, place.group, unique, value);
}

/**
 * The unique values the entry held that another entry holds now: on its own
 * row, on its rows per language for a translated field, and in its field
 * groups.
 */
async function conflictsOf(
  tx: TransactionContext,
  record: TrashRecord,
  collection: RestoreCollection,
  groups: readonly RestoreFieldGroup[],
  dialect: SupportedDialect
): Promise<TrashConflict[]> {
  const conflicts: TrashConflict[] = [];
  for (const place of placesOf(record, collection, groups)) {
    for (const { unique, value } of uniqueValuesAt(
      place,
      collection,
      dialect
    )) {
      const conflict = await conflictAt(
        tx,
        place,
        unique,
        value,
        record.itemId
      );
      if (conflict !== undefined) conflicts.push(conflict);
    }
  }
  return conflicts;
}

/**
 * The unique fields `place` holds, each with the value it kept. Only the
 * rows that hold the column: a translated field lives in the language rows,
 * not the entry's own.
 */
function uniqueValuesAt(
  place: UniquePlace,
  collection: RestoreCollection,
  dialect: SupportedDialect
): { unique: UniqueColumn; value: unknown }[] {
  const unique =
    place.group === undefined
      ? uniqueFieldsOf(collection.fields, place.locale === undefined)
      : uniqueFieldsOf(place.group.fields, false);
  // A row per language keeps a field in the companion column its name is
  // stored in (`externalCode` in `external_code`); the entity's own row keys
  // it by the name itself.
  const columnOf =
    place.locale === undefined ? (name: string) => name : toColumn;
  return [...unique]
    .map(([name, field]) => ({ name, field, column: columnOf(name) }))
    .filter(({ column }) => column in place.row)
    .map(({ name, field, column }) => ({
      unique: { name, column },
      field,
      value: keptColumn(place.row, column),
    }))
    .filter(
      ({ field, value }) =>
        place.locale === undefined ||
        !blankInLanguageIndex(
          field,
          value,
          dialect,
          place.group === undefined ? "collection" : "fieldGroup"
        )
    )
    .map(({ unique, value }) => ({ unique, value }));
}

/**
 * Whether `value`, kept on a row per language, is a blank its unique index
 * leaves out: a text column's `''`, which is never a duplicate of another
 * (`companion-unique-indexes.ts`). Which columns store text is read off the
 * same column spec that index is built from.
 */
function blankInLanguageIndex(
  field: RestoreField | undefined,
  value: unknown,
  dialect: SupportedDialect,
  builtBy: ColumnOrigin
): boolean {
  if (value !== "" || typeof field?.type !== "string") return false;
  const spec = fieldToLocalizedColumnSpec(
    { ...field, type: field.type },
    dialect,
    builtBy
  );
  return spec !== null && isTextKind(spec.kind);
}

/**
 * The row as it goes back: a published entry, or language, comes back as a
 * draft.
 */
function rowToPutBack(
  table: string,
  kept: KeptRow,
  collection: RestoreCollection & { slug: string }
): Record<string, unknown> {
  const row = rowGivenBack(kept);
  const companion = `${collection.tableName}${STORAGE_FORMAT.companionSuffix}`;
  if (table === collection.tableName) {
    asDraft(row, "status", collection.lifecycle);
  } else if (table === companion) {
    asDraft(row, "_status", collection.lifecycle);
  } else if (table.startsWith("nextly_")) {
    underSlug(table, row, collection.slug);
  }
  return row;
}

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
 * Counts a kept row of a field group in a slot that holds one row: a second
 * under the same parent, field and language (kept while the slot held a
 * list) is refused, since a read of the slot would show one of them and the
 * other would be lost once the trash record is gone.
 */
function countInSingleSlot(
  counted: Map<string, number>,
  row: KeptRow,
  slot: { parent: string; field: string; table: string },
  trashId: string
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
  throw NextlyError.conflict({
    message: `This entry kept a list in its field "${slot.field}", which holds only one field group now: the field was changed after the delete. Nothing was restored. Let the field hold a list again, then restore the entry. ${LEAVES_THE_TRASH}`,
    logContext: {
      trashId,
      table: slot.table,
      reason: "restore-fields-changed",
    },
  });
}

/**
 * Refuses, writing nothing, a restore whose field-group rows were written
 * under a field their parent no longer has holding that group: one renamed,
 * removed, or turned into another kind of field or another group since the
 * delete. Put back, such a row would sit where nothing reads it, and the
 * entry would come back without that group's values. The entry stays in the
 * trash; a later change follows the rename.
 */
function refuseGroupRowsPlacedElsewhere(
  record: TrashRecord,
  collection: RestoreCollection,
  groups: readonly RestoreFieldGroup[],
  trashId: string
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
      refuseRowNotHeld(slot, slug, at, trashId);
      if (slot?.single === true) countInSingleSlot(counted, row, at, trashId);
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
  trashId: string
): void {
  if (slot?.slugs.has(slug) === true) return;
  throw NextlyError.conflict({
    message: `This entry kept the field group "${slug}" in its field "${at.field}", which doesn't hold that group now: the field was renamed, removed or changed after the delete. Nothing was restored. Declare "${at.field}" with that field group again, then restore the entry. ${LEAVES_THE_TRASH}`,
    logContext: {
      trashId,
      table: at.table,
      reason: "restore-fields-changed",
    },
  });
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
function refusePublishedWithPendingEdits(
  stored: Pick<TrashedEntry, "tables">,
  collection: RestoreCollection,
  pending: boolean,
  refused: {
    trashId: string;
    /** The entry the deletion took, where it is one; `named` where the caller may read its collection. */
    member?: { collection: string; id: string; named: boolean };
  }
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

/**
 * A select that answers no rows where the table is one this process does not
 * hold. That is known before any statement runs, so the transaction stays
 * usable.
 */
async function selectTolerantly<T>(
  tx: TransactionContext,
  table: string,
  options: Parameters<TransactionContext["select"]>[1]
): Promise<T[]> {
  try {
    return await tx.select<T>(table, options);
  } catch (error) {
    if (isUnregisteredTable(error)) return [];
    throw error;
  }
}

/**
 * A published row's lifecycle column put back as a draft, where the
 * collection has the lifecycle: without it, the column is the author's own.
 */
function asDraft(
  row: Record<string, unknown>,
  column: string,
  lifecycle: boolean
): void {
  if (lifecycle && row[column] === PUBLISHED) row[column] = DRAFT;
}

/**
 * A record kept about the entry names its collection by the slug it has now,
 * which a rename since moved the trash record to. A key made from the slug (a
 * digest of the row's identity, such as a review state's `part_key`) is made
 * again under it, by the function a rename itself uses (`SLUG_COLUMNS`), so
 * the row is found by the key its readers look it up by.
 */
function underSlug(
  table: string,
  row: Record<string, unknown>,
  slug: string
): void {
  const columns = ["scopeSlug", "targetSlug", "subjectSlug"];
  const from = columns.map(column => row[column]).find(isText);
  for (const column of columns) {
    if (column in row) row[column] = slug;
  }
  if (from !== undefined && from !== slug) rekeyed(table, row, slug, from);
}

/** How a rename keys `table`'s rows again, where it does (`SLUG_COLUMNS`). */
function derivedKeysOf(table: string): SlugDerivedColumns | undefined {
  for (const each of SLUG_COLUMNS) {
    if (each.table === table && "derived" in each && each.derived) {
      return each.derived;
    }
  }
  return undefined;
}

/**
 * `row`'s keys made from the slug, made again under `slug` by the rename's own
 * function. Only a row the rename itself keys again: a working draft carries a
 * `draft_key`, a recovery point keeps it empty (`onlyWhereSet`).
 */
function rekeyed(
  table: string,
  row: Record<string, unknown>,
  slug: string,
  from: string
): void {
  const derived = derivedKeysOf(table);
  if (derived === undefined) return;
  // The kept row's keys are its fields' names; the rename reads columns.
  const view: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    view[key] = value;
    view[toSnakeCase(key)] = value;
  }
  const only = derived.onlyWhereSet;
  if (only !== undefined && (view[only] ?? null) === null) return;
  for (const [column, value] of Object.entries(
    derived.derive(view, slug, from)
  )) {
    row[toCamelCase(column) in row ? toCamelCase(column) : column] = value;
  }
}

/** A value that is non-empty text. */
function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * The rows of `table` to put back: a media item's use only where the item
 * is still in the library, since its row there is what the use points at,
 * and no row that is there already, but for the entry's own row (`own`).
 */
async function rowsStillValid(
  tx: TransactionContext,
  table: string,
  rows: Record<string, unknown>[],
  own: boolean
): Promise<Record<string, unknown>[]> {
  if (table === MEDIA_USAGE_TABLE) {
    const present = await idsPresent(
      tx,
      "media",
      rows.map(row => String(row.mediaId))
    );
    return rows.filter(row => present.has(String(row.mediaId)));
  }
  const person = PERSON_OWNED[table];
  if (person !== undefined) {
    const owns = person.owns ?? (() => true);
    const theirs = await rowsOfPeopleStillThere(
      tx,
      rows.filter(owns),
      person.column
    );
    return [...rows.filter(row => !owns(row)), ...theirs];
  }
  if (table.startsWith("nextly_")) return rows;
  // The entry's own row is written whatever: the restore checked its id is
  // free, and one there now was saved since by another request, whose row a
  // pass-over would keep while the restore reported the entry back. Its
  // write fails instead, and the whole restore with it.
  if (own) return rows;
  // Rows per language are keyed by their parent and language: one the
  // delete left in place (a field group's, where its cleanup failed) is
  // there still, and is not written twice.
  if (rows.some(row => !("id" in row))) {
    return languageRowsNotThere(tx, table, rows);
  }
  // A field-group row the delete left in place, under a field the
  // collection has since dropped, is there still: it is not written twice.
  const there = await idsPresent(
    tx,
    table,
    rows.map(row => String(row.id))
  );
  return rows.filter(row => !there.has(String(row.id)));
}

/** The most parents one statement names. */
const PARENTS_PER_STATEMENT = 200;

/**
 * `rows` of a table of rows per language whose parent and language are not
 * held by a row there now; a row without both is kept as it is.
 */
async function languageRowsNotThere(
  tx: TransactionContext,
  table: string,
  rows: Record<string, unknown>[]
): Promise<Record<string, unknown>[]> {
  const keyOf = (row: Record<string, unknown>): string | undefined => {
    const parent = row[COMPANION_PARENT_COLUMN];
    const locale = row._locale;
    return typeof parent === "string" && typeof locale === "string"
      ? `${parent}\u0000${locale}`
      : undefined;
  };
  const parents = [
    ...new Set(
      rows
        .map(row => row[COMPANION_PARENT_COLUMN])
        .filter((parent): parent is string => typeof parent === "string")
    ),
  ];
  const there = new Set<string>();
  for (let at = 0; at < parents.length; at += PARENTS_PER_STATEMENT) {
    // None where the table is one this process does not hold, which the
    // put-back then refuses (`putBackRow`): the refusal comes before any
    // statement, so the transaction stays usable.
    const found = await selectTolerantly<Record<string, unknown>>(tx, table, {
      columns: [COMPANION_PARENT_COLUMN, "_locale"],
      where: {
        and: [
          {
            column: COMPANION_PARENT_COLUMN,
            op: "IN",
            value: parents.slice(at, at + PARENTS_PER_STATEMENT),
          },
        ],
      },
    });
    for (const row of found) {
      const key = keyOf(row);
      if (key !== undefined) there.add(key);
    }
  }
  return rows.filter(row => {
    const key = keyOf(row);
    return key === undefined || !there.has(key);
  });
}

/**
 * The kept rows that belong to one person, and the column naming them: a
 * reader's dashboard pin and "last looked at" marker, and an author's
 * recovery point. Deleting the person removes these (the pin through its
 * foreign key, the others by the deletion itself), so a restore puts back
 * only those of people still there: never one the deletion removed on
 * purpose, and never one the foreign key would refuse.
 *
 * Of the versions table only recovery points (autosaves) are a person's: a
 * working draft names its last editor, but deleting them leaves it in place,
 * so it comes back whoever edited it.
 */
const PERSON_OWNED: Readonly<
  Record<
    string,
    { column: string; owns?: (row: Record<string, unknown>) => boolean }
  >
> = {
  [DASHBOARD_PINS_TABLE]: { column: "userId" },
  [VERSION_VIEWS_TABLE]: { column: "userId" },
  [VERSIONS_TABLE]: {
    column: "createdBy",
    owns: row => row.isAutosave === true || row.isAutosave === 1,
  },
};

/** The people's table. */
const USERS_TABLE = "users";

/**
 * `rows` whose person, named in `column`, is still there. A row naming no
 * one (a working draft, say, or a recovery point made with no signed-in
 * author) is kept.
 */
async function rowsOfPeopleStillThere(
  tx: TransactionContext,
  rows: Record<string, unknown>[],
  column: string
): Promise<Record<string, unknown>[]> {
  const named = (row: Record<string, unknown>): string | undefined => {
    const value = row[column];
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const people = rows.map(named).filter((id): id is string => id !== undefined);
  const present = await idsPresent(tx, USERS_TABLE, people);
  return rows.filter(row => {
    const id = named(row);
    return id === undefined || present.has(id);
  });
}

/**
 * Refuses, as a conflict the caller can act on, a row the table no longer
 * takes as it was stored: a column dropped or renamed since the delete, or a
 * required one added. The transaction rolls back, so nothing is written and
 * the entry stays in the trash, whole.
 */
function refuseFieldsChangedSince(
  deps: RestoreDeps,
  table: string,
  error: unknown
): void {
  const dialect = deps.adapter.getCapabilities().dialect;
  if (
    missingSchemaObject(error)?.object === "column" ||
    toDbError(dialect, error).kind === "not-null-violation"
  ) {
    throw NextlyError.conflict({
      message:
        "This entry's collection has changed its fields since the entry was deleted, so it cannot be put back as it was stored. It stays in the trash.",
      logContext: { table, reason: "restore-fields-changed" },
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/**
 * The refusal of a restore whose entry kept rows in a table of its own that
 * is gone since the delete (translations turned off, a field group removed):
 * those values would be left out for good, so it stays in the trash.
 */
function tableGoneRefusal(table: string): NextlyError {
  return NextlyError.conflict({
    message:
      "This entry's collection no longer stores some of what the entry kept (a table it held rows in is gone since the delete), so it cannot be restored as it was. It stays in the trash.",
    logContext: { table, reason: "restore-fields-changed" },
  });
}

/**
 * Refuses, before anything is written, a restore whose entry kept rows in a
 * table of its own that is gone now. A record of Nextly's own about the entry
 * is optional where its table is gone, as its put-back is (`putBackRow`).
 */
async function refuseTablesGoneSince(
  deps: Pick<RestoreDeps, "adapter">,
  stored: Pick<TrashRecord["stored"], "tables">
): Promise<void> {
  for (const kept of stored.tables) {
    if (kept.rows.length === 0 || kept.table.startsWith("nextly_")) continue;
    if (!(await deps.adapter.tableExists(kept.table))) {
      throw tableGoneRefusal(kept.table);
    }
  }
}

/**
 * Put one row back. Answers false, writing nothing, for a table no longer in
 * the database, which held a field the collection has since dropped. A table
 * still there but not loaded by this process would lose its rows if skipped,
 * so the restore stops instead and nothing is written.
 */
async function putBackRow(
  tx: TransactionContext,
  deps: RestoreDeps,
  table: string,
  row: Record<string, unknown>
): Promise<boolean> {
  try {
    await tx.insert(table, row);
    return true;
  } catch (error) {
    refuseFieldsChangedSince(deps, table, error);
    if (!isUnregisteredTable(error)) throw error;
    // The refusal comes before any statement, so the transaction is still
    // usable to ask.
    if (!(await deps.adapter.tableExistsThrough(tx, table))) {
      // A record of Nextly's own about the entry is optional where its table
      // is gone. The entry's own rows, its rows per language and its field
      // groups are not: a table dropped since (translations turned off, a
      // field group removed) would leave those values out for good.
      if (table.startsWith("nextly_")) return false;
      throw tableGoneRefusal(table);
    }
    throw NextlyError.internal({
      logContext: { reason: "restore-table-not-loaded", table },
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/**
 * Put one kept table's rows back. A core table not in the database yet is
 * skipped, as is a table gone since (`putBackRow`). `own` marks the entry's
 * own table (`rowsStillValid`).
 */
async function putBackTable(
  tx: TransactionContext,
  deps: RestoreDeps,
  table: string,
  rows: Record<string, unknown>[],
  own: boolean
): Promise<void> {
  if (
    table.startsWith("nextly_") &&
    !(await deps.adapter.tableExistsThrough(tx, table))
  ) {
    return;
  }
  for (const row of await rowsStillValid(tx, table, rows, own)) {
    if (!(await putBackRow(tx, deps, table, row))) return;
  }
}

/**
 * The restored entry as its created events carry it: read back on `tx` from
 * the rows the restore wrote, with hidden and password values stripped as
 * every delivery strips them.
 */
async function restoredEventDocument(
  tx: TransactionContext,
  deps: RestoreDeps,
  record: TrashRecord,
  eventFields: readonly SensitiveFieldSource[]
): Promise<{ document: Record<string, unknown>; locale?: string }> {
  const written = await deps.eventDocument(tx, record.itemId);
  if (written === undefined) {
    throw NextlyError.internal({
      logContext: {
        trashId: record.id,
        reason: "restored-entry-not-read-back",
      },
    });
  }
  return {
    document: sanitizedChange({
      data: written.document,
      sensitiveFields: sensitiveFieldPaths(eventFields),
    }).data,
    // The language the document holds the translation of, where the
    // collection is localized.
    ...(written.locale === undefined ? {} : { locale: written.locale }),
  };
}

/**
 * The collections a restore reads before its transaction: the tables the
 * entry's links and relation fields point into, each read on the pool. A
 * target that is no collection is one of core's own entities (the people in
 * `users`, the library in `media`), whose table is named as it is: a table
 * the process does not hold reads as holding nothing.
 */
async function targetTablesOf(
  deps: RestoreDeps,
  record: TrashRecord,
  relationTargets: readonly string[]
): Promise<Map<string, string | undefined>> {
  const tables = new Map<string, string | undefined>();
  const slugs = [
    ...record.stored.links.map(links => links.targetSlug),
    ...relationTargets,
  ];
  for (const slug of slugs) {
    if (!tables.has(slug)) {
      tables.set(slug, (await deps.collectionOf(slug))?.tableName ?? slug);
    }
  }
  return tables;
}

/**
 * The conflicts as the caller is answered: a value is left out where its
 * field has its own read rule, which no row is there to judge, and where it
 * is hidden or a password (`sensitive`, the paths every delivery strips).
 */
function conflictsAnswered(
  collection: string,
  conflicts: readonly TrashConflict[],
  fields: readonly RestoreField[],
  sensitive: ReadonlySet<string>
): TrashConflict[] {
  return conflicts.map(conflict => {
    if (keptValueAnswerable(collection, conflict.field, fields, sensitive)) {
      return conflict;
    }
    const { value: _hidden, ...rest } = conflict;
    return rest;
  });
}

/**
 * The values each entry `record`'s deletion took with it held that another
 * entry holds now, named by the member's collection (`<collection>.<field>`),
 * so a person knows which entry to free it on. One whose id is taken again
 * refuses the whole restore.
 */
async function membersConflicts(
  tx: TransactionContext,
  record: TrashRecord,
  members: readonly RestoreMember[],
  groups: readonly RestoreFieldGroup[],
  at: { dialect: SupportedDialect; unread: ReadonlySet<string> }
): Promise<TrashConflict[]> {
  const found: TrashConflict[] = [];
  for (const member of members) {
    const { kept } = member;
    if (
      (await idsPresent(tx, member.collection.tableName, [kept.entryId])).size
    ) {
      throw NextlyError.conflict({
        // Neither the collection nor the id is named where the caller may
        // not read the collection; the log keeps both.
        message: at.unread.has(member.slug)
          ? "An entry deleted together with this one has its id taken again, so they cannot be restored."
          : `An entry with the id "${kept.entryId}" is in "${member.slug}" already, and this entry was deleted together with it, so they cannot be restored.`,
        logContext: {
          trashId: record.id,
          member: kept.entryId,
          memberCollection: member.slug,
          reason: "restore-member-id-taken",
        },
      });
    }
    const conflicts = await conflictsOf(
      tx,
      memberRecord(record, member),
      member.collection,
      groups,
      at.dialect
    );
    const hidden = at.unread.has(member.slug);
    const label = memberFieldLabel(member.slug, at.unread);
    found.push(
      ...conflictsAnswered(
        member.slug,
        conflicts,
        member.collection.fields,
        member.sensitive
      ).map(({ value, ...conflict }) => ({
        ...conflict,
        field: label(conflict.field),
        // A value of a collection the caller may not read is never shown.
        ...(hidden || value === undefined ? {} : { value }),
      }))
    );
  }
  return found;
}

/** A trash record a restore may go on with, and what it is put back into. */
export interface RestorePreflight {
  record: TrashRecord;
  collection: RestoreCollection;
  groups: readonly RestoreFieldGroup[];
  /** The entries its deletion took with it, each with its collection as it is now. */
  members: readonly RestoreMember[];
  /**
   * The collections of those entries the caller may not read: no answer or
   * refusal names them, nor shows a value of theirs ({@link membersUnread}).
   */
  unread: ReadonlySet<string>;
}

/**
 * Every refusal a restore of `trashId` meets that does not depend on its
 * write, asked read-only, before anything is written: a record not in the
 * trash; a collection gone, made again or storing its entries elsewhere; an
 * entry published with unpublished edits; a field group kept under a field
 * that no longer holds it; a table it kept rows in gone since. A restore and
 * the answer to what one would do both start here, so a dry run is refused
 * exactly as the restore is. A unique value taken since, and a column the
 * table no longer takes as stored, are found by the restore's own write,
 * which writes nothing then.
 */
export async function restorePreflight(
  deps: Pick<
    RestoreDeps,
    "adapter" | "collectionOf" | "fieldGroups" | "mayReadDeleted"
  >,
  trashId: string
): Promise<RestorePreflight> {
  // Read on the pool, before the transaction, with the collections it names:
  // their definitions are read on the pool too, never from inside it.
  const first = await readTrashRecord(deps.adapter, trashId);
  if (first === undefined || first.kind !== "entry") {
    throw NextlyError.notFound({
      logContext: { trashId, reason: "trash-item-not-found" },
    });
  }
  const collection = await deps.collectionOf(first.scopeSlug);
  const ownTable = first.stored.tables[0]?.table;
  // The collection the entry was deleted from, not one made since under its
  // slug, which would take another collection's entry into its own access.
  const sameCollection =
    first.stored.collectionId === undefined ||
    collection?.id === undefined ||
    collection.id === first.stored.collectionId;
  if (
    collection === undefined ||
    collection.tableName !== ownTable ||
    !sameCollection
  ) {
    throw NextlyError.conflict({
      message: `The collection "${first.scopeSlug}" this entry belonged to is gone, was made again, or stores its entries elsewhere now, so it cannot be restored.`,
      logContext: {
        trashId,
        table: ownTable,
        reason: "restore-collection-changed",
      },
    });
  }
  refusePublishedWithPendingEdits(
    first.stored,
    collection,
    holdsPendingEdits(first.stored),
    { trashId }
  );
  const groups = await deps.fieldGroups();
  refuseGroupRowsPlacedElsewhere(first, collection, groups, trashId);
  await refuseTablesGoneSince(deps, first.stored);
  const members = await membersOf(deps.collectionOf, first, groups, trashId);
  const unread = await membersUnread(deps, members);
  // Each entry the deletion took with it is refused as the entry's own is,
  // before the restore's transaction, so a preview answers the same.
  for (const member of members) {
    await refuseTablesGoneSince(deps, member.kept.stored);
    refuseGroupRowsPlacedElsewhere(
      memberRecord(first, member),
      member.collection,
      groups,
      trashId
    );
    refusePublishedWithPendingEdits(
      member.kept.stored,
      member.collection,
      member.kept.stored.pendingEdits === true,
      {
        trashId,
        member: {
          collection: member.slug,
          id: member.kept.entryId,
          named: !unread.has(member.slug),
        },
      }
    );
  }
  return { record: first, collection, groups, members, unread };
}

/**
 * What a restore did: its answer, and, where it restored, the document it
 * wrote as its created event carries it, for the in-process announcement.
 */
export interface RestoreOutcome {
  result: RestoreEntryResult;
  document?: Record<string, unknown>;
  /**
   * Where it restored, each entry the deletion took with it, by its
   * collection's slug now, and what other entries held pointing at it: whose
   * cached reads to drop once it commits.
   */
  members?: { collection: string; id: string; incoming: KeptIncoming[] }[];
}

/**
 * Restore the trashed entry `input.trashId`. Refuses a record that is not in
 * the trash, and one whose collection is gone or stores its entries in
 * another table now; answers the conflicts, writing nothing, where a unique
 * value it held is taken.
 */
export async function restoreTrashedEntry(
  deps: RestoreDeps,
  input: RestoreEntryInput
): Promise<RestoreOutcome> {
  // Every refusal that does not depend on the write, before anything is.
  const {
    record: first,
    collection,
    groups,
    members,
    unread,
  } = await restorePreflight(deps, input.trashId);
  // The fields the restore's event is stripped by, with every field group's
  // own as it is now, as any write's event is: a value in a group made hidden
  // since the delete never reaches a delivery.
  const eventFields = await expandComponentFields(collection.fields, slug =>
    Promise.resolve(groups.find(group => group.slug === slug)?.fields ?? null)
  );
  const columns = relationColumnsOf(collection, groups);
  const jsonColumns = jsonRelationColumnsOf(
    collection,
    groups,
    STORAGE_FORMAT.companionSuffix
  );
  const targetTables = await targetTablesOf(deps, first, [
    ...new Set([
      ...targetSlugsOf(columns),
      ...jsonTargetSlugsOf(jsonColumns),
      ...members.flatMap(member => [
        ...member.kept.stored.links.map(links => links.targetSlug),
        ...targetSlugsOf(member.columns),
        ...jsonTargetSlugsOf(member.jsonColumns),
      ]),
    ]),
  ]);
  const holds = await incomingStillHolding(
    first.stored.incoming ?? [],
    first.scopeSlug,
    deps.entityFieldsOf
  );
  // How the database compares ids: on MySQL a relation may hold another
  // spelling of an id the group keeps.
  const fold = idFolding(deps.adapter.getCapabilities().dialect);
  // Whether each reference to a member still holds, decided as the entry's own are.
  const memberHolds = new Map<string, (kept: KeptIncoming) => boolean>();
  for (const member of members) {
    memberHolds.set(
      targetKey(member.slug, member.kept.entryId, fold),
      await incomingStillHolding(
        member.kept.stored.incoming ?? [],
        member.slug,
        deps.entityFieldsOf
      )
    );
  }
  const restoring = restoringOf(first, members);
  return deps.adapter.transaction(async tx => {
    // Locked and read again: a restore or an emptying that committed since
    // the read above leaves nothing to restore.
    await tx.lockRow(TRASH_TABLE, input.trashId);
    const record = await readTrashRecord(tx, input.trashId);
    if (record === undefined) {
      throw NextlyError.notFound({
        logContext: { trashId: input.trashId, reason: "trash-item-not-found" },
      });
    }
    if ((await idsPresent(tx, collection.tableName, [record.itemId])).size) {
      throw NextlyError.conflict({
        message: `An entry with the id "${record.itemId}" is in "${record.scopeSlug}" already, so this one cannot be restored under it.`,
        logContext: { trashId: input.trashId, reason: "restore-id-taken" },
      });
    }
    // A value it held that another entry holds now is answered, and nothing
    // is written: the restore is asked again once the value is free.
    const conflicts = await conflictsOf(
      tx,
      record,
      collection,
      groups,
      deps.adapter.getCapabilities().dialect
    );
    // So with each entry the deletion took with it.
    const memberConflicts = await membersConflicts(
      tx,
      record,
      members,
      groups,
      {
        dialect: deps.adapter.getCapabilities().dialect,
        unread,
      }
    );
    if (conflicts.length > 0 || memberConflicts.length > 0) {
      return {
        result: {
          restored: false,
          conflicts: [
            ...conflictsAnswered(
              record.scopeSlug,
              conflicts,
              collection.fields,
              new Set(sensitiveFieldPaths(eventFields))
            ),
            ...memberConflicts,
          ],
        },
      };
    }
    // Out of every release that would publish it: it comes back a draft for
    // a person to publish, and each release records the change as its own.
    const takenOut = await deps.withdrawFromReleases(tx, {
      collection: record.scopeSlug,
      id: record.itemId,
    });
    // And every entry the deletion took with it: each comes back a draft
    // too, never published by a release it was scheduled in.
    for (const member of members) {
      takenOut.push(
        ...(await deps.withdrawFromReleases(tx, {
          collection: member.slug,
          id: member.kept.entryId,
        }))
      );
    }
    // Its relations to entries deleted with it are written once they are back.
    const held = new HeldRelations(restoring, fold);
    // The entry and what the deletion took with it, each after the entries
    // its required relations name: the entry first where it requires none,
    // so what points at it has it to point at. A relation to a target gone
    // since is emptied, in any of their rows.
    const membersPutBack = await putBackMembers(
      tx,
      members,
      {
        deps,
        writer: {
          back: rowToPutBack,
          put: (on, table, rows, own) =>
            putBackTable(on, deps, table, rows, own),
        },
        targetTables,
        holds: memberHolds,
        restoring,
        held,
        fold,
        unread,
      },
      {
        slug: record.scopeSlug,
        id: record.itemId,
        collection,
        stored: record.stored,
        columns,
        jsonColumns,
        holds,
      }
    );
    const { cleared, leftOut: linksLeftOut } = membersPutBack;
    await tx.delete(TRASH_TABLE, {
      and: [{ column: "id", op: "=", value: record.id }],
    });

    // Its history goes on from where it was: the life its deletion ended is
    // its current one again, and the restore is its next event.
    if (record.deletedEventId !== null) {
      await reopenEndedLife(tx, record.deletedEventId);
    }
    await recordWriteEvent(
      tx,
      { adapter: deps.adapter },
      {
        subject: {
          kind: "collection",
          slug: record.scopeSlug,
          id: record.itemId,
        },
        kind: "restoredFromTrash",
        actor: input.actor,
        personName: input.actorName ?? null,
      }
    );
    // The site's created event, marked as a restore, in the same
    // transaction, so it is recorded exactly when the entry is back. Its
    // document is the entry as it was written back, read as any write's
    // event reads it, so what was left out (a relation, a link or a field
    // group whose target is gone) is left out of it too; hidden and password
    // values are stripped as every delivery strips them. Every language and
    // the shared fields came back, as a create's do.
    const { document, locale } = await restoredEventDocument(
      tx,
      deps,
      record,
      eventFields
    );
    await withWriteParts(WHOLE_DOCUMENT, () =>
      recordMutationEvent(tx, {
        type: "entry.created",
        resource: {
          kind: "entry",
          collection: record.scopeSlug,
          id: record.itemId,
          // Named as a create's is: the document is this language's.
          ...(locale === undefined ? {} : { locale }),
        },
        data: document,
        previous: null,
        fields: eventFields,
        actor: input.actor,
        restoredFrom: "trash",
      })
    );
    return {
      result: {
        restored: true,
        collection: record.scopeSlug,
        id: record.itemId,
        ...(linksLeftOut > 0 || cleared.size > 0 || takenOut.length > 0
          ? {
              notPutBack: {
                links: linksLeftOut,
                relationsCleared: [...cleared],
                releases: takenOut,
              },
            }
          : {}),
      },
      // Detached, for what is announced once the restore has committed.
      document: structuredClone(document),
      members: members.map(member => ({
        collection: member.slug,
        id: member.kept.entryId,
        incoming: member.kept.stored.incoming ?? [],
      })),
    };
  });
}
