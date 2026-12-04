/**
 * `nextly_notice_settings` on SQLite. See `postgres.ts` for what each column
 * is for.
 *
 * @module schemas/notice-settings/sqlite
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and the
// parity test is what holds them in step.
// fallow-ignore-file code-duplication
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import {
  NOTICE_SETTINGS_INDEXES,
  sqliteIndexes,
} from "../_internal/core-indexes-sqlite";
import { users } from "../users/sqlite";

import { NOTICE_SETTINGS_TABLE } from "./table-name";

export const nextlyNoticeSettingsSqlite = sqliteTable(
  NOTICE_SETTINGS_TABLE,
  {
    id: text("id").primaryKey().notNull(),
    // The person whose choice it is: deleted with them by the database.
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    inApp: integer("in_app", { mode: "boolean" }).notNull(),
    email: integer("email", { mode: "boolean" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  // The indexes are declared once, in `core-indexes`, for every dialect.
  table => sqliteIndexes(NOTICE_SETTINGS_INDEXES, table)
);

export type NextlyNoticeSettingSqlite =
  typeof nextlyNoticeSettingsSqlite.$inferSelect;
