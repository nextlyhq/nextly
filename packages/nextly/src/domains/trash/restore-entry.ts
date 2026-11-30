/**
 * Bring a trashed entry back as it was: its rows are put back in their
 * tables with the same ids, in every language, with its field-group rows,
 * its links, and the records about it the delete removed. Its version
 * history never left. Where it had been published it comes back as a draft,
 * so nothing reaches the public site until a person publishes it again.
 *
 * Where a unique value it held (its slug, most often) has been taken by
 * another entry since, nothing is written: the restore answers which values
 * conflict, and is asked again with new ones.
 *
 * @module domains/trash/restore-entry
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  SqlParam,
  TransactionContext,
  WhereClause,
} from "@nextlyhq/adapter-drizzle/types";

import type { RequestActor } from "../../auth/request-actor";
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
import { reopenEndedLife } from "../content-events/reopen-life";
import { recordWriteEvent } from "../content-events/write-event";
import { COMPANION_PARENT_COLUMN } from "../i18n/companion-columns";
import {
  builderColumnIsUnique,
  fieldProducesColumn,
} from "../schema/field-rules";
import { fieldsStoredOnRow } from "../schema/services/field-column-descriptor";
import { expandComponentFields } from "../webhooks/expand-component-fields";
import { recordMutationEvent } from "../webhooks/record-mutation-event";
import type { SensitiveFieldSource } from "../webhooks/sensitive-fields";

import { fieldHasReadRule } from "./field-read-rule";
import { keptColumn, rowGivenBack } from "./kept-values";
import { putBackLanguageRevisions } from "./language-revisions";
import {
  idsPresent,
  putBackIncoming,
  putBackLinks,
} from "./put-back-references";
import {
  danglingJsonReferences,
  jsonRelationColumnsOf,
  jsonTargetSlugsOf,
} from "./restore-json-relations";
import {
  clearGone,
  goneTargets,
  incomingStillHolding,
  relationColumnsOf,
  targetSlugsOf,
  type EntityFieldsOf,
  type RelationColumns,
} from "./restore-relations";
import { readTrashRecord, type TrashRecord } from "./trash-records";

/** The status a restored entry takes where it had been published. */
const DRAFT = "draft";
const PUBLISHED = "published";

/**
 * A field of the collection as the restore reads it: what the site's event
 * strips by, and whether its value is unique.
 */
export type RestoreField = SensitiveFieldSource & {
  options?: unknown;
  unique?: unknown;
};

/** The collection a trashed entry belonged to, as it is now. */
export interface RestoreCollection {
  tableName: string;
  fields: readonly RestoreField[];
  /**
   * Whether it has the Draft/Published lifecycle: only then is `status` its
   * system column, which a restore puts back as a draft. Without it a field
   * named `status` is the author's own, kept as it was.
   */
  lifecycle: boolean;
  /** Its registry id: another collection made under the same slug has another. */
  id?: string;
}

/** What a restore reads besides the database. */
export interface RestoreDeps {
  adapter: Pick<
    DrizzleAdapter,
    "transaction" | "select" | "tableExistsThrough" | "getCapabilities"
  >;
  /** The collection `slug` as it is now; undefined where it is gone. */
  collectionOf(slug: string): Promise<RestoreCollection | undefined>;
  /** Every field group's table and fields, as they are now. */
  fieldGroups(): Promise<
    readonly {
      slug: string;
      tableName: string;
      fields: readonly RestoreField[];
    }[]
  >;
  /** The fields of a collection or Single, as they are now. */
  entityFieldsOf: EntityFieldsOf;
}

/** One value another entry has taken since the item was trashed. */
export interface TrashConflict {
  /** The field whose value is taken. */
  field: string;
  /**
   * The value the trashed entry held; left out where the field has its own
   * read rule, which a restore cannot judge for a row that is not there.
   */
  value?: unknown;
  /** The language the value is in, for a translated field. */
  locale?: string;
}

