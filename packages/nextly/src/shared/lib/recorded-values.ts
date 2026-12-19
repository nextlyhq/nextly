/**
 * A recorded version's values, read in their fields' types.
 *
 * A document's first version used to be recorded from the row its insert
 * returned, in whatever form the database's driver gave it: a checkbox as 1 or
 * 0, a decimal as its text. Later versions hold `true` and `12.5`. A recorded
 * version is never rewritten, so one that holds the earlier form is read as a
 * later one would have recorded it.
 *
 * @module shared/lib/recorded-values
 */

import { normalizeStoredValue } from "./normalize-stored-value";
import { storageTypeToken } from "./plugin-storage";
import { topLevelFields, type PlacedField } from "./top-level-fields";

/** What reading a recorded value needs of its field. */
type RecordedField = PlacedField & { hasMany?: boolean };

/** A decimal column's value as a driver hands it over: digits, and no exponent. */
const DECIMAL_TEXT = /^-?\d+(\.\d+)?$/;

/**
 * Whether a value is one a driver gives for this field's column and no version
 * otherwise holds. Everything else is left as recorded: a value already in its
 * type, an empty one, a number field's `0`, a many-valued list, a plugin's
 * type, and anything a write should still refuse.
 */
function isDriverForm(field: RecordedField, value: unknown): boolean {
  switch (storageTypeToken(field)) {
    case "checkbox":
    case "boolean":
      return value === 1 || value === 0;
    case "number":
      return (
        field.hasMany !== true &&
        typeof value === "string" &&
        DECIMAL_TEXT.test(value)
      );
    default:
      return false;
  }
}

/**
 * The snapshot's top-level values as a later version would have recorded them.
 * Values inside a group, a repeater or a field group never took the driver's
 * form: they are stored as JSON, or read back through typed columns.
 */
export function withRecordedTypes(
  snapshot: Record<string, unknown>,
  fields: readonly RecordedField[]
): Record<string, unknown> {
  const read = { ...snapshot };
  for (const [name, field] of topLevelFields(fields)) {
    if (!isDriverForm(field, read[name])) continue;
    read[name] = normalizeStoredValue(
      { ...field, type: storageTypeToken(field) ?? field.type },
      read[name]
    );
  }

  return read;
}
