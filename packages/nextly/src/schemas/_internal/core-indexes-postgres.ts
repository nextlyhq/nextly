/**
 * PostgreSQL's index builders for the core tables' described indexes, and the
 * descriptions with them, for that dialect's table modules.
 *
 * @module schemas/_internal/core-indexes-postgres
 */
import { index, uniqueIndex } from "drizzle-orm/pg-core";

import { NextlyError } from "../../errors/nextly-error";

import { unbuildableHashIndex, type CoreIndex } from "./core-indexes";

export * from "./core-indexes";

type IndexColumn = Parameters<ReturnType<typeof index>["on"]>[0];

/** PostgreSQL index builders for `indexes`, over a table's extra-config columns. */
export function pgIndexes<K extends string>(
  indexes: readonly CoreIndex<K>[],
  table: Record<K, IndexColumn>
) {
  return indexes.map(declared => {
    const {
      name,
      unique,
      method,
      columns: [head, ...tail],
    } = declared;
    if (method !== "hash") {
      return (unique ? uniqueIndex : index)(name).on(
        table[head],
        ...tail.map(key => table[key])
      );
    }
    // A hash index PostgreSQL could not build is refused, as the DDL renderer
    // refuses it, rather than built here without its uniqueness.
    const message = unbuildableHashIndex(declared);
    if (message !== null) {
      throw NextlyError.validation({
        errors: [{ path: `indexes.${name}.method`, code: "INVALID", message }],
      });
    }
    return index(name).using("hash", table[head]);
  });
}