/** What a restore is asked to do. */
export interface RestoreEntryInput {
  trashId: string;
  /**
   * New values for fields whose value was taken, by field name: put in
   * wherever the entry held the taken value.
   */
  values?: Readonly<Record<string, unknown>>;
  /** Who restores it. */
  actor: RequestActor;
  actorName?: string | null;
}

/**
 * What a restore could not put back as it was: links to or from entries
 * deleted since, and its own relation fields whose target was deleted since,
 * put back empty. Present only where there is any.
 */
export interface NotPutBack {
  links: number;
  relationsCleared: string[];
}

export type RestoreEntryResult =
  | {
      restored: true;
      collection: string;
      id: string;
      notPutBack?: NotPutBack;
    }
  | { restored: false; conflicts: TrashConflict[] };

/** Whether `error` refuses a table this running instance has not registered. */
function isUnregisteredTable(error: unknown): boolean {
  return missingSchemaObject(error)?.object === "unregistered";
}

/** The kept rows of `table`, or none. */
function keptRowsOf(stored: TrashedEntry, table: string): KeptRow[] {
  return stored.tables.find(kept => kept.table === table)?.rows ?? [];
}

/** The system slug, which every collection holding it indexes as unique. */
const SLUG = "slug";

/**
 * The names of the fields whose value no two entries may share, by where:
 * on the entry's own row, those declared unique and the slug, whose column
 * there is unique whatever its field declares; in the language rows, those
 * declared unique. Fields inside a group with no name are stored on the row
 * too.
 */
function uniqueFieldNames(
  fields: readonly RestoreField[],
  onOwnRow: boolean
): string[] {
  const names = new Set<string>(onOwnRow ? [SLUG] : []);
  for (const field of fieldsStoredOnRow(fields)) {
    // The rule the column's unique constraint is made by: declared unique,
    // or a one-to-one relation, unique by its kind.
    if (
      builderColumnIsUnique(field) &&
      typeof field.name === "string" &&
      fieldProducesColumn(field)
    ) {
      names.add(field.name);
    }
  }
  return [...names];
}

/**
 * A kept row with the values asked for put in where the row held a value
 * another entry has taken.
 */
function withNewValues(
  row: Record<string, unknown>,
  taken: readonly PlacedConflict[],
  values: Readonly<Record<string, unknown>>,
  locale: string | undefined
): Record<string, unknown> {
  const out = { ...row };
  for (const conflict of taken) {
    // A field-group row's own, put in on that row.
    if (conflict.place !== undefined) continue;
    if (conflict.locale !== locale) continue;
    if (Object.prototype.hasOwnProperty.call(values, conflict.field)) {
      out[conflict.field] = values[conflict.field];
    }
  }
  return out;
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
    chain: readonly GroupLink[];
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

/** A field group's table and fields, as the registry holds them now. */
interface RestoreFieldGroup {
  slug: string;
  tableName: string;
  fields: readonly RestoreField[];
}

/**
 * A conflict as the restore keeps it: for a field-group row, also which row
 * and column it is, so a new value is put in there. Never answered as is
 * (`conflictsAnswered`).
 */
type PlacedConflict = TrashConflict & {
  place?: {
    table: string;
    key: Record<string, string>;
    name: string;
    /** The groups from the entry down to the row, each by field and row id. */
    chain: readonly GroupLink[];
  };
};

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
 * Puts `value` in `name` of the group `chain` leads to in `document`,
 * following each group as the document shows it: one object, or a list of
 * them (a repeatable group), in which the row is found by its id. Copies
 * each level it changes, leaving the stored document as it was.
 */
function setInGroup(
  document: Record<string, unknown>,
  chain: readonly GroupLink[],
  name: string,
  value: unknown
): void {
  const [link, ...rest] = chain;
  if (link === undefined) return;
  const held = document[link.field];
  const update = (item: unknown): unknown => {
    if (typeof item !== "object" || item === null) return item;
    const copy = { ...(item as Record<string, unknown>) };
    if (rest.length === 0) copy[name] = value;
    else setInGroup(copy, rest, name, value);
    return copy;
  };
  if (Array.isArray(held)) {
    document[link.field] = held.map(item =>
      typeof item === "object" &&
      item !== null &&
      String((item as { id?: unknown }).id) === link.rowId
        ? update(item)
        : item
    );
  } else {
    document[link.field] = update(held);
  }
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
            chain,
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
          chain,
          key: { [COMPANION_PARENT_COLUMN]: parent, _locale: locale },
        },
      };
    });
  });
}

