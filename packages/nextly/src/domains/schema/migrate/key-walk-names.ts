/**
 * The names a walk of the foreign keys reaching a table goes by (`reachedFrom` in
 * `file-deletions/fact-reading.ts`): where it starts, how two relations it meets are told apart,
 * and the name a reached table is listed under. On PostgreSQL every one is the relation's
 * `regclass` text, the root's included, so a key back into the root is known as the root's.
 *
 * @module domains/schema/migrate/key-walk-names
 */
import {
  requirePgRelation,
  type RelationRef,
} from "../pipeline/live-table-facts";
import type { PgRelationName } from "../pipeline/pg-visible-relation";

/** A relation's identity, for telling two same-named tables apart. */
export function relationKey(ref: RelationRef): string {
  return (
    "regclass" in ref ? ref.regclass : `${ref.schema ?? ""}.${ref.table}`
  ).toLowerCase();
}

/**
 * Where a walk of the keys reaching `root` starts. On PostgreSQL the root as its keys name the
 * tables they are on (its regclass text), so a key back into the root is known as the root's, and
 * the root is not counted among the tables reached. Regclass text on MySQL is refused by the read.
 */
export async function walkStart(
  db: unknown,
  dialect: "postgresql" | "mysql",
  root: PgRelationName
): Promise<RelationRef> {
  if (dialect === "postgresql") return requirePgRelation(db, root);
  return typeof root === "string" ? { table: root } : root;
}

/** The name `ref` goes by among the tables a walk reaches, lower-cased as they are. */
export function reachedName(ref: RelationRef): string {
  return ("regclass" in ref ? ref.regclass : ref.table).toLowerCase();
}
