/**
 * What a read's `select` means, for every read that takes one.
 *
 * One meaning for a collection's entries and a Single's document, on every
 * door (the Direct API, REST and the operations), which all reach the reads
 * that shape their answers here:
 *
 * - a selection with at least one `true` entry keeps only those fields, and a
 *   `false` entry then leaves its path out too, so a `false` for a field the
 *   `true` entries did not choose changes nothing;
 * - a selection with only `false` entries keeps every field except those;
 * - an empty or absent selection leaves the document whole.
 *
 * The id and the system timestamps are always kept. A selection only ever
 * removes fields from what the read already prepared, so it cannot bring back
 * a field the read's own rules left out.
 *
 * `false` used to be ignored here, so `{ body: false }` returned `body`: the
 * one field the caller had said to leave out.
 *
 * @module shared/lib/field-selection
 */

import { NextlyError } from "../../errors/nextly-error";
import { systemColumnNames } from "../../lib/system-columns";
import { addressableFields } from "../addressable-fields";

import { SYSTEM_TIMESTAMP_KEYS } from "./case-conversion";

/** A read's field selection: field names (or dot paths) to `true` to include them, `false` to leave them out. */
export type FieldSelection = Record<string, boolean>;

/**
 * The paths a selection includes, in the order it names them; empty when it
 * includes none, which leaves every field not named `false`.
 */
export function selectedFieldPaths(
  select: FieldSelection | undefined
): string[] {
  if (!select) return [];
  return Object.entries(select)
    .filter(([, include]) => include)
    .map(([field]) => field);
}

/** The paths a selection leaves out (its `false` entries), in the order it names them. */
export function omittedFieldPaths(
  select: FieldSelection | undefined
): string[] {
  if (!select) return [];
  return Object.entries(select)
    .filter(([, include]) => !include)
    .map(([field]) => field);
}

/**
 * The top-level field names a selection includes: each path's first segment,
 * once each, so `author.name` includes `author`.
 */
export function selectedTopLevelFields(
  select: FieldSelection | undefined
): Set<string> {
  return new Set(selectedFieldPaths(select).map(path => path.split(".")[0]));
}

/**
 * Whether the answer to a read with `select` carries the top-level field
 * `name` at all, by the same rule {@link applyFieldSelection} answers with.
 *
 * For the work a read does per field before it shapes the answer (populating
 * a field group, say): it can skip a field this says is gone, and must do the
 * work for every field this keeps, or the answer would carry it unprepared.
 * A field only partly left out (`author.bio: false`) is still kept.
 */
export function selectionKeepsField(
  select: FieldSelection | undefined,
  name: string
): boolean {
  if (!select) return true;
  const chosen = selectedTopLevelFields(select);
  if (chosen.size > 0 && !chosen.has(name)) return false;
  return select[name] !== false;
}

/**
 * Refuse a selection whose `false` entry names no field of the collection or
 * Single, judged by each path's first segment.
 *
 * A `false` entry exists to keep a field out of the answer, so one that
 * matches nothing (a typo, a renamed field) would hand back the very value
 * the caller meant to leave out while looking like it worked. The known names
 * are the entity's declared fields (found through groups with no name, which
 * store their fields where they sit), `id`, and the system columns a response
 * carries, in either spelling. A system column every response strips (the
 * owner, the last changer) is refused in the same words as a missing field,
 * so a read never tells the two apart.
 *
 * Called by the collection and Single reads before their read hooks, so the
 * Direct API, REST and the operations refuse in the same words.
 */
export function assertOmittedFieldsKnown(
  select: FieldSelection | undefined,
  fields: unknown,
  entity: "collection" | "single"
): void {
  const omitted = omittedFieldPaths(select);
  if (omitted.length === 0) return;
  const known = new Set<string>(["id"]);
  for (const field of addressableFields(fields)) known.add(field.name);
  for (const name of systemColumnNames(
    column => column.appliesTo.includes(entity) && !column.strippedFromResponses
  )) {
    known.add(name);
  }
  const unknown = omitted.filter(path => !known.has(path.split(".")[0]));
  if (unknown.length === 0) return;
  const what = entity === "single" ? "this Single" : "this collection";
  throw NextlyError.validation({
    errors: unknown.map(path => ({
      path: `select.${path}`,
      code: "SELECT_UNKNOWN_FIELD",
      message: `"${path}" is not a field of ${what}, so select cannot leave it out.`,
    })),
    logContext: { reason: "select-unknown-field", entity },
  });
}

/** The keys every answer keeps, whatever the selection says. */
const ALWAYS_KEPT: ReadonlySet<string> = new Set([
  "id",
  ...SYSTEM_TIMESTAMP_KEYS,
]);

/**
 * Apply a field selection to one entry, by the rule in this module's comment.
 *
 * Supports nested paths in dot notation (`author.name`), inside an object and
 * inside each row of a list. The entry passed in is never changed: the answer
 * is a new object wherever it differs.
 *
 * @example
 * ```typescript
 * const entry = { id: '1', title: 'Hello', content: 'World', author: { id: '2', name: 'John' } };
 * applyFieldSelection(entry, { title: true, 'author.name': true });
 * // { id: '1', title: 'Hello', author: { id: '2', name: 'John' } }
 * applyFieldSelection(entry, { content: false });
 * // { id: '1', title: 'Hello', author: { id: '2', name: 'John' } }
 * ```
 */