/** A chain's path, as a new value names it: `meta.badge`. */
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
 * Whether another entry holds `value` in `name` where `place` would put it
 * back: on another row of the entry's table, or on another entry's row in
 * the same language.
 */
async function conflictAt(
  tx: TransactionContext,
  place: UniquePlace,
  name: string,
  value: unknown,
  itemId: string
): Promise<PlacedConflict | undefined> {
  if (value === undefined || value === null) return undefined;
  if (place.group !== undefined) {
    // Another row of the group's table: the column is unique across every
    // entry's use of the group. Named by its path, without its value: a
    // field inside a group can carry a read rule of its own.
    // On its row per language, in the same language on another row.
    const notThisRow: NonNullable<WhereClause["and"]> =
      place.locale === undefined
        ? [{ column: "id", op: "!=", value: place.group.key.id }]
        : [
            { column: "_locale", op: "=", value: place.locale },
            {
              column: COMPANION_PARENT_COLUMN,
              op: "!=",
              value: place.group.key[COMPANION_PARENT_COLUMN],
            },
          ];
    const taken = await valueTaken(tx, place.table, [
      { column: name, op: "=", value: asParam(value) },
      ...notThisRow,
    ]);
    if (!taken) return undefined;
    return {
      field: `${place.group.path}.${name}`,
      ...(place.locale === undefined ? {} : { locale: place.locale }),
      place: {
        table: place.table,
        key: place.group.key,
        name,
        chain: place.group.chain,
      },
    };
  }
  const where: NonNullable<WhereClause["and"]> =
    place.locale === undefined
      ? [
          { column: name, op: "=", value: asParam(value) },
          { column: "id", op: "!=", value: itemId },
        ]
      : [
          { column: name, op: "=", value: asParam(value) },
          { column: "_locale", op: "=", value: place.locale },
          { column: COMPANION_PARENT_COLUMN, op: "!=", value: itemId },
        ];
  if (!(await valueTaken(tx, place.table, where))) return undefined;
  return place.locale === undefined
    ? { field: name, value }
    : { field: name, value, locale: place.locale };
}

/**
 * The unique values the entry held that another entry holds now, after the
 * values asked for are put in: on its own row, and, for a translated field,
 * on its row in each language.
 */
async function conflictsOf(
  tx: TransactionContext,
  record: TrashRecord,
  collection: RestoreCollection,
  groups: readonly RestoreFieldGroup[],
  values: Readonly<Record<string, unknown>>,
  /** Where a new value goes: the places the entry's own values are taken. */
  replacing: readonly PlacedConflict[] = []
): Promise<PlacedConflict[]> {
  const conflicts: PlacedConflict[] = [];
  for (const place of placesOf(record, collection, groups)) {
    for (const { name, value } of uniqueValuesAt(
      place,
      collection,
      valuesReplacingAt(place, values, replacing)
    )) {
      const conflict = await conflictAt(tx, place, name, value, record.itemId);
      if (conflict !== undefined) conflicts.push(conflict);
    }
  }
  return conflicts;
}

/**
 * The new values that go into `place`: only those for a field whose own
 * value is taken there, as the rows put back take them (`withNewValues`,
 * `rowToPutBack`). A new value is never checked where it would not be
 * written.
 */
function valuesReplacingAt(
  place: UniquePlace,
  values: Readonly<Record<string, unknown>>,
  replacing: readonly PlacedConflict[]
): Readonly<Record<string, unknown>> {
  const kept: Record<string, unknown> = {};
  for (const conflict of replacing) {
    if (!Object.prototype.hasOwnProperty.call(values, conflict.field)) continue;
    const here =
      conflict.place === undefined
        ? place.group === undefined && conflict.locale === place.locale
        : conflict.place.table === place.table &&
          Object.entries(conflict.place.key).every(
            ([column, value]) => place.group?.key[column] === value
          );
    if (here) kept[conflict.field] = values[conflict.field];
  }
  return kept;
}

