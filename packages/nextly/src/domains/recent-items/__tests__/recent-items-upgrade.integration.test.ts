/**
 * The recent items table reaches a fresh database and an existing one through
 * `migrateCore`, the core of `nextly migrate` and of both boot paths.
 *
 * The existing database is the current core schema without the table. The
 * migrate creates it, with its unique index over (person, item) and its
 * foreign key to the person, and a second run changes nothing.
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

const RECENT = "nextly_recent_items";
const RECENT_COLUMNS = [
  "entry_id",
  "id",
  "opened_at",
  "target_slug",
  "target_type",
  "user_id",
];

/** An app with no migration files, so only the core phase has work to do. */
const { dir: NO_MIGRATIONS, remove } = noMigrationsDir("nextly-recent-");
afterAll(remove);

describe.each(availableDialects())(
  "the recent items table through nextly migrate (%s)",
  dialect => {
    it("is created on a fresh database", async () => {
      await withFreshDatabase(dialect, "nextly_recent_fresh", async fresh => {
        await migrateFresh(fresh, NO_MIGRATIONS);
        expect((await fresh.columnsOf(RECENT)).sort()).toEqual(RECENT_COLUMNS);
      });
    }, 180_000);

    it("is added to an existing database, one record per person per item, held to an account, and a second run changes nothing", async () => {
      await withFreshDatabase(
        dialect,
        "nextly_recent_existing",
        async fresh => {
          await migrateFresh(fresh, NO_MIGRATIONS);
          await fresh.exec(`DROP TABLE ${RECENT}`);
          expect(await fresh.columnsOf(RECENT)).toEqual([]);

          expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(true);
          expect((await fresh.columnsOf(RECENT)).sort()).toEqual(
            RECENT_COLUMNS
          );

          const at =
            fresh.dialect === "sqlite" ? "1767225600" : "'2026-01-01 00:00:00'";
          // A record belongs to an account: the person exists.
          await fresh.exec(
            "INSERT INTO users (id, email, is_active, failed_login_attempts, created_at, updated_at) " +
              `VALUES ('u1', 'u1@example.com', ${fresh.dialect === "sqlite" ? 1 : "true"}, 0, ${at}, ${at})`
          );
          const entry = (id: string, userId = "u1", entryId = "e1") =>
            `INSERT INTO ${RECENT} (id, user_id, target_type, target_slug, entry_id, opened_at) ` +
            `VALUES ('${id}', '${userId}', 'entry', 'posts', '${entryId}', ${at})`;
          const single = (id: string) =>
            `INSERT INTO ${RECENT} (id, user_id, target_type, target_slug, entry_id, opened_at) ` +
            `VALUES ('${id}', 'u1', 'single', 'home', '', ${at})`;

          // One record per person per item, on the upgraded table too: the
          // database itself refuses the second, for an entry and for a Single.
          await fresh.exec(entry("r1"));
          await expect(fresh.exec(entry("r2"))).rejects.toThrow();
          await fresh.exec(entry("r3", "u1", "e2"));
          await fresh.exec(single("s1"));
          await expect(fresh.exec(single("s2"))).rejects.toThrow();
          // And each is held to an account: a record for nobody is refused, so
          // the upgrade brought the foreign key with the table.
          await expect(
            fresh.exec(entry("r4", "nobody", "e9"))
          ).rejects.toThrow();

          expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(false);
        }
      );
    }, 180_000);
  }
);
