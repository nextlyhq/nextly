/**
 * `nextly_cache_tag_stale_marks` — the cache tags a revalidate profile marked
 * stale, MySQL.
 *
 * See `./postgres.ts` for what each column holds.
 *
 * @module schemas/cache-tag-stale-marks/mysql
 */
import {
  bigint,
  index,
  mysqlTable,
  text,
  varchar,
} from "drizzle-orm/mysql-core";

import { CACHE_TAG_STALE_MARKS_TABLE } from "./table-name";

// The same table in another dialect's Drizzle builders: each dialect's
// column functions are distinct, so the declarations cannot be shared.
// fallow-ignore-next-line code-duplication
export const nextlyCacheTagStaleMarks = mysqlTable(
  CACHE_TAG_STALE_MARKS_TABLE,
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    tag: text("tag").notNull(),
    // In this order on MySQL, unlike the other dialects: Drizzle writes an
    // upsert's assignments in the table's column order, and MySQL applies
    // them in turn, each seeing the ones before it. The stale mark upsert
    // (`runtime/cache/tag-stale-marks.ts`) needs `gone_before` and
    // `stale_expires_at` set while `stale_at` and `stale_expires_at` still
    // hold the old mark, so `stale_at` comes last.
    goneBefore: bigint("gone_before", { mode: "number" }).notNull().default(0),
    staleExpiresAt: bigint("stale_expires_at", { mode: "number" }).notNull(),
    staleAt: bigint("stale_at", { mode: "number" }).notNull(),
  },
  t => [index("nctsm_stale_at_idx").on(t.staleAt)]
);