/**
 * The unique fields `place` holds, each with the value it would put back:
 * the new one asked for (a field-group field by its path), or its own.
 * Only the rows that hold the column: a translated field lives in the
 * language rows, not the entry's own.
 */
function uniqueValuesAt(
  place: UniquePlace,
  collection: RestoreCollection,
  values: Readonly<Record<string, unknown>>
): { name: string; value: unknown }[] {
  const names =
    place.group === undefined
      ? uniqueFieldNames(collection.fields, place.locale === undefined)
      : uniqueFieldNames(place.group.fields, false);
  return names
    .filter(name => name in place.row)
    .map(name => {
      const key =
        place.group === undefined ? name : `${place.group.path}.${name}`;
      return {
        name,
        value: Object.prototype.hasOwnProperty.call(values, key)
          ? values[key]
          : keptColumn(place.row, name),
      };
    });
}

/**
 * The row as it goes back: a published entry, or language, comes back as a
 * draft, and taken values are replaced by those asked for.
 */
function rowToPutBack(
  table: string,
  kept: KeptRow,
  collection: RestoreCollection & { slug: string },
  asked: {
    conflicts: readonly PlacedConflict[];
    values: Readonly<Record<string, unknown>>;
  }
): Record<string, unknown> {
  const row = rowGivenBack(kept);
  for (const conflict of asked.conflicts) {
    const place = conflict.place;
    if (
      place !== undefined &&
      place.table === table &&
      Object.entries(place.key).every(
        ([column, value]) => String(row[column]) === value
      ) &&
      Object.prototype.hasOwnProperty.call(asked.values, conflict.field)
    ) {
      row[place.name] = asked.values[conflict.field];
    }
  }
  const companion = `${collection.tableName}${STORAGE_FORMAT.companionSuffix}`;
  if (table === collection.tableName) {
    asDraft(row, "status", collection.lifecycle);
    return withNewValues(row, asked.conflicts, asked.values, undefined);
  }
  if (table === companion) {
    asDraft(row, "_status", collection.lifecycle);
    return withNewValues(
      row,
      asked.conflicts,
      asked.values,
      String(row._locale)
    );
  }
  if (table.startsWith("nextly_")) underSlug(row, collection.slug);
  return row;
}

/**
 * Refuses, before anything is written, one new value given for a field taken
 * in more than one row of a repeatable group: each row's value is unique, so
 * one value cannot go into all of them, and a value is named by its field
 * alone, not by its row.
 */
function refuseOneValueForManyRows(
  taken: readonly PlacedConflict[],
  values: Readonly<Record<string, unknown>>
): void {
  const rows = new Map<string, number>();
  for (const conflict of taken) {
    if (conflict.place === undefined) continue;
    if (!Object.prototype.hasOwnProperty.call(values, conflict.field)) continue;
    const key = `${conflict.field}\u0000${conflict.locale ?? ""}`;
    rows.set(key, (rows.get(key) ?? 0) + 1);
  }
  const many = [...rows]
    .filter(([, count]) => count > 1)
    .map(([key]) => key.split("\u0000")[0]);
  if (many.length === 0) return;
  throw NextlyError.validation({
    errors: [...new Set(many)].map(field => ({
      path: `values.${field}`,
      code: "one_value_many_rows",
      message:
        "This field's value is taken in more than one row of a repeatable group, so one new value cannot go into all of them.",
    })),
  });
}

/** The field groups one field holds: its group, or a dynamic zone's groups. */
function groupSlugsOf(field: {
  type?: unknown;
  component?: unknown;
  components?: unknown;
}): Set<string> {
  const slugs = new Set<string>();
  if (field.type !== STORAGE_FORMAT.fieldType) return slugs;
  if (typeof field.component === "string") slugs.add(field.component);
  if (Array.isArray(field.components)) {
    for (const each of field.components) {
      if (typeof each === "string") slugs.add(each);
    }
  }
  return slugs;
}

