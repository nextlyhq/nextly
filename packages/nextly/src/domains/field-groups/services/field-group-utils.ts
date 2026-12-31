import type { FieldConfig } from "../../../collections/fields/types";
import { isVirtualField } from "../../../collections/fields/virtual";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import { parsedValue } from "../../../shared/lib/json-column-value";
import { parsePgTextArray } from "../../../shared/lib/pg-text-array";
import {
  classifyFieldKind,
  componentRelationshipStoresJson,
  type SupportedDialect,
  usesJunctionTable,
} from "../../schema/services/field-column-descriptor";
import { isFieldGroupFieldType } from "../storage/field-group-field-type";
import { fieldGroupTypeKeys } from "../storage/field-group-type-key";

/**
 * Default relationship expansion depth for component data.
 */
export const DEFAULT_COMPONENT_DEPTH = 2;

/**
 * Internal/system columns that are stripped during deserialization.
 */
export const POPULATE_INTERNAL_COLUMNS: ReadonlySet<string> = new Set([
  STORAGE_FORMAT.columns.parentId,
  STORAGE_FORMAT.columns.parentTable,
  STORAGE_FORMAT.columns.parentField,
  STORAGE_FORMAT.columns.order,
  STORAGE_FORMAT.columns.type,
]);

/**
 * Meta properties on incoming component data that are not serialized as table columns.
 */
export const COMPONENT_META_KEYS: ReadonlySet<string> = new Set([
  "id",
  // Every spelling of the discriminator, not just the one written today. This set decides what
  // counts as metadata rather than authored data, so a spelling missing from it is treated as a
  // field the caller meant to store — which is the opposite of the intent for a key that only
  // ever announced the instance's type.
  ...fieldGroupTypeKeys,
  STORAGE_FORMAT.columns.order,
  STORAGE_FORMAT.columns.parentId,
  STORAGE_FORMAT.columns.parentTable,
  STORAGE_FORMAT.columns.parentField,
  STORAGE_FORMAT.columns.type,
  "createdAt",
  "updatedAt",
  "created_at",
  "updated_at",
]);

/**
 * A single component instance row as stored in the component data table.
 */
export interface ComponentRow {
  id: string;
  _parent_id: string;
  _parent_table: string;
  _parent_field: string;
  _order: number;
  /**
   * The discriminator column is admitted by the index signature, not declared.
   *
   * Declaring it would fix one spelling into the type while the storage migration renames the
   * column, so the declaration would describe a migrated table incorrectly — and it bought no
   * narrowing that the index signature does not already give, since every reader addresses the
   * column through `STORAGE_FORMAT.columns.type` rather than by writing the name.
   *
   * The sibling columns stay declared because the migration does not rename them.
   */
  created_at: string;
  updated_at: string;
  [key: string]: unknown;
}

/**
 * Input data for a single component instance.
 */
export interface ComponentInstanceData {
  id?: string;
  /**
   * The type discriminator is reached through `readFieldGroupType`, not declared here.
   *
   * Naming the key in this shape would fix ONE spelling into the type, and the storage migration
   * renames it — so the declaration would go stale exactly when a document could carry either
   * one. The index signature below already admits it; the accessor is what knows which.
   */
  [key: string]: unknown;
}

/**
 * Whether a component field is stored in a column of the component's own row.
 *
 * Not the descriptor's `fieldProducesColumn`, deliberately: that rule also
 * gives a many-to-many relationship no column, because a collection keeps its
 * links in a junction table. A component has no junction, so such a field is
 * stored on the instance row like any other relationship value. Only a virtual
 * field (which stores nothing) and a nested field group (which has its own
 * table) have no column here. The DDL, the runtime tables, the ALTER plan and
 * the row serializer all ask this one question.
 */
export function componentFieldHasColumn(field: {
  type?: unknown;
  options?: unknown;
  virtual?: unknown;
}): boolean {
  return !isVirtualField(field) && !isFieldGroupFieldType(field.type);
}

export function toSnakeCase(name: string): string {
  return name
    .replace(/([A-Z])/g, "_$1")
    .toLowerCase()
    .replace(/^_/, "");
}

