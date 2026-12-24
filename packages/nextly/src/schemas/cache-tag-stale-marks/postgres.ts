/**
 * `nextly_cache_tag_stale_marks` — the cache tags a revalidate profile marked
 * stale, PostgreSQL.
 *
 * One row per tag. `revalidateTag(tag, "max")`, or any profile with a positive
 * `expire`, records the tag here rather than in the expiry ledger
 * (`nextly_cache_tag_expiries`), so every instance serves an entry carrying it
 * stale while it refreshes, and drops it once the window ends. Immediate
 * expiries, Nextly's own writes among them, never come here.
 *
 * `id` is the SHA-256 of the tag, in hex, as in the expiry ledger. Every time
 * is milliseconds since the epoch on the database's clock. `stale_at` is when
 * the latest mark was made: an entry begun at or before it is stale.
 * `stale_expires_at` is when that window ends: past it such an entry is gone.
 * `gone_before` keeps an earlier window that has ended: an entry begun at or
 * before it is gone. A row is moved forward, never duplicated, and pruned by
 * `stale_at` once older than the handlers serve any entry, which is indexed
 * for that.
 *
 * @module schemas/cache-tag-stale-marks/postgres
 */
import { bigint, index, pgTable, text, varchar } from "drizzle-orm/pg-core";

import { CACHE_TAG_STALE_MARKS_TABLE } from "./table-name";

// The same table in another dialect's Drizzle builders: each dialect's
// column functions are distinct, so the declarations cannot be shared.
// fallow-ignore-next-line code-duplication
export const nextlyCacheTagStaleMarks = pgTable(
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