/**
 * The field groups each field in `fields` holds, by field name, inside
 * unnamed containers too; a field that holds no group holds none.
 */
function groupsHeldIn(
  fields: readonly RestoreField[]
): Map<string, Set<string>> {
  const held = new Map<string, Set<string>>();
  const walk = (list: readonly unknown[]) => {
    for (const field of list) {
      if (typeof field !== "object" || field === null) continue;
      const { name, fields: nested } = field as {
        name?: unknown;
        fields?: unknown;
      };
      if (typeof name === "string") held.set(name, groupSlugsOf(field));
      if (Array.isArray(nested)) walk(nested);
    }
  };
  walk(fields);
  return held;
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
  const held = new Map<string, Map<string, Set<string>>>();
  for (const kept of record.stored.tables) {
    const slug = slugOf.get(kept.table);
    if (slug === undefined) continue;
    for (const row of kept.rows) {
      const parent = textOf(keptColumn(row, "_parent_table"));
      const field = textOf(keptColumn(row, "_parent_field"));
      const fields = fieldsOf.get(parent);
      if (fields !== undefined && !held.has(parent)) {
        held.set(parent, groupsHeldIn(fields));
      }
      if (held.get(parent)?.get(field)?.has(slug) === true) continue;
      throw NextlyError.conflict({
        message: `A field group of this entry was kept under "${field}", which no longer holds that group (renamed, removed or changed since the delete), so it cannot be restored as it was. It stays in the trash.`,
        logContext: {
          trashId,
          table: kept.table,
          reason: "restore-fields-changed",
        },
      });
    }
  }
}

/** Whether a kept version row is a recovery point (an autosave). */
function isRecoveryPoint(row: KeptRow): boolean {
  const value = keptColumn(row, "isAutosave");
  return value === true || value === 1;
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
  record: TrashRecord,
  collection: RestoreCollection,
  trashId: string
): void {
  if (!collection.lifecycle) return;
  const companion = `${collection.tableName}${STORAGE_FORMAT.companionSuffix}`;
  const published =
    keptRowsOf(record.stored, collection.tableName)
      .slice(0, 1)
      .some(row => keptColumn(row, "status") === PUBLISHED) ||
    keptRowsOf(record.stored, companion).some(
      row => keptColumn(row, "_status") === PUBLISHED
    );
  const pending = keptRowsOf(record.stored, VERSIONS_TABLE).some(
    row => !isRecoveryPoint(row)
  );
  if (!published || !pending) return;
  throw NextlyError.conflict({
    message:
      "This entry was published and has unpublished edits. Restoring it is not available yet; it stays in the trash.",
    logContext: { trashId, reason: "published-with-pending-edits" },
  });
}

/**
 * Every kept row of the entry put back, each as {@link rowToPutBack} gives
 * it, with each relation to a target gone since emptied, and then each
 * language's counter, changer and change time, which its rows were put back
 * without. Answers the fields emptied: in any row, and in the entry's own
 * row or its rows per language, which the restore's event shows.
 */
async function putBackEntryRows(
  tx: TransactionContext,
  deps: RestoreDeps,
  record: TrashRecord,
  collection: RestoreCollection,
  asked: {
    taken: readonly PlacedConflict[];
    values: Readonly<Record<string, unknown>>;
    columns: RelationColumns;
    gone: ReadonlySet<string>;
  }
): Promise<{ cleared: Set<string>; clearedOwn: Set<string> }> {
  const companion = `${collection.tableName}${STORAGE_FORMAT.companionSuffix}`;
  const shown = new Set([collection.tableName, companion]);
  const cleared = new Set<string>();
  const clearedOwn = new Set<string>();
  for (const kept of record.stored.tables) {
    await putBackTable(
      tx,
      deps,
      kept.table,
      kept.rows.map(row => {
        const back = rowToPutBack(
          kept.table,
          row,
          { ...collection, slug: record.scopeSlug },
          { conflicts: asked.taken, values: asked.values }
        );
        for (const field of clearGone(
          kept.table,
          back,
          asked.columns,
          asked.gone
        )) {
          cleared.add(field);
          if (shown.has(kept.table)) clearedOwn.add(field);
        }
        return back;
      })
    );
  }
  await putBackLanguageRevisions(
    tx,
    deps.adapter.getCapabilities().dialect,
    companion,
    record.stored.languageRevisions ?? []
  );
  return { cleared, clearedOwn };
}

