/**
 * The schema part as the archive writes it: each collection, Single and field
 * group the file came from, described by its registry row.
 *
 * A field definition carries its default value, and a default can hold a
 * password: a password field's own default, or one inside the default of a
 * group, a repeater or a field group whose fields hold a password field. None
 * of them leaves the site. Each default is stripped by the walk that strips a
 * password from a document read (`stripPasswordFieldValues`), so the schema
 * part and a read cannot disagree about where a password can sit.
 *
 * @module domains/data/archive/site/schema-part
 */
import {
  stripPasswordFieldValues,
  type FieldGroupReach,
  type NamedField,
} from "../../../../shared/lib/password-fields";

import { jsonOf } from "./core-rows";

/** One registry row, as each of the three registries answers it. */
export interface RegistryRecord {
  slug: string;
  tableName: string;
  fields: unknown;
  localized?: boolean | null;
  status?: boolean | null;
  versions?: unknown;
  schemaHash?: string | null;
}

/** Whether a value is a field definition the password walk can read. */
function isNamedField(value: object): value is NamedField {
  return (
    "type" in value &&
    typeof value.type === "string" &&
    (!("fields" in value) ||
      value.fields === undefined ||
      Array.isArray(value.fields))
  );
}

/** A registry row's field definitions, each as JSON. */
function fieldsOf(record: RegistryRecord): unknown[] {
  return Array.isArray(record.fields)
    ? record.fields.map(field => jsonOf(field))
    : [];
}

/**
 * Where a default's field-group instances are read from: the site's field
 * groups, by slug. A default is the site's own value rather than a writer's,
 * so an instance in it is read as a snapshot's is (`direct`).
 */
function fieldGroupReach(
  fieldGroups: readonly RegistryRecord[]
): FieldGroupReach {
  const bySlug = new Map<string, NamedField[]>(
    fieldGroups.map(group => [
      group.slug,
      fieldsOf(group).filter(
        (field): field is NamedField =>
          typeof field === "object" && field !== null && isNamedField(field)
      ),
    ])
  );
  return { fieldsOf: slug => bySlug.get(slug), direct: true };
}

/**
 * A field's default without the passwords it holds, at any depth: walked as
 * the value of a document holding that one field, so it is read by the
 * field's own type and fields. `undefined` when nothing of it may stay: a
 * password field's own default, or a field group's the walk cannot read.
 */
function defaultWithoutPasswords(
  field: NamedField,
  value: unknown,
  reach: FieldGroupReach
): unknown {
  const holder: Record<string, unknown> = { value };
  stripPasswordFieldValues(holder, [{ ...field, name: "value" }], reach);
  return holder.value;
}

/**
 * Field definitions without a password in any default, at any depth. A
 * default is a value, not definitions, so it is stripped by the field it
 * belongs to rather than walked as definitions. The definitions are a JSON
 * copy (`jsonOf`), so the strip changes nothing the registry holds.
 */
function withoutPasswordDefaults(
  value: unknown,
  reach: FieldGroupReach
): unknown {
  if (Array.isArray(value)) {
    return value.map(each => withoutPasswordDefaults(each, reach));
  }
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      key === "defaultValue" ? inner : withoutPasswordDefaults(inner, reach),
    ])
  );
  if (!("defaultValue" in out) || !isNamedField(out)) return out;
  const kept = defaultWithoutPasswords(out, out.defaultValue, reach);
  if (kept === undefined) delete out.defaultValue;
  else out.defaultValue = kept;
  return out;
}

/**
 * A registry row as the schema part describes it; checked against the part's
 * schema when it is written.
 */
function describe(
  record: RegistryRecord,
  reach: FieldGroupReach
): Record<string, unknown> {
  return {
    slug: record.slug,
    schemaHash: record.schemaHash ?? null,
    localized: record.localized === true,
    status: record.status === true,
    versions: Boolean(record.versions),
    fields: fieldsOf(record).map(field =>
      withoutPasswordDefaults(field, reach)
    ),
  };
}

/** The schema part's value: the collections, Singles and field groups, described. */
export function schemaPart(registries: {
  readonly collections: readonly RegistryRecord[];
  readonly singles: readonly RegistryRecord[];
  readonly fieldGroups: readonly RegistryRecord[];
}): Record<string, unknown> {
  const reach = fieldGroupReach(registries.fieldGroups);
  return {
    collections: registries.collections.map(record => describe(record, reach)),
    singles: registries.singles.map(record => describe(record, reach)),
    fieldGroups: registries.fieldGroups.map(record => describe(record, reach)),
  };
}
