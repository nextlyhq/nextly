/**
 * The push a development start and `nextly db:sync` bring the core tables up to date with ends as
 * the push of `nextly migrate` does where the database already holds an object of a name it plans.
 *
 * The first waits for a busy table in tries and the second does not, and only that may tell them
 * apart. PostgreSQL runs either in one transaction, which a refused statement ends, so both fail
 * and leave nothing; MySQL and SQLite pass over a statement whose object is there, so both go on.
 *
 * Each runs on a database of its own, made alike: behind, and holding an index made by hand under
 * the name of one the push creates. The plan is asserted to hold that statement first; without it
 * neither push would meet the object.
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { describe, expect, it } from "vitest";

import {
  ALL_LATER_ONES,
  laterOnesMissing,
  quoted,
  setBack,
} from "../../../__tests__/helpers/core-tables-behind";
import { getDialectTablesForPush } from "../../../database/index";
import { resolveRegistryNameFromCatalog } from "../../field-groups/storage/resolve-storage-names";
import { DEFAULT_BUSY_TABLE_BOUNDS } from "../busy-table/bounds";
import {
  LOCK_DIALECTS,
  lockWorld,
} from "../pipeline/__tests__/helpers/schema-lock-world";
import { freshPushSchema } from "../pipeline/fresh-push";

import { boundedReconcileCore } from "./core-in-development";
import { planCoreReconcile, reconcileCore } from "./core-reconcile";

const INDEX = "ncc_connection_id_unique";

/** What `reconcile` made of a database behind and holding the index already. */
async function outcomeOf(
  dialect: (typeof LOCK_DIALECTS)[number],
  reconcile: (adapter: DrizzleAdapter) => typeof reconcileCore
): Promise<{ failed: boolean; missing: string[] }> {
  const world = await lockWorld(dialect, { fresh: true });
  const adapter = await world.connect();
  try {
    await freshPushSchema(
      dialect,
      adapter.getDrizzle(),
      getDialectTablesForPush(dialect, {})
    );
    await setBack(adapter);
    // MySQL names an index per table, so there it stands on the push's own table; elsewhere on a
    // table of the app's own.
    const table = dialect === "mysql" ? "nextly_cli_credentials" : "inventory";
    if (dialect !== "mysql") {
      await adapter.executeQuery("CREATE TABLE inventory (door VARCHAR(20))");
    }
    await adapter.executeQuery(
      `CREATE INDEX ${INDEX} ON ${quoted(adapter, table)} (door)`
    );

    const deps = {
      db: adapter.getDrizzle(),
      dialect,
      fieldGroupRegistryTable: await resolveRegistryNameFromCatalog(adapter),
      allowDestructive: true,
    };
    const { statements } = await planCoreReconcile(deps);
    expect(
      statements.filter(
        s => /^CREATE UNIQUE INDEX/i.test(s) && s.includes(INDEX)
      )
    ).toHaveLength(1);

    const failed = await reconcile(adapter)(deps).then(
      () => false,
      (error: unknown) => {
        expect(String(error)).toMatch(/already exists|CREATE UNIQUE INDEX/i);
        return true;
      }
    );
    return { failed, missing: await laterOnesMissing(adapter) };
  } finally {
    await adapter.disconnect();
    await world.dispose();
  }
}

describe.each(LOCK_DIALECTS)(
  "a push that meets an index already there (%s)",
  dialect => {
    it("ends as nextly migrate's does", async () => {
      const today = await outcomeOf(dialect, () => reconcileCore);
      const bounded = await outcomeOf(dialect, adapter =>
        boundedReconcileCore(adapter, DEFAULT_BUSY_TABLE_BOUNDS, () => {})
      );

      expect(bounded).toEqual(today);
      expect(today).toEqual(
        dialect === "postgresql"
          ? { failed: true, missing: ALL_LATER_ONES }
          : { failed: false, missing: [] }
      );
    }, 240_000);
  }
);