/**
 * The entry's own many-to-many links, and what other entries held pointing
 * at it where that still holds; answers how many could not be put back.
 */
async function putBackReferences(
  tx: TransactionContext,
  deps: RestoreDeps,
  record: TrashRecord,
  targetTables: ReadonlyMap<string, string | undefined>,
  holds: (kept: KeptIncoming) => boolean
): Promise<number> {
  let leftOut = 0;
  for (const links of record.stored.links) {
    leftOut += await putBackLinks(
      tx,
      deps.adapter,
      links,
      record.itemId,
      targetTables.get(links.targetSlug)
    );
  }
  return (
    leftOut +
    (await putBackIncoming(
      tx,
      deps.adapter,
      record.stored.incoming ?? [],
      record.itemId,
      holds
    ))
  );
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
 * which a rename since moved the trash record to.
 */
function underSlug(row: Record<string, unknown>, slug: string): void {
  for (const column of ["scopeSlug", "targetSlug", "subjectSlug"]) {
    if (column in row) row[column] = slug;
  }
}

/**
 * The rows of `table` to put back: a media item's use only where the item
 * is still in the library, since its row there is what the use points at,
 * and no row that is there already.
 */
async function rowsStillValid(
  tx: TransactionContext,
  table: string,
  rows: Record<string, unknown>[]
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
  // A field-group row the delete left in place, under a field the
  // collection has since dropped, is there still: it is not written twice.
  if (table.startsWith("nextly_") || rows.some(row => !("id" in row))) {
    return rows;
  }
  const there = await idsPresent(
    tx,
    table,
    rows.map(row => String(row.id))
  );
  return rows.filter(row => !there.has(String(row.id)));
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
      throw NextlyError.conflict({
        message:
          "This entry's collection no longer stores some of what the entry kept (a table it held rows in is gone since the delete), so it cannot be restored as it was. It stays in the trash.",
        logContext: { table, reason: "restore-fields-changed" },
      });
    }
    throw NextlyError.internal({
      logContext: { reason: "restore-table-not-loaded", table },
      cause: error instanceof Error ? error : undefined,
    });
  }
}

/**
 * Put one kept table's rows back. A core table not in the database yet is
 * skipped, as is a table gone since (`putBackRow`).
 */
async function putBackTable(
  tx: TransactionContext,
  deps: RestoreDeps,
  table: string,
  rows: Record<string, unknown>[]
): Promise<void> {
  if (
    table.startsWith("nextly_") &&
    !(await deps.adapter.tableExistsThrough(tx, table))
  ) {
    return;
  }
  for (const row of await rowsStillValid(tx, table, rows)) {
    if (!(await putBackRow(tx, deps, table, row))) return;
  }
}

