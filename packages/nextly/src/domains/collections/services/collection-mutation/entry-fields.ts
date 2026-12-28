/**
 * An entry's fields as a write reads them: their names, its many-to-many fields, and an id
 * the caller supplied for a create.
 */

import type { FieldDefinition } from "@nextly/schemas/dynamic-collections";

import { fieldsStoredOnRow } from "../../../schema/services/field-column-descriptor";
import { collectionDbOptions } from "../collection-id";

/** The names of the fields an entry stores (`fieldsStoredOnRow`). */
export function fieldNamesOf(fields: FieldDefinition[]): string[] {
  return fieldsStoredOnRow(fields).flatMap(field =>
    typeof field.name === "string" ? [field.name] : []
  );
}

/**
 * The fields whose links a junction table keeps: a many-to-many built in the
 * Schema Builder. A code-first `hasMany` is a JSON value on the row instead.
 */
export function manyToManyFieldsOf(
  fields: FieldDefinition[]
): FieldDefinition[] {
  return fields.filter(
    field =>
      field.type === "relationship" &&
      field.options?.relationType === "manyToMany"
  );
}

/**
 * The id a create will be stored under, where the CALLER chose it.
 *
 * A collection that accepts client ids (`db.allowIdOnCreate`) stores the one
 * supplied, so a validator judging the new entry against rows that already name
 * that id — a component a page places before it exists — has to know it. Any
 * other create mints its id in the write, and nothing can name it yet. The
 * shape of a supplied id is the insert's own check (`resolveEntryId`).
 */
export function suppliedCreateId(
  mode: "create" | "update",
  collectionName: string,
  data: Record<string, unknown>
): string | undefined {
  if (mode !== "create") return undefined;
  if (collectionDbOptions(collectionName).allowIdOnCreate !== true) {
    return undefined;
  }
  return typeof data.id === "string" && data.id !== "" ? data.id : undefined;
}
