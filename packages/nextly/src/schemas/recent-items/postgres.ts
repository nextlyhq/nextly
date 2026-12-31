/**
 * `nextly_recent_items` on PostgreSQL: the entries and Singles each person
 * opened in their editor, most recent first.
 *
 * One row is one item, a collection entry or a Single, opened by one person;
 * opening it again moves its `opened_at` rather than adding a row, and each
 * person keeps their last 20. A Single has no entry, so its `entry_id` is ""
 * rather than NULL: the unique index over (person, item) then holds on every
 * dialect. Losing access to an item keeps its record, which shows again if
 * access returns. The record goes with its person, and with its item when
 * that is deleted.
 *
 * @module schemas/recent-items/postgres
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and the
// parity test is what holds them in step.
// fallow-ignore-file code-duplication
import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

import {
  RECENT_ITEMS_INDEXES,
  pgIndexes,
} from "../_internal/core-indexes-postgres";
import { users } from "../users/postgres";

import { RECENT_ITEMS_TABLE } from "./table-name";

export const nextlyRecentItemsPg = pgTable(
  RECENT_ITEMS_TABLE,
  {
    id: text("id").primaryKey(),
    // The person who opened it: deleted with them by the database.
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // "entry" or "single".
    targetType: text("target_type").notNull(),
    targetSlug: text("target_slug").notNull(),
    // The opened entry's id; "" for a Single.
    entryId: text("entry_id").notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  // The indexes are declared once, in `core-indexes`, for every dialect.
  table => pgIndexes(RECENT_ITEMS_INDEXES, table)
);