/** The entry as its created event carries it: as it was, now a draft. */
function documentAsRestored(
  record: TrashRecord,
  restored: {
    lifecycle: boolean;
    cleared: readonly string[];
    taken: readonly TrashConflict[];
    values: Readonly<Record<string, unknown>>;
  }
): Record<string, unknown> {
  const document = { ...record.stored.document };
  if (restored.lifecycle && document.status === PUBLISHED) {
    document.status = DRAFT;
  }
  for (const field of restored.cleared) document[field] = null;
  // The new values that replaced taken ones, as the rows hold them now.
  for (const conflict of restored.taken) {
    if (
      !Object.prototype.hasOwnProperty.call(restored.values, conflict.field)
    ) {
      continue;
    }
    const value = restored.values[conflict.field];
    const place = (conflict as PlacedConflict).place;
    if (place === undefined) {
      if (conflict.field in document) document[conflict.field] = value;
      continue;
    }
    setInGroup(document, place.chain, place.name, value);
  }
  return document;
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
 * field has its own read rule, which no row is there to judge.
 */
function conflictsAnswered(
  collection: string,
  conflicts: readonly TrashConflict[],
  fields: readonly RestoreField[]
): TrashConflict[] {
  return conflicts.map(placed => {
    const { place: _where, ...conflict } = placed as PlacedConflict;
    if (!fieldHasReadRule(collection, conflict.field, fields)) return conflict;
    const { value: _hidden, ...rest } = conflict;
    return rest;
  });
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
): Promise<RestoreEntryResult> {
  // Read on the pool, before the transaction, with the collections it names:
  // their definitions are read on the pool too, never from inside it.
  const first = await readTrashRecord(deps.adapter, input.trashId);
  if (first === undefined || first.kind !== "entry") {
    throw NextlyError.notFound({
      logContext: { trashId: input.trashId, reason: "trash-item-not-found" },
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
        trashId: input.trashId,
        table: ownTable,
        reason: "restore-collection-changed",
      },
    });
  }
  refusePublishedWithPendingEdits(first, collection, input.trashId);
  const groups = await deps.fieldGroups();
  refuseGroupRowsPlacedElsewhere(first, collection, groups, input.trashId);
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
    ...new Set([...targetSlugsOf(columns), ...jsonTargetSlugsOf(jsonColumns)]),
  ]);
  const holds = await incomingStillHolding(
    first.stored.incoming ?? [],
    first.scopeSlug,
    deps.entityFieldsOf
  );
  const values = input.values ?? {};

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
    // Where the entry's own values are taken: where the new ones go.
    const taken = await conflictsOf(tx, record, collection, groups, {});
    // Asked with the new values put in where they go: a value still taken,
    // the entry's own or a new one, is asked for again, and nothing is
    // written.
    const conflicts = await conflictsOf(
      tx,
      record,
      collection,
      groups,
      values,
      taken
    );
    if (conflicts.length > 0) {
      return {
        restored: false,
        conflicts: conflictsAnswered(
          record.scopeSlug,
          conflicts,
          collection.fields
        ),
      };
    }
    refuseOneValueForManyRows(taken, values);
    // Every relation of every row put back whose target is gone since.
    const gone = await goneTargets(tx, record.stored, columns, targetTables);
    const { cleared, clearedOwn } = await putBackEntryRows(
      tx,
      deps,
      record,
      collection,
      { taken, values, columns, gone }
    );
    // And the references kept in a JSON list whose target is gone since,
    // put back as they were and counted.
    const linksLeftOut =
      (await putBackReferences(tx, deps, record, targetTables, holds)) +
      (await danglingJsonReferences(
        tx,
        record.stored,
        jsonColumns,
        targetTables
      ));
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
    // transaction, so it is recorded exactly when the entry is back. The
    // document was kept without its sensitive values.
    // Every language and the shared fields came back, as a create's do.
    await withWriteParts(WHOLE_DOCUMENT, () =>
      recordMutationEvent(tx, {
        type: "entry.created",
        resource: {
          kind: "entry",
          collection: record.scopeSlug,
          id: record.itemId,
        },
        data: documentAsRestored(record, {
          lifecycle: collection.lifecycle,
          cleared: [...clearedOwn],
          taken,
          values,
        }),
        previous: null,
        fields: eventFields,
        actor: input.actor,
        restoredFrom: "trash",
      })
    );
    return {
      restored: true,
      collection: record.scopeSlug,
      id: record.itemId,
      ...(linksLeftOut > 0 || cleared.size > 0
        ? {
            notPutBack: {
              links: linksLeftOut,
              relationsCleared: [...cleared],
            },
          }
        : {}),
    } as const;
  });
}
