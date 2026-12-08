/**
 * `nextly_notice_settings` on PostgreSQL: what each person changed about how
 * a kind of notice reaches them.
 *
 * A row exists only where the person changed a kind's default: `in_app`, its
 * items shown in their Inbox and counts, and `email`, its email sent to them.
 * Each switch is stored only where the person changed it, and is null where
 * they follow the kind's default, so a default that changes later still
 * reaches them; a row with both null is removed rather than kept. One row per
 * person and kind, by the unique index. A row for a kind no longer registered
 * is left alone and ignored.
 *
 * @module schemas/notice-settings/postgres
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and the
// parity test is what holds them in step.
// fallow-ignore-file code-duplication
import { boolean, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import {
  NOTICE_SETTINGS_INDEXES,
  pgIndexes,
} from "../_internal/core-indexes-postgres";
import { users } from "../users/postgres";

import { NOTICE_SETTINGS_TABLE } from "./table-name";

export const nextlyNoticeSettingsPg = pgTable(
  NOTICE_SETTINGS_TABLE,
  {
    id: text("id").primaryKey(),
    // The person whose choice it is: deleted with them by the database.
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    // Null where the person follows the kind's default for that switch.
    inApp: boolean("in_app"),
    email: boolean("email"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  // The indexes are declared once, in `core-indexes`, for every dialect.
  table => pgIndexes(NOTICE_SETTINGS_INDEXES, table)
);
