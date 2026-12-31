/**
 * The collation an author's own `slug` column compares by: on MySQL, the one the system `slug`
 * it replaces has (`slugCollationMysql`), so a collection's addresses compare byte for byte
 * whoever declared the column. None elsewhere, and none for another column.
 *
 * Read by the desired table the diff compares (`build-from-fields.ts`) and by the Drizzle table
 * the schema push hands drizzle-kit (`runtime-schema-generator.ts`), so the two never disagree:
 * where they did, drizzle-kit restated the slug under the table's default collation on every
 * apply it made.
 *
 * @module domains/schema/services/slug-collation
 */
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { slugCollationMysql } from "../../../lib/system-columns";

import { type ColumnKind, isTextStorageKind } from "./field-column-descriptor";

export function authorSlugCollation(
  desc: { name: string; kind: ColumnKind },
  dialect: SupportedDialect
): string | undefined {
  return dialect === "mysql" &&
    desc.name === "slug" &&
    isTextStorageKind(desc.kind)
    ? slugCollationMysql()
    : undefined;
}
