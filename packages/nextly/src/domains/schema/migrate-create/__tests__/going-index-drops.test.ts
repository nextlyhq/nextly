/**
 * Where a migration file drops an index of a plugin no longer in the configuration that goes with
 * the column the file removes, when the history does not record the index: after every statement
 * the caller leads the file with (a field move's checks), before the column's drop, and only where
 * the index stands when the file runs. Its way down makes the index again once the column is back.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseSqlSections } from "../../migrate/sql-sections";
import type { GoingWithColumn } from "../../ownership/removed-elements";
import { generateMigration, type MinimalConfigEntity } from "../generate";

const DIALECTS: SupportedDialect[] = ["postgresql", "mysql", "sqlite"];
const INDEX = "idx_gid_code";
const STOP = "SELECT 1 AS stops_here";

describe.each(DIALECTS)(
  "a removed plugin's index that goes with a column (%s)",
  dialect => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "nextly-going-index-"));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    const posts = (withCode: boolean, unique = false): MinimalConfigEntity => {
      const fields = [
        { name: "title", type: "text" },
        ...(withCode ? [{ name: "code", type: "number", unique }] : []),
      ] as MinimalConfigEntity["fields"];
      return {
        slug: "gid_posts",
        tableName: "dc_gid_posts",
        fields,
        settings: {
          source: "builder",
          settings: { slug: "gid_posts", fields } as never,
        },
      };
    };
    const going = (unique: boolean): GoingWithColumn => ({
      table: "dc_gid_posts",
      name: INDEX,
      plugin: "@test/gid",
      columns: ["code"],
      unique,
    });

    /**
     * The file of `step`, `code` unique where asked, the judge answering with `answer` and the
     * caller leading with STOP.
     */
    async function written(
      step: number,
      withCode: boolean,
      answer: GoingWithColumn[] = [],
      unique = false
    ) {
      const result = await generateMigration({
        name: `step_${step}`,
        dialect,
        migrationsDir: dir,
        collections: [posts(withCode, unique)],
        singles: [],
        components: [],
        nonInteractive: true,
        appendedStatements: {
          up: { first: [STOP], last: [] },
          down: { first: [], last: [] },
        },
        judgeDeletions: () => Promise.resolve(answer),
        now: new Date(Date.UTC(2026, 11, 18, 12, step)),
      });
      return parseSqlSections(await readFile(result!.sqlPath, "utf-8"));
    }

    const at = (sql: string, what: RegExp) => sql.search(what);

    it.each([false, true])(
      "drops it after the caller's first statements and before the column, unique: %s",
      async unique => {
        await written(1, true);

        const { upSql, downSql } = await written(2, false, [going(unique)]);

        const drop = at(upSql, new RegExp(`DROP INDEX[^;]*${INDEX}`));
        const column = at(upSql, /DROP COLUMN[^;]*code/i);
        expect(drop, upSql).toBeGreaterThan(at(upSql, new RegExp(STOP)));
        expect(drop, upSql).toBeLessThan(column);
        // Only where it stands when the file runs: a database may not hold it.
        if (dialect === "mysql") {
          expect(upSql).toContain("information_schema.STATISTICS");
        } else {
          expect(upSql).toMatch(
            new RegExp(`DROP INDEX IF EXISTS [^;]*${INDEX}`)
          );
        }
        // The way down makes it again once the column is back.
        const made = at(
          downSql,
          new RegExp(`CREATE ${unique ? "UNIQUE " : ""}INDEX[^;]*${INDEX}`)
        );
        expect(made, downSql).toBeGreaterThan(at(downSql, /ADD[^;]*code/i));
      }
    );

    it("leaves it to the generated statements where the history records it", async () => {
      // The history records a unique index on `code`, under the name Nextly gave it.
      const first = await written(1, true, [], true);
      const name = /CREATE UNIQUE INDEX[^"`]*["`]([^"`]+)["`]/.exec(
        first.upSql
      )?.[1];
      expect(name, first.upSql).toBeDefined();

      const { upSql } = await written(2, false, [
        { ...going(true), name: name ?? "" },
      ]);

      // Dropped once, by the generated statement, and not by a guarded drop beside it.
      expect(upSql).not.toContain("information_schema.STATISTICS");
      expect(upSql).not.toMatch(
        new RegExp(`DROP INDEX[^;]*${name}[\\s\\S]*DROP INDEX[^;]*${name}`)
      );
    });

    it("adds nothing where the judge answers with no index", async () => {
      await written(1, true);

      const { upSql, downSql } = await written(2, false, []);

      expect(upSql).not.toContain(INDEX);
      expect(downSql).not.toContain(INDEX);
    });
  }
);
