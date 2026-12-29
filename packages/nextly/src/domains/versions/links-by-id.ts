/**
 * The links of a document held as one value, each by the id it names.
 *
 * A working draft and a version hold the whole document, field groups included. Each relationship
 * and upload a read follows is named by its id: where a draft or a version is stored, and where one
 * is read.
 *
 * @module domains/versions/links-by-id
 */
import type { FieldConfig } from "../../collections/fields/types";
import { addressableFields } from "../../shared/addressable-fields";
import { instanceFields } from "../../shared/lib/password-fields";
import { isPlainObject } from "../../shared/lib/plain-copy";
import { normalizeRelationshipItem } from "../collections/services/collection-utils";
import { extractFieldGroupReferences } from "../field-groups/storage/field-group-field-type";

type Values = Record<string, unknown>;

/** The fields of the field group `slug` names, or undefined where it is not known. */
export type FieldGroupFieldsOf = (
  slug: string
) => readonly FieldConfig[] | undefined;

/** Names each link of a document of known fields by its id (`withLinksById`). */
export type LinksById = (document: Values) => Values;

/** Whether a field's links name their collection beside the id, as `{ relationTo, value }`. */
function namesCollections(field: FieldConfig): boolean {
  const { relationTo, options } = field as {
    relationTo?: unknown;
    options?: { target?: unknown };
  };
  return Array.isArray(relationTo) || Array.isArray(options?.target);
}

/**
 * One link by its id. A value that names no id says nothing of which entry it means, so it is left
 * as it is.
 */
function linkById(link: unknown, several: boolean): unknown {
  if (!isPlainObject(link)) return link;
  const reduced = normalizeRelationshipItem(link, several);
  if (typeof reduced === "string") return reduced;
  if (!isPlainObject(reduced) || typeof reduced.value !== "string") return link;
  return Object.keys(link).length === 2 && link.value === reduced.value
    ? link
    : reduced;
}

/** `value`, or each item of a list, through `rewrite`; the same list where nothing changes. */
function eachOf(value: unknown, rewrite: (item: unknown) => unknown): unknown {
  if (!Array.isArray(value)) return rewrite(value);
  const items = value.map(rewrite);
  return items.some((item, at) => item !== value[at]) ? items : value;
}

/** A container's value through `rewrite`, read and kept as JSON text where it is held as that. */
function inContainer(
  value: unknown,
  rewrite: (row: Values) => Values
): unknown {
  let held = value;
  if (typeof value === "string") {
    try {
      held = JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  }
  const next = eachOf(held, row => (isPlainObject(row) ? rewrite(row) : row));
  if (next === held) return value;
  return typeof value === "string" ? JSON.stringify(next) : next;
}

/** One field's value with its links by id, told by what the field is and never by the value. */
function fieldValue(
  value: unknown,
  field: FieldConfig,
  fieldsOf: FieldGroupFieldsOf
): unknown {
  if (field.type === "relationship" || field.type === "upload") {
    const several = namesCollections(field);
    return eachOf(value, link => linkById(link, several));
  }
  if (field.type === "group" || field.type === "repeater") {
    // A read's links are followed as far as here (`expandRelationships`), and a draft names by id
    // what a read follows.
    return inContainer(value, row =>
      withLinksById(row, field.fields as FieldConfig[], () => undefined)
    );
  }
  const references = extractFieldGroupReferences(field);
  if (references.single === undefined && references.many === undefined) {
    return value;
  }
  return inContainer(value, instance => {
    // An instance is read by the field group it was stored with.
    const own = instanceFields<FieldConfig>(instance, references, {
      reach: { fieldsOf, direct: true },
      untypedZoneRows: "unknown",
    });
    return own ? withLinksById(instance, own, fieldsOf) : instance;
  });
}

/**
 * `document` with each link by its id, in its groups, its repeaters and its field groups, but not in
 * a field group held in a group or a repeater. `document` is never changed, and is handed back
 * itself where every such link is by id already. The fields `asSent` names hold what a save sent, and
 * stay as they are.
 */
export function withLinksById(
  document: Values,
  fields: readonly FieldConfig[],
  fieldsOf: FieldGroupFieldsOf,
  asSent?: ReadonlySet<string>
): Values {
  const changed: Values = {};
  for (const field of addressableFields(fields) as unknown as FieldConfig[]) {
    const name = "name" in field ? field.name : undefined;
    if (!name || !Object.hasOwn(document, name) || asSent?.has(name)) continue;
    const next = fieldValue(document[name], field, fieldsOf);
    if (next !== document[name]) changed[name] = next;
  }
  return Object.keys(changed).length > 0
    ? { ...document, ...changed }
    : document;
}
