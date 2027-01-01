/**
 * What a background run was started with reaches an existing database through `migrateCore`, the
 * core of `nextly migrate` and of both boot paths.
 *
 * The existing database is the current core schema without the column, holding a run written before
 * it existed. The migrate adds it and rewrites no row: the run reads as it did, with nothing in
 * the new column, and a second migrate changes nothing.
 *
 * Runs on every dialect with a database in this run, since the push that adds the column is a
 * different implementation per dialect.
 */
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import {
  availableDialects,
  withFreshDatabase,
} from "../../../../__tests__/helpers/fresh-database";
import {
  migrateFresh,
  noMigrationsDir,
} from "../../../../__tests__/helpers/migrate-core";
import { DATA_RUNS_TABLE } from "../../../../schemas/data-runs/table-name";

const COLUMN = "started_with";

interface Db {
  select: () => {
    from: (table: unknown) => {
      where: (cond: unknown) => Promise<Record<string, unknown>[]>;
    };
  };
}

/** An app with no migration files, so only the core phase has work to do. */
const { dir: NO_MIGRATIONS, remove } = noMigrationsDir("nextly-drs-");
afterAll(remove);

describe.each(availableDialects())(
  "what a run was started with through nextly migrate (%s)",
  dialect => {
    it("is added to a table without it, keeps its runs with nothing there, and plans nothing on a second run", async () => {
      await withFreshDatabase(dialect, "nextly_drs_existing", async fresh => {
        await migrateFresh(fresh, NO_MIGRATIONS);
        // The premise: a fresh database has it, so its absence below is the
        // earlier shape and not a name this test misspells.
        expect(await fresh.columnsOf(DATA_RUNS_TABLE)).toContain(COLUMN);
        await fresh.exec(
          `ALTER TABLE ${DATA_RUNS_TABLE} DROP COLUMN ${COLUMN}`
        );
        expect(await fresh.columnsOf(DATA_RUNS_TABLE)).not.toContain(COLUMN);

        const at = dialect === "sqlite" ? "1" : "'2026-12-01 10:00:00'";
        await fresh.exec(
          `INSERT INTO ${DATA_RUNS_TABLE} (id, kind, state, step, started_by, runs_in, queued_at, updated_at) VALUES ('earlier', 'stub.export', 'paused', 2, 'person-1', 'jobs', ${at}, ${at})`
        );

        expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(true);
        expect(await fresh.columnsOf(DATA_RUNS_TABLE)).toContain(COLUMN);

        const { nextlyDataRuns } = fresh.tables as unknown as {
          nextlyDataRuns: { id: unknown };
        };
        const [row] = await (fresh.db as unknown as Db)
          .select()
          .from(nextlyDataRuns)
          .where(eq(nextlyDataRuns.id as never, "earlier"));
        expect(row).toMatchObject({
          kind: "stub.export",
          state: "paused",
          step: 2,
          startedBy: "person-1",
          startedWith: null,
        });

        // Nothing left to add.
        expect(await migrateFresh(fresh, NO_MIGRATIONS)).toBe(false);
      });
    }, 180_000);
  }
);
