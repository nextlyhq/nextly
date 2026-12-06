/**
 * The notices table reaches a fresh database and an existing one through
 * `migrateCore`, the core of `nextly migrate` and of both boot paths.
 *
 * The existing database is the current core schema without the table. The
 * migrate creates it, with its unique digest index — the index
 * once-per-occurrence rests on — and a second run changes nothing.
 *
 * Runs on every dialect with a database in this run, since the push that
 * creates the table is a different implementation per dialect.
 */
import { afterAll, describe, expect, it } from "vitest";

import {
  availableDialects,
  withFreshDatabase,
} from "../../../__tests__/helpers/fresh-database";
import {
  migrateFresh,
  noMigrationsDir,
} from "../../../__tests__/helpers/migrate-core";
import { noticesTables } from "../../../schemas/notices";
import { fillExistingNotices } from "../fill-existing-notices";

/** The columns the Inbox added to the table, which an upgrade must bring. */
const INBOX_COLUMNS = [
  "critical",
  "done_at",
  "group_key",
  "intent",
  "resolved_at",
  "updated_at",
];

const COLUMNS = [
  "created_at",
  "data",
  "dedupe_key",
  "id",
  "kind",
  "occurrence",
  "read_at",
  "subject_id",
  "subject_type",
  "user_id",
  ...INBOX_COLUMNS,
].sort();

/** An app with no migration files, so only the core phase has work to do. */
const { dir: NO_MIGRATIONS, remove } = noMigrationsDir("nextly-notices-");
afterAll(remove);