export function applyFieldSelection(
  entry: Record<string, unknown>,
  select: FieldSelection
): Record<string, unknown> {
  const selectedFields = selectedFieldPaths(select);
  const omitted = omittedFieldPaths(select);

  // Nothing named either way: the document as it is.
  if (selectedFields.length === 0 && omitted.length === 0) {
    return entry;
  }

  // The true entries choose; with none, every field starts in the answer.
  let result =
    selectedFields.length > 0
      ? includedFields(entry, selectedFields)
      : { ...entry };

  // Then each false entry leaves its path out of what was chosen.
  for (const path of omitted) {
    result = withoutPath(result, path.split("."), true);
  }
  return result;
}

/** The entry reduced to the id, the system timestamps and `paths`. */
function includedFields(
  entry: Record<string, unknown>,
  paths: readonly string[]
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  // Always include id
  if (entry.id !== undefined) {
    result.id = entry.id;
  }

  // Always include the system timestamps, for consistency across responses. Taken from the
  // shared list rather than named one by one: this ran BEFORE camelCase conversion and knew
  // only the original two, so a selected read dropped the first-publication marker even when
  // the caller asked for it by name.
  for (const key of SYSTEM_TIMESTAMP_KEYS) {
    if (entry[key] !== undefined) {
      result[key] = entry[key];
    }
  }

  for (const fieldPath of paths) {
    if (fieldPath === "id") {
      // Already handled above
      continue;
    }

    if (fieldPath.includes(".")) {
      selectNestedPath(entry, result, fieldPath);
    } else if (entry[fieldPath] !== undefined) {
      // Simple field selection
      result[fieldPath] = entry[fieldPath];
    }
  }

  return result;
}

/**
 * `record` without the value at `segments`, copied along the path so the
 * caller's objects are never changed. Inside a list the path is left out of
 * each row. An `id` is never left out: the document's own (and its system
 * timestamps) at the top level, and a nested object's, which an included path
 * keeps too.
 */
function withoutPath(
  record: Record<string, unknown>,
  segments: readonly string[],
  topLevel: boolean
): Record<string, unknown> {
  const [head, ...rest] = segments;
  if (!Object.prototype.hasOwnProperty.call(record, head)) return record;

  if (rest.length === 0) {
    if (head === "id" || (topLevel && ALWAYS_KEPT.has(head))) return record;
    const { [head]: _left, ...kept } = record;
    return kept;
  }

  const value = record[head];
  if (Array.isArray(value)) {
    return {
      ...record,
      [head]: value.map(item =>
        isRecord(item) ? withoutPath(item, rest, false) : item
      ),
    };
  }
  if (isRecord(value)) {
    return { ...record, [head]: withoutPath(value, rest, false) };
  }
  return record;
}

/** Whether a value is an object a path can descend into. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Copy one dot path (e.g. "author.name") from `entry` into `result`. */
function selectNestedPath(
  entry: Record<string, unknown>,
  result: Record<string, unknown>,
  fieldPath: string
): void {
  const [parentField, ...childParts] = fieldPath.split(".");
  const childPath = childParts.join(".");

  if (entry[parentField] === undefined || entry[parentField] === null) {
    return;
  }
  const parentValue = entry[parentField];

  // Handle array of objects (e.g., hasMany relationships)
  if (Array.isArray(parentValue)) {
    if (!result[parentField]) {
      result[parentField] = parentValue.map(() => ({}));
    }
    parentValue.forEach((item, index) => {
      if (typeof item === "object" && item !== null) {
        const itemRecord = item as Record<string, unknown>;
        const resultArray = result[parentField] as Record<string, unknown>[];
        // Always include id in nested objects
        if (itemRecord.id !== undefined) {
          resultArray[index].id = itemRecord.id;
        }
        // Get nested value using child path
        const nestedValue = getNestedValue(itemRecord, childPath);
        if (nestedValue !== undefined) {
          setNestedValue(resultArray[index], childPath, nestedValue);
        }
      }
    });
    return;
  }
  // Handle single object (e.g., hasOne relationship)
  if (typeof parentValue === "object") {
    const parentRecord = parentValue as Record<string, unknown>;
    if (!result[parentField]) {
      result[parentField] = {};
      // Always include id in nested objects
      if (parentRecord.id !== undefined) {
        (result[parentField] as Record<string, unknown>).id = parentRecord.id;
      }
    }
    const nestedValue = getNestedValue(parentRecord, childPath);
    if (nestedValue !== undefined) {
      setNestedValue(
        result[parentField] as Record<string, unknown>,
        childPath,
        nestedValue
      );
    }
  }
}

/**
 * Get a nested value from an object using dot notation path.
 *
 * @param obj - Source object
 * @param path - Dot-separated path (e.g., "author.name")
 * @returns The nested value or undefined
 */
function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let current: unknown = obj;

  for (const part of parts) {
    if (current === null || current === undefined) {
      return undefined;
    }
    if (typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }

  return current;
}

/**
 * Set a nested value in an object using dot notation path.
 *
 * @param obj - Target object to modify
 * @param path - Dot-separated path (e.g., "author.name")
 * @param value - Value to set
 */
function setNestedValue(
  obj: Record<string, unknown>,
  path: string,
  value: unknown
): void {
  const parts = path.split(".");
  let current = obj;

  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (current[part] === undefined || current[part] === null) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }

  current[parts[parts.length - 1]] = value;
}
