/**
 * `nextly_recent_items` on MySQL: the entries and Singles each person opened
 * in their editor, most recent first.
 *
 * One row is one item, a collection entry or a Single, opened by one person;
 * opening it again moves its `opened_at` rather than adding a row, and each
 * person keeps their last 20. A Single has no entry, so its `entry_id` is ""
 * rather than NULL: the unique index over (person, item) then holds on every
 * dialect. Losing access to an item keeps its record, which shows again if
 * access returns. The record goes with its person, and with its item when
 * that is deleted.
 *
 * @module schemas/recent-items/mysql
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and the
// parity test is what holds them in step.
// fallow-ignore-file code-duplication
import { mysqlTable, varchar, datetime } from "drizzle-orm/mysql-core";

import {
  RECENT_ITEMS_INDEXES,
  mysqlIndexes,
} from "../_internal/core-indexes-mysql";
import { users } from "../users/mysql";

import { RECENT_ITEMS_TABLE } from "./table-name";

export const nextlyRecentItemsMysql = mysqlTable(
  RECENT_ITEMS_TABLE,
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    // The person who opened it: deleted with them by the database. As wide as
    // `users.id`, whose key it holds.
    userId: varchar("user_id", { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // "entry" or "single".
    targetType: varchar("target_type", { length: 16 }).notNull(),
    targetSlug: varchar("target_slug", { length: 191 }).notNull(),
    // The opened entry's id; "" for a Single. The unique index over these four
    // columns stays inside MySQL's 3072-byte key limit: (191 + 16 + 191 + 191)
    // characters at four bytes each.
    entryId: varchar("entry_id", { length: 191 }).notNull(),
    openedAt: datetime("opened_at", { fsp: 3 })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  // The indexes are declared once, in `core-indexes`, for every dialect.
  table => mysqlIndexes(RECENT_ITEMS_INDEXES, table)
);
