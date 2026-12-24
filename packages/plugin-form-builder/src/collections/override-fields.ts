/**
 * A collection's fields once a host's override has been applied: the one
 * place both of the plugin's collections (`forms`, `form-submissions`) read
 * `formOverrides.fields` and `formSubmissionOverrides.fields`.
 *
 * @module collections/override-fields
 */
import type { FieldConfig } from "nextly";

import type { CollectionOverrides } from "../types";

/**
 * The collection's fields with the host's override applied, in either
 * documented style: a list is appended to the collection's own fields; a
 * function is given them (a copy, so it can't change the plugin's list) and
 * its answer is the whole list. No override leaves them as they are.
 */
export function withOverrideFields(
  ownFields: readonly FieldConfig[],
  override: CollectionOverrides["fields"]
): FieldConfig[] {
  if (typeof override === "function") {
    return override({ defaultFields: [...ownFields] });
  }
  return Array.isArray(override) ? [...ownFields, ...override] : [...ownFields];
}
