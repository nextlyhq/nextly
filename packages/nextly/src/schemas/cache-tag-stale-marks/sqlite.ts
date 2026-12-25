/**
 * `nextly_cache_tag_stale_marks` — the cache tags a revalidate profile marked
 * stale, SQLite.
 *
 * See `./postgres.ts` for what each column holds. Every time is an integer of
 * milliseconds, not `mode: "timestamp"` seconds, as on every dialect.
 *
 * @module schemas/cache-tag-stale-marks/sqlite
 */
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { CACHE_TAG_STALE_MARKS_TABLE } from "./table-name";

// The same table in another dialect's Drizzle builders: each dialect's
// column functions are distinct, so the declarations cannot be shared.
// fallow-ignore-next-line code-duplication
export const nextlyCacheTagStaleMarks = sqliteTable(
  CACHE_TAG_STALE_MARKS_TABLE,
  {
    id: text("id").primaryKey(),
    tag: text("tag").notNull(),
    staleAt: integer("stale_at").notNull(),
    staleExpiresAt: integer("stale_expires_at").notNull(),
    goneBefore: integer("gone_before").notNull().default(0),
  },
  t => [index("nctsm_stale_at_idx").on(t.staleAt)]
);
