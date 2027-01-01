/**
 * What the first version of a document holds of its row.
 *
 * Every later version holds the row's values as the database gives them back,
 * so the first one does too: an unchanged checkbox, date or empty text then
 * has one form in both, and is no change to a comparison of the two. Groups,
 * lists and field groups are recorded as they were written.
 *
 * @module domains/versions/first-version-values
 */
import { addressableFields } from "../../shared/addressable-fields";
import { isFieldGroupFieldType } from "../field-groups/storage/field-group-field-type";

type Row = Record<string, unknown>;

/** The names of a document's groups, lists and field groups. */
export function containerNamesOf(fields: readonly unknown[]): Set<string> {
  return new Set(
    addressableFields(fields).flatMap(({ name, type }) =>
      name !== undefined &&
      (type === "group" || type === "repeater" || isFieldGroupFieldType(type))
        ? [name]
        : []
    )
  );
}

/**
 * The row a first version records: `stored`, the row read back in the read
 * shape, with its groups, lists and field groups as `written` holds them.
 */
export function firstVersionRow(
  stored: Row,
  written: Row,
  fields: readonly unknown[]
): Row {
  const containers = containerNamesOf(fields);
  const own = (row: Row, held: boolean) =>
    Object.entries(row).filter(([name]) => containers.has(name) === held);
  return Object.fromEntries([...own(stored, false), ...own(written, true)]);
}
