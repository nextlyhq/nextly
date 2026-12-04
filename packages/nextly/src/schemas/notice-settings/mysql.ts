/**
 * `nextly_notice_settings` on MySQL. See `postgres.ts` for what each column
 * is for.
 *
 * The indexed text columns are bounded `varchar`s, as MySQL cannot index
 * `text`: the person's id as wide as `users.id`, and the kind's key as long as
 * a kind's key may be.
 *
 * @module schemas/notice-settings/mysql
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and the
// parity test is what holds them in step.
// fallow-ignore-file code-duplication
import { boolean, datetime, mysqlTable, varchar } from "drizzle-orm/mysql-core";

import {
  NOTICE_SETTINGS_INDEXES,
  mysqlIndexes,
} from "../_internal/core-indexes-mysql";
import { users } from "../users/mysql";

import { NOTICE_SETTINGS_TABLE } from "./table-name";

export const nextlyNoticeSettingsMysql = mysqlTable(
  NOTICE_SETTINGS_TABLE,
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    // The person whose choice it is: deleted with them by the database.
    userId: varchar("user_id", { length: 191 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 64 }).notNull(),
    inApp: boolean("in_app").notNull(),
    email: boolean("email").notNull(),
    updatedAt: datetime("updated_at", { fsp: 3 })
      .$defaultFn(() => new Date())
      .notNull(),
  },
  // The indexes are declared once, in `core-indexes`, for every dialect.
  table => mysqlIndexes(NOTICE_SETTINGS_INDEXES, table)
);

export type NextlyNoticeSettingMysql =
  typeof nextlyNoticeSettingsMysql.$inferSelect;
