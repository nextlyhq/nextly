/**
 * The order a group deleted together is put back in: the deleted entry and
 * every entry a cascade took with it, each after the entries its required
 * relations name, since a required relation's column may take no empty value
 * to fill in later.
 *
 * One answer for two callers. The delete asks it before removing anything and
 * refuses a group no order can put back (required relations that name each
 * other), so the trash never keeps what it could not restore. The restore
 * follows it.
 *
 * @module domains/trash/put-back-order
 */
import type { KeptRow } from "../../schemas/trash";
import { fieldsStoredOnRow } from "../schema/services/field-column-descriptor";

import { keptColumn } from "./kept-values";
import { idHeld, targetKey, type RelationColumns } from "./restore-relations";

/** An entry of the group: its key ({@link targetKey}), and the keys its required relations name. */
export interface PutBackNode<T> {
  item: T;
  key: string;
  needs: readonly string[];
}

/** The order, or, where none puts every entry after what it requires, the entries no order can place. */
export type PutBackOrder<T> = { order: T[] } | { cycle: T[] };

/**
 * The names of the fields on an entry's own row that must hold a value: read
 * through the same walk its columns are built from (`fieldsStoredOnRow`), so
 * a required field inside a group with no name, stored on the row, counts as
 * its relation column does.
 */
export function requiredFieldsOf(
  fields: readonly { name?: unknown; required?: unknown }[]
): ReadonlySet<string> {
  return new Set(
    fieldsStoredOnRow(fields).flatMap(field =>
      field.required === true && typeof field.name === "string"
        ? [field.name]
        : []
    )
  );
}

/**
 * The entries the required relations of an entry's own row name, by
 * {@link targetKey}: `rows` are its own table's rows, `columns` its relation
 * columns by table, `required` its fields that must hold a value.
 */
export function requiredTargets(
  own: { table: string; rows: readonly KeptRow[] } | undefined,
  columns: RelationColumns,
  required: ReadonlySet<string>
): string[] {
  const targets = own === undefined ? undefined : columns.get(own.table);
  if (own === undefined || targets === undefined) return [];
  return own.rows.flatMap(row =>
    [...targets].flatMap(([column, { field, slug }]) => {
      const id = required.has(field)
        ? idHeld(keptColumn(row, column))
        : undefined;
      return id === undefined ? [] : [targetKey(slug, id)];
    })
  );
}

/**
 * `nodes` in an order to put them back in: each after the entries of the group
 * its required relations name, otherwise in the order given. A relation to an
 * entry outside the group, or to the entry itself, asks nothing of the order.
 * Where required relations name each other, no order puts them back, and the
 * entries left unplaced are answered instead.
 */
export function putBackOrder<T>(
  nodes: readonly PutBackNode<T>[]
): PutBackOrder<T> {
  const inGroup = new Set(nodes.map(node => node.key));
  const placed = new Set<string>();
  const order: T[] = [];
  let left = [...nodes];
  while (left.length > 0) {
    const next = left.find(node =>
      node.needs.every(
        key => key === node.key || !inGroup.has(key) || placed.has(key)
      )
    );
    if (next === undefined) return { cycle: left.map(node => node.item) };
    order.push(next.item);
    placed.add(next.key);
    left = left.filter(node => node !== next);
  }
  return { order };
}
