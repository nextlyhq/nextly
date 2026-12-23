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
    staleAt: bigint("stale_at", { mode: "number" }).notNull(),
    staleExpiresAt: bigint("stale_expires_at", { mode: "number" }).notNull(),
    goneBefore: bigint("gone_before", { mode: "number" }).notNull().default(0),
  },
  t => [index("nctsm_stale_at_idx").on(t.staleAt)]
);
