/**
 * The notice settings table reaches a fresh database and an existing one
 * through `migrateCore`, the core of `nextly migrate` and of both boot paths.
 *
 * The existing database is the current core schema without the table. The
 * migrate creates it, unique on the person and the kind (the one choice a
 * save replaces), held to an account and with each switch nullable, and a
 * second run changes nothing.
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
import { NOTICE_SETTINGS_TABLE } from "../../../schemas/notice-settings";

const COLUMNS = ["email", "id", "in_app", "kind", "updated_at", "user_id"];

/** An app with no migration files, so only the core phase has work to do. */
const { dir: NO_MIGRATIONS, remove } = noMigrationsDir(
  "nextly-notice-settings-"
);
afterAll(remove);

describe.each(availableDialects())(
  "the notice settings table through nextly migrate (%s)",
  dialect => {
    it("is created on a fresh database", async () => {
      await withFreshDatabase(
        dialect,
        "nextly_notice_settings_fresh",
        async fresh => {
          await migrateFresh(fresh, NO_MIGRATIONS);
          expect((await fresh.columnsOf(NOTICE_SETTINGS_TABLE)).sort()).toEqual(
            COLUMNS
          );
        }
      );
    }, 180_000);

    it("is added to an existing database, one choice per person and kind, and a second run changes nothing", async () => {
      await withFreshDatabase(
        dialect,
        "nextly_notice_settings_existing",
        async fresh => {
          await migrateFresh(fresh, NO_MIGRATIONS);
          await fresh.exec(`DROP TABLE ${NOTICE_SETTINGS_TABLE}`);
          expect(await fresh.columnsOf(NOTICE_SETTINGS_TABLE)).toEqual([]);

          expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(true);
          expect((await fresh.columnsOf(NOTICE_SETTINGS_TABLE)).sort()).toEqual(
            COLUMNS
          );

          const sqlite = fresh.dialect === "sqlite";
          const at = sqlite ? "1767225600" : "'2026-01-01 00:00:00'";
          const yes = sqlite ? "1" : "true";
          const no = sqlite ? "0" : "false";
          await fresh.exec(
            "INSERT INTO users (id, email, is_active, failed_login_attempts, created_at, updated_at) " +
              `VALUES ('u1', 'u1@example.com', ${yes}, 0, ${at}, ${at})`
          );
          const row = (
            id: string,
            userId: string,
            kind: string,
            [inApp, email] = [yes, no]
          ) =>
            `INSERT INTO ${NOTICE_SETTINGS_TABLE} (id, user_id, kind, in_app, email, updated_at) ` +
            `VALUES ('${id}', '${userId}', '${kind}', ${inApp}, ${email}, ${at})`;
          await fresh.exec(row("a", "u1", "test.kind"));
          // One choice per person and kind: a second is refused by the
          // database itself, while another kind is not.
          await expect(
            fresh.exec(row("b", "u1", "test.kind"))
          ).rejects.toThrow();
          await fresh.exec(row("c", "u1", "test.other"));
          // Each switch takes a null, the person following the kind's
          // default on it, so the upgrade brought the columns nullable.
          await fresh.exec(row("e", "u1", "test.in-app", ["NULL", no]));
          await fresh.exec(row("f", "u1", "test.email", [yes, "NULL"]));
          // And held to an account: a choice for nobody is refused, so the
          // upgrade brought the foreign key with the table.
          await expect(
            fresh.exec(row("d", "nobody", "test.kind"))
          ).rejects.toThrow();

          expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(false);
        }
      );
    }, 180_000);
  }
);