export function toCamelCase(name: string): string {
  return name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/**
 * The field types whose value is JSON although no JSON column says so: rich text is a document in a
 * long text column, `component` is an earlier name of a field group held inline, and a blocks field
 * (one page document) is known here before the plugin that declares its storage is loaded.
 */
const JSON_BY_TYPE: ReadonlySet<string> = new Set([
  "richText",
  "component",
  "blocks",
]);

/**
 * Whether a component field's value is written as JSON text and parsed when it is read.
 *
 * Asked of the column descriptor, which decides the column the table has: whatever it stores as
 * JSON is written as JSON, a contributed type by the storage it declares. A list kept beside it (the
 * types, spelled out a second time) once left out chips and a number of several values, and a save
 * handed the database a list it can't take.
 */
export function shouldTreatAsJson(field: FieldConfig): boolean {
  const asStored = field as unknown as FieldDefinition;
  if (JSON_BY_TYPE.has(field.type)) return true;
  if (classifyFieldKind(asStored, "fieldGroup") === "json") return true;

  // A select and a text of several values hold a JSON list in a text column.
  if (
    (field.type === "select" || field.type === "text") &&
    "hasMany" in field &&
    field.hasMany
  ) {
    return true;
  }

  // A relation holding a list on the component row — hasMany, several targets, or a many-to-many,
  // which a component keeps on its row — is a JSON column. The creating SQL, the runtime table and
  // the desired schema ask the same rule.
  return componentRelationshipStoresJson(field);
}

/**
 * A component many-to-many's decoded value, read as the list it always is.
 *
 * The column holds a JSON list, but a row can still carry a single id: one saved as a bare value
 * rather than a list, or a row written before the column held lists, which on SQLite is never
 * converted because its column type does not change. Either is one reference, so it reads as a
 * one-item list rather than handing the caller a string where every other row gives an array.
 *
 * A string starting with `{` is left as it is: that is a PostgreSQL array literal in a `text` column
 * its owner has not converted yet, and reading it as one id would misread it.
 */
export function asComponentReferenceList(
  field: FieldConfig,
  value: unknown
): unknown {
  if (!usesJunctionTable(field)) return value;
  if (typeof value === "string" && !value.trimStart().startsWith("{")) {
    return [value];
  }
  return value;
}

/** Whether a component field holds a list of plain values, which its column keeps as one JSON list. */
export function holdsListOfValues(field: FieldConfig): boolean {
  return (
    field.type === "chips" ||
    ((field.type === "number" || field.type === "text") &&
      "hasMany" in field &&
      field.hasMany === true)
  );
}

/**
 * A list of plain values as the list it is, in every form a column or a document's history holds it.
 *
 * It is written as one JSON list. An earlier save handed the database the bare list instead, and
 * what stands there since depends on the driver: PostgreSQL kept its own array literal in a text
 * column (`{"a","b"}`), and an empty object in a JSON column for an empty list; the others kept a
 * list of one as that one item. A single text also stands bare, on every database, where the field
 * held one value before it was set to hold several.
 *
 * A bare item is a list of one. Texts and chips are lists of texts, so it is the text it was typed
 * as (`5`, `true`), never what it would parse to; a number is its number. An empty text and `null`
 * hold no item. A bare text can't be told from a list where it is written as one, and reads as the
 * list: a JSON list (`["a"]`) and an empty JSON text (`""`), and on PostgreSQL an array literal
 * (`{a}`).
 *
 * A number is left as it is on PostgreSQL and MySQL: there it stands only in the scalar column a
 * field group's table had for these numbers before 0.0.2-alpha.77, which takes no list back.
 */
export function asListOfValues(
  field: FieldConfig,
  value: unknown,
  dialect: SupportedDialect
): unknown {
  if (!holdsListOfValues(field) || Array.isArray(value)) return value;
  if (value === undefined || value === null || value === "") return value;
  if (typeof value === "object") {
    const empty = Object.keys(value).length === 0;
    return empty && dialect === "postgresql" ? [] : value;
  }
  const read = typeof value === "string" ? parsedValue(value) : value;
  // An empty text is written as JSON too, so it comes back as `""`.
  if (Array.isArray(read) || read === "") return read;
  if (field.type !== "number") return bareTextAsList(value, dialect);
  return typeof read === "number" && dialect === "sqlite" ? [read] : value;
}

/** The texts of a bare value: PostgreSQL's own literal taken apart, any other the one item it is. */
function bareTextAsList(value: unknown, dialect: SupportedDialect): string[] {
  if (typeof value !== "string") return [JSON.stringify(value)];
  const items = dialect === "postgresql" ? parsePgTextArray(value) : null;
  return items ?? [value];
}

/**
 * The value a JSON-backed component field holds, from what its column gives: the text parsed, where
 * the database keeps JSON as text, and a list of plain values as `asListOfValues` reads it.
 */
export function storedJsonValue(
  field: FieldConfig,
  value: unknown,
  dialect: SupportedDialect
): unknown {
  if (holdsListOfValues(field)) return asListOfValues(field, value, dialect);
  if (typeof value !== "string") return value;
  const read = parsedValue(value);
  // Text that is no JSON is what the field holds.
  return read === undefined ? value : read;
}

/**
 * A component's fields as relationship expansion must read them: a many-to-many as the row-backed
 * `hasMany` list it is on a component.
 *
 * Expansion fetches a field marked `relationType: "manyToMany"` from its junction table, which is
 * where a collection keeps those links. A component has none: its ids are on the instance row, so
 * the same field reads them from the row. Its target is the one it names in `options.target`, which
 * a many-to-many prefers to any `relationTo` beside it; that preference is tied to the many-to-many
 * marker cleared here, so the target is carried into `relationTo`. Every other field is passed
 * through unchanged.
 */
export function asRowBackedRelationFields(
  fields: readonly FieldConfig[]
): FieldConfig[] {
  return fields.map(field => {
    if (!usesJunctionTable(field)) return field;
    const options = (field as { options?: Record<string, unknown> }).options;
    const target = options?.target;
    return {
      ...field,
      hasMany: true,
      ...(target !== undefined ? { relationTo: target } : {}),
      options: { ...options, relationType: undefined },
    } as unknown as FieldConfig;
  });
}
