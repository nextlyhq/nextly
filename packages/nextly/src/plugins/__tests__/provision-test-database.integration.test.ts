/**
 * `provisionTestDatabase` on each dialect this machine is configured for: a
 * database apart from any instance's, reached by its address from a second
 * connection, kept until its own release, beside an instance's own database
 * and beside a second provisioned one, and started on by
 * `createTestNextly({ database })` without being dropped by its `destroy()`.
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  createTestNextly,
  getConfiguredTestDialects,
  provisionTestDatabase,
  type TestDatabase,
  type TestDialect,
  type TestNextly,
} from "../test-nextly";

const open: { databases: TestDatabase[]; instances: TestNextly[] } = {
  databases: [],
  instances: [],
};
afterEach(async () => {
  for (const instance of open.instances.splice(0)) await instance.destroy();
  for (const database of open.databases.splice(0)) await database.release();
});

async function provisioned(dialect: TestDialect): Promise<TestDatabase> {
  const database = await provisionTestDatabase(dialect);
  open.databases.push(database);
  return database;
}

async function started(
  options: Parameters<typeof createTestNextly>[0]
): Promise<TestNextly> {
  const instance = await createTestNextly(options);
  open.instances.push(instance);
  return instance;
}

/**
 * A table of the test's own, written with literal values so each dialect takes
 * the same SQL. Its name needs no per-file prefix: each provisioned database is
 * new, made for this test alone, and dropped by its release.
 */
async function written(database: TestDatabase, label: string): Promise<void> {
  await database.adapter.executeQuery(
    "CREATE TABLE provisioned_items (id varchar(36) PRIMARY KEY, label varchar(64) NOT NULL)"
  );
  await database.adapter.executeQuery(
    `INSERT INTO provisioned_items (id, label) VALUES ('a', '${label}')`
  );
}

async function labels(adapter: TestNextly["adapter"]): Promise<string[]> {
  const rows = await adapter.executeQuery<{ label: string }>(
    "SELECT label FROM provisioned_items"
  );
  return rows.map(row => row.label);
}

/** Whether the server still holds the database `url` names, asked through another instance's server connection. */
async function serverHolds(
  through: TestNextly,
  dialect: Exclude<TestDialect, "sqlite">,
  url: string
): Promise<boolean> {
  const name = new URL(url).pathname.slice(1);
  const rows = await through.adapter.executeQuery<Record<string, unknown>>(
    dialect === "postgresql"
      ? `SELECT datname FROM pg_database WHERE datname = '${name}'`
      : `SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '${name}'`
  );
  return rows.length > 0;
}

describe.each(getConfiguredTestDialects())(
  "provisionTestDatabase (%s)",
  dialect => {
    const own = dialect === "sqlite" ? {} : { dialect };

    it("makes a database a second connection reaches by its address, and release removes it", async () => {
      const database = await provisioned(dialect);
      await written(database, "one");

      // `createTestNextly({ database })` connects to `url` with an adapter of its own.
      const instance = await started({ database });
      expect(await labels(instance.adapter)).toEqual(["one"]);
      await instance.destroy();
      open.instances.length = 0;

      // The instance's destroy() left the database, and the test's adapter, as they were.
      expect(await labels(database.adapter)).toEqual(["one"]);

      await database.release();
      open.databases.length = 0;
      if (dialect === "sqlite") {
        expect(existsSync(fileURLToPath(database.url))).toBe(false);
      } else {
        const witness = await started(own);
        expect(await serverHolds(witness, dialect, database.url)).toBe(false);
      }
    });

    it("keeps a provisioned database beside an instance's own, each released on its own", async () => {
      const database = await provisioned(dialect);
      await written(database, "kept");
      const instance = await started(own);
      expect(await instance.adapter.tableExists("provisioned_items")).toBe(
        false
      );

      await instance.destroy();
      open.instances.length = 0;
      expect(await labels(database.adapter)).toEqual(["kept"]);
    });

    it.each([
      ["first", "second"],
      ["second", "first"],
    ] as const)(
      "keeps two provisioned databases until each is released, the %s released first",
      async firstReleased => {
        const both = {
          first: await provisioned(dialect),
          second: await provisioned(dialect),
        };
        expect(both.first.url).not.toBe(both.second.url);
        await written(both.first, "first");
        await written(both.second, "second");

        const other = firstReleased === "first" ? "second" : "first";
        await both[firstReleased].release();
        expect(await labels(both[other].adapter)).toEqual([other]);
      }
    );

    it("refuses a database beside a dialect or an adapter of the caller's own", async () => {
      const database = await provisioned(dialect);
      await expect(
        createTestNextly({ database, dialect })
      ).rejects.toMatchObject({
        code: "INVALID_INPUT",
      });
      await expect(
        createTestNextly({ database, adapter: database.adapter })
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    });
  }
);
