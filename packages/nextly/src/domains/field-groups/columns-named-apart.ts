/**
 * The columns of a field group's own table whose names are not their fields' declared names
 * (`card_note` for `cardNote`, `title` for a field an older schema declares as `Title`), told by
 * the function that names the columns.
 *
 * @module domains/field-groups/columns-named-apart
 */

import { addressableFields } from "../../shared/addressable-fields";
import { storedAtThisLevel } from "../../shared/lib/field-level-registry";
import { toSnakeCase } from "../schema/field-rules";

import { COMPONENT_META_KEYS } from "./services/field-group-utils";

/**
 * The column a field called `name` is stored in where it is called something else; undefined where
 * the two are one, or the column's name says something of the instance itself.
 */
export function columnApartFrom(name: string): string | undefined {
  const column = toSnakeCase(name);
  return column === name || COMPONENT_META_KEYS.has(column)
    ? undefined
    : column;
}

/** Those of a field group's `fields`, as its table holds them: a group with no name opened. */
export function columnsNamedApart(fields: readonly unknown[]): string[] {
  return addressableFields(fields, { descendInto: storedAtThisLevel }).flatMap(
    ({ name }) => {
      const column =
        typeof name === "string" ? columnApartFrom(name) : undefined;
      return column === undefined ? [] : [column];
    }
  );
}
