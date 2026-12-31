/**
 * `nextly_notices` on PostgreSQL: a person's own notices.
 *
 * One row is one notice for one person, so the person's read state is the
 * row's own `read_at` rather than a second table. A notice is stored once per
 * occurrence: `dedupe_key` is a digest of who it is for, its kind, what it is
 * about and which occurrence, and is unique. It sits on a digest rather than
 * the source columns to stay inside MySQL's index key limit, as
 * `nextly_release_members.member_key` does.
 *
 * `data` is the kind's snapshot of what the notice is about, so it still reads
 * correctly after its subject is deleted.
 *
 * `intent` is the Inbox tab the notice is listed in, copied from its kind when
 * it is written so a page and a count are one indexed read; `critical` is
 * copied the same way, for the Inbox button's mark. An alert is open until
 * `resolved_at` is set, and a person files a notice away with `done_at`.
 * `updated_at` is when it was last written: a changed repeat of the same
 * notice moves it up, and the list pages in its order. `group_key` is what the
 * kind collapses its items by, or null for an item that stands alone.
 *
 * `updated_at` has no database default and may be empty: every write sets it,
 * and it is empty only on the rows already there when the column is added,
 * which the upgrade sets to their `created_at` once and never touches a row
 * written since (`fill-existing-notices`). A date default would be spelled
 * differently by each database than declared here, and the core comparison
 * would then find it changed on every run.
 *
 * @module schemas/notices/postgres
 */
// The same table in each dialect's Drizzle builders: each dialect's column
// functions are distinct, so the declarations cannot be shared, and the
// parity test is what holds them in step.
// fallow-ignore-file code-duplication
import { boolean, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { NOTICES_INDEXES, pgIndexes } from "../_internal/core-indexes-postgres";
import { users } from "../users/postgres";

import { NOTICES_TABLE } from "./table-name";

export const nextlyNoticesPg = pgTable(
  NOTICES_TABLE,
  {
    id: text("id").primaryKey(),
    // The person it is for: deleted with them by the database, so a notice
    // written while their account is being deleted cannot outlive it.
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    occurrence: text("occurrence").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    data: jsonb("data"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .$defaultFn(() => new Date())
      .notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    intent: text("intent").notNull().default("activity"),
    groupKey: text("group_key"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    critical: boolean("critical").notNull().default(false),
  },
  // The indexes are declared once, in `core-indexes`, for every dialect.
  table => pgIndexes(NOTICES_INDEXES, table)
);

export type NextlyNoticePg = typeof nextlyNoticesPg.$inferSelect;
