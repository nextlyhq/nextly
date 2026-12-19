/**
 * On MySQL the tables a migration drops are held for the drop with a `LOCK TABLES`, which commits
 * what the file's own statements did before it. A file that removes a collection from code after it
 * changed other rows can so fail with those changes kept: the run says it is partly applied, and
 * never that it was rolled back, so nobody runs it again over rows it already changed.
 *
 * The migrations are the ones `nextly migrate:create` writes, edited to change rows first.
 *
 * Self-skips when TEST_MYSQL_URL is unset.
 */
import { describe, expect, it, vi } from "vitest";

import { runMigrationStatements } from "../../../domains/schema/migrate/migration-transaction";

import {
  DROP,
  edited,
  migrate,
  POSTS,
  project,
  removalWritten,
  stands,
  useGeneratedMigrations,
} from "./helpers/generated-migrations";

/** The config the commands load, set by each step before it runs them. */
const loaded = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("../../utils/config-loader", async importOriginal => ({
  ...(await importOriginal<typeof import("../../utils/config-loader")>()),
  loadConfig: async () => ({ config: loaded.config, dependencies: [] }),
}));

const KEPT = "gt_kept";

describe.skipIf(!process.env.TEST_MYSQL_URL)(
  "a removal in code whose file changes rows before it fails, on MySQL",
  () => {
    useGeneratedMigrations(loaded);

    /** The removal written, and a table of two rows for its file to empty first. */
    async function removalAfterRows(): Promise<unknown> {
      const gone = await removalWritten("mysql");
      await project.adapter.executeQuery(
        `CREATE TABLE ${KEPT} (id int PRIMARY KEY)`
      );
      await project.adapter.executeQuery(
        `INSERT INTO ${KEPT} (id) VALUES (1), (2)`
      );
      return gone;
    }

    /** How many rows that table holds. */
    async function rowsKept(): Promise<number> {
      const [{ n }] = (await project.adapter.executeQuery(
        `SELECT COUNT(*) AS n FROM ${KEPT}`
      )) as unknown as [{ n: unknown }];
      return Number(n);
    }

    it("keeps the rows changed before a statement after the drop fails, and says the file is partly applied", async () => {
      const gone = await removalAfterRows();
      edited("remove", sql =>
        sql.replace(
          DROP,
          drop =>
            `DELETE FROM ${KEPT};\n${drop}\nINSERT INTO no_such_table (id) VALUES (1);`
        )
      );

      const failed = await migrate(gone);

      expect(await stands(POSTS), "dropped").toBe(false);
      expect(await rowsKept(), "the rows the file deleted stay deleted").toBe(
        0
      );
      expect(failed).toContain("NEXTLY_MIGRATION_PARTIALLY_APPLIED");
    }, 120_000);

    // `nextly migrate` refuses a drop it cannot read before the file starts, so the runner is asked
    // itself: what it reports is what it left, whoever calls it.
    it("keeps the rows changed before a drop MySQL cannot parse, its tables held for it, and says the file is partly applied", async () => {
      await removalAfterRows();

      const failed = await runMigrationStatements(
        project.adapter,
        [`DELETE FROM ${KEPT}`, `DROP TABLE \`${POSTS}\` NOT SQL`],
        {
          source: "20261124_000000_000_remove.sql",
          transaction: true,
          retirements: {
            entities: [{ kind: "collection", slug: "gt_posts", table: POSTS }],
          },
        }
      ).then(
        () => undefined,
        (thrown: unknown) => thrown
      );

      expect(await stands(POSTS), "not dropped").toBe(true);
      expect(await rowsKept(), "the rows the file deleted stay deleted").toBe(
        0
      );
      expect(failed).toMatchObject({
        code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
      });
    }, 120_000);
  }
);
