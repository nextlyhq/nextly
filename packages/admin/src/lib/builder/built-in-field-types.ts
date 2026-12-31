/**
 * Every built-in field type: the field catalog's, whether the Builder offers
 * it or not. Its own module, with nothing but the catalog behind it, so the
 * entry form's field renderer can ask it without loading the Builder.
 *
 * @module lib/builder/built-in-field-types
 */
import { FIELD_TYPE_CATALOG } from "nextly/field-catalog";

/** Every built-in field type, whether the Builder offers it or not. */
export const BUILT_IN_FIELD_TYPES: ReadonlySet<string> = new Set(
  FIELD_TYPE_CATALOG.map(entry => entry.type)
);
