/**
 * The field names a read's `select` may use on a collection or Single.
 *
 * Kept here, beside the `select` parameter's reader and writer, so a caller in
 * the browser asks the same question the server judges a selection by:
 * `nextly/query` is client-safe, and so is this module (the field walk and the
 * system column list import nothing at run time).
 *
 * @module query/selectable-fields
 */

import { DOCUMENT_VERSION_KEY, systemColumnNames } from "../lib/system-columns";
import { addressableFields } from "../shared/addressable-fields";

/**
 * The top-level names a selection may use on a collection or Single: its
 * declared fields (found through groups with no name, which store their fields
 * where they sit), `id`, and the system columns a response carries, in either
 * spelling, and the version every versioned answer carries (`_rev`). A system
 * column counts whether or not this entity uses it (a
 * `status` on a collection without a publish lifecycle): its name is reserved,
 * so it can never mean anything else. A column every response strips (the
 * owner, the last changer) is not among them.
 *
 * The one answer to "may a read name this field", for the server's refusal and
 * for any caller that must ask only for fields an entity has.
 *
 * @experimental
 */
export function selectableFieldNames(
  fields: unknown,
  entity: "collection" | "single"
): ReadonlySet<string> {
  // `_rev` too: every versioned answer carries it (attached after the
  // selection), and the name can mean nothing but the document's version.
  const known = new Set<string>(["id", DOCUMENT_VERSION_KEY]);
  // The walk returns named fields only; the guard says so to the type.
  for (const field of addressableFields(fields)) {
    if (typeof field.name === "string") known.add(field.name);
  }
  for (const name of systemColumnNames(
    column => column.appliesTo.includes(entity) && !column.strippedFromResponses
  )) {
    known.add(name);
  }
  return known;
}