describe.each(availableDialects())(
  "the notices table through nextly migrate (%s)",
  dialect => {
    it("is created on a fresh database", async () => {
      await withFreshDatabase(dialect, "nextly_notices_fresh", async fresh => {
        await migrateFresh(fresh, NO_MIGRATIONS);
        expect((await fresh.columnsOf("nextly_notices")).sort()).toEqual(
          COLUMNS
        );
      });
    }, 180_000);

    it("is added to an existing database, unique on its digest, and a second run changes nothing", async () => {
      await withFreshDatabase(
        dialect,
        "nextly_notices_existing",
        async fresh => {
          await migrateFresh(fresh, NO_MIGRATIONS);
          await fresh.exec("DROP TABLE nextly_notices");
          expect(await fresh.columnsOf("nextly_notices")).toEqual([]);

          expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(true);
          expect((await fresh.columnsOf("nextly_notices")).sort()).toEqual(
            COLUMNS
          );

          const at =
            fresh.dialect === "sqlite" ? "1767225600" : "'2026-01-01 00:00:00'";
          // A notice belongs to an account: the person it is for exists.
          await fresh.exec(
            "INSERT INTO users (id, email, is_active, failed_login_attempts, created_at, updated_at) " +
              `VALUES ('u1', 'u1@example.com', ${fresh.dialect === "sqlite" ? 1 : "true"}, 0, ${at}, ${at})`
          );
          const row = (id: string, userId = "u1", digest = "same-digest") =>
            "INSERT INTO nextly_notices (id, user_id, kind, subject_type, subject_id, occurrence, dedupe_key, created_at, updated_at) " +
            `VALUES ('${id}', '${userId}', 'test.kind', 'thing', 't1', '1', '${digest}', ${at}, ${fresh.dialect === "sqlite" ? `${at}000` : at})`;
          // The digest is unique on the upgraded table too: a second row with
          // the same digest is refused by the database itself.
          await fresh.exec(row("a"));
          await expect(fresh.exec(row("b"))).rejects.toThrow();
          // And the person is held to an account: a notice for nobody is
          // refused, so the upgrade brought the foreign key with the table.
          await expect(
            fresh.exec(row("c", "nobody", "another-digest"))
          ).rejects.toThrow();

          expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(false);
        }
      );
    }, 180_000);

    it("gains the Inbox's columns on a table from before them, release notices becoming open critical alerts and the rest keeping their read state", async () => {
      await withFreshDatabase(dialect, "nextly_notices_inbox", async fresh => {
        await migrateFresh(fresh, NO_MIGRATIONS);
        // The table as it stood before the Inbox: its new indexes and
        // columns taken away again.
        for (const index of [
          "nextly_notices_tab_idx",
          "nextly_notices_open_idx",
        ]) {
          await fresh.exec(
            fresh.dialect === "mysql"
              ? `DROP INDEX ${index} ON nextly_notices`
              : `DROP INDEX ${index}`
          );
        }
        for (const column of INBOX_COLUMNS) {
          await fresh.exec(`ALTER TABLE nextly_notices DROP COLUMN ${column}`);
        }
        expect((await fresh.columnsOf("nextly_notices")).sort()).toEqual(
          COLUMNS.filter(column => !INBOX_COLUMNS.includes(column))
        );

        const sqlite = fresh.dialect === "sqlite";
        const at = sqlite ? "1767225600" : "'2026-01-01 00:00:00'";
        const readAt = sqlite ? "1767229200" : "'2026-01-01 01:00:00'";
        await fresh.exec(
          "INSERT INTO users (id, email, is_active, failed_login_attempts, created_at, updated_at) " +
            `VALUES ('u1', 'u1@example.com', ${sqlite ? 1 : "true"}, 0, ${at}, ${at})`
        );
        const row = (id: string, kind: string, read: string) =>
          "INSERT INTO nextly_notices (id, user_id, kind, subject_type, subject_id, occurrence, dedupe_key, created_at, read_at) " +
          `VALUES ('${id}', 'u1', '${kind}', 'thing', 't1', '1', 'digest-${id}', ${at}, ${read})`;
        await fresh.exec(row("w", "workflows.assigned", readAt));
        await fresh.exec(row("s", "releases.stopped", "NULL"));
        await fresh.exec(row("o", "releases.overdue", readAt));

        expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(true);
        expect((await fresh.columnsOf("nextly_notices")).sort()).toEqual(
          COLUMNS
        );
        const t = noticesTables(fresh.dialect).nextlyNotices;
        const rows = (await (
          fresh.db as {
            select(fields: Record<string, unknown>): {
              from(table: unknown): {
                orderBy(column: unknown): Promise<Record<string, unknown>[]>;
              };
            };
          }
        )
          .select({
            id: t.id,
            intent: t.intent,
            critical: t.critical,
            resolvedAt: t.resolvedAt,
            doneAt: t.doneAt,
            readAt: t.readAt,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
          })
          .from(t)
          .orderBy(t.id)) as Array<{
          id: string;
          intent: string;
          critical: unknown;
          resolvedAt: unknown;
          doneAt: unknown;
          readAt: unknown;
          createdAt: Date;
          updatedAt: Date;
        }>;
        expect(
          rows.map(r => [
            r.id,
            r.intent,
            Boolean(r.critical),
            r.resolvedAt,
            r.doneAt,
            r.readAt !== null,
            // Its place in the list starts at when it was written.
            r.updatedAt.getTime() === r.createdAt.getTime() ? 1 : 0,
          ])
        ).toEqual([
          // Open until its release is checked, when first read.
          ["o", "operational", true, null, null, true, 1],
          ["s", "operational", true, null, null, false, 1],
          // Workflow notices stay in For you, read as they were.
          ["w", "activity", false, null, null, true, 1],
        ]);

        // A release notice both statements change counts once: one row as
        // it stood before the Inbox, carried over again.
        await fresh.exec(
          `UPDATE nextly_notices SET intent = 'activity', critical = ${sqlite ? 0 : "false"}, updated_at = NULL WHERE id = 's'`
        );
        expect(await fillExistingNotices(fresh.db, fresh.dialect)).toBe(1);

        // Carried over once: the next run has nothing left to do.
        expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(false);
      });
    }, 180_000);
  }
);
