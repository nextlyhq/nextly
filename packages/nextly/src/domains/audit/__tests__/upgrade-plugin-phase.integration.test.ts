/**
 * A database upgrade's run begins before its first plugin migration module,
 * not only before its first app file, on every configured dialect.
 *
 * - A plugin module that commits, then a later module that fails: one
 *   `failed` row for the upgrade.
 * - A process that dies in the plugin phase leaves the run's marker, so the
 *   next start records the upgrade as stopped.
 *
 * The plugin phase is `nextly migrate`'s and a start's alike
 * (`runPluginPhase`), handed the upgrade's run as `beforeFirstFile`. The
 * modules are made by the real generator.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { runPluginPhase } from "../../../cli/commands/migrate";
import { createLogger } from "../../../cli/utils/logger";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { CORE_TABLE_NAMES } from "../../../schemas/index";
import { buildExtensionSchema } from "../../schema/extension/build-extension-schema";
import { col, defineTable } from "../../schema/extension/dsl";
import { buildPluginMigration } from "../../schema/migrate-create/generate-plugin";
import {
  migrationChecksum,
  type PluginMigration,
} from "../../schema/migrate/plugin/plugin-migration";
import {
  databaseUpgradeRun,
  recordStoppedRuns,
  systemRunTargetFor,
} from "../system-run";

const ALL = ["postgresql", "mysql", "sqlite"] as const;
const PLUGIN = "upp";

/** The plugin's tables compiled for every dialect by the real builder. */
async function tablesByDialect(
  tables: ReturnType<typeof defineTable>[]
): Promise<Parameters<typeof buildPluginMigration>[0]["tablesByDialect"]> {
  const out = {} as Parameters<
    typeof buildPluginMigration
  >[0]["tablesByDialect"];
  for (const dialect of ALL) {
    out[dialect] = (
      await buildExtensionSchema({
        dialect,
        coreTableNames: CORE_TABLE_NAMES,
        entities: [],
        pluginPrefixes: new Map([[PLUGIN, PLUGIN]]),
        plugins: [{ owner: { kind: "plugin", id: PLUGIN }, tables }],
      })
    ).specs;
  }
  return out;
}

/**
 * The plugin's two modules: the first creates its table, the second adds a
 * column, with a statement first that every dialect refuses, so it fails.
 */
async function modules(): Promise<PluginMigration[]> {
  const notes = defineTable("notes", { id: col.id(), label: col.shortText() });
  const withExtra = defineTable("notes", {
    id: col.id(),
    label: col.shortText(),
    extra: col.shortText({ nullable: true }),
  });
  const create = buildPluginMigration({
    pluginName: PLUGIN,
    schemaVersion: 1,
    name: "notes",
    now: new Date(Date.UTC(2026, 11, 7, 10, 0, 0)),
    tablesByDialect: await tablesByDialect([notes]),
    existing: [],
  });
  if (create === null) throw new Error("no first module generated");
  const addColumn = buildPluginMigration({
    pluginName: PLUGIN,
    schemaVersion: 2,
    name: "extra",
    now: new Date(Date.UTC(2026, 11, 7, 10, 0, 1)),
    tablesByDialect: await tablesByDialect([withExtra]),
    existing: [create.module],
  });
  if (addColumn === null) throw new Error("no second module generated");
  const { checksum: _sealed, ...rest } = addColumn.module;
  const failing = {
    ...rest,
    dialects: Object.fromEntries(
      ALL.map(dialect => [
        dialect,
        {
          up: [
            "SELECT missing_column FROM upp_no_such_table",
            ...addColumn.module.dialects[dialect].up,
          ],
          down: addColumn.module.dialects[dialect].down,
        },
      ])
    ) as PluginMigration["dialects"],
  };
  return [create.module, { ...failing, checksum: migrationChecksum(failing) }];
}

let both: PluginMigration[];
let current: TestNextly | undefined;

beforeAll(async () => {
  both = await modules();
});

afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

interface ActivityRow {
  action: string;
  collection: string;
  metadata: string | null;
}

/** How each database upgrade the database records ended. */
async function upgradeOutcomes(t: TestNextly): Promise<unknown[]> {
  return (await t.adapter.select<ActivityRow>("activity_log"))
    .filter(row => row.action === "run" && row.collection === "system-runs")
    .map(row => JSON.parse(row.metadata ?? "{}") as Record<string, unknown>)
    .filter(facts => facts.run === "database-upgrade")
    .map(facts => facts.outcome);
}

/** The plugin phase over both modules, handed `beforeFirstFile`; its error, if any. */
async function pluginPhase(
  t: TestNextly,
  beforeFirstFile: () => Promise<void>
): Promise<unknown> {
  try {
    await runPluginPhase({
      extensionSchema: undefined,
      dialect: t.adapter.dialect,
      db: t.adapter.getDrizzle(),
      adapter: t.adapter as unknown as Parameters<
        typeof runPluginPhase
      >[0]["adapter"],
      migrationsDir: "unused",
      logger: createLogger({ quiet: true }),
      pluginMigrationSets: [
        { pluginName: PLUGIN, pluginVersion: "1.0.0", migrations: both },
      ],
      beforeFirstFile,
    });
    return undefined;
  } catch (error) {
    return error;
  }
}

describe.each(getConfiguredTestDialects())(
  "an upgrade's run in its plugin phase (%s)",
  dialect => {
    it("records a failed row when a plugin module commits and a later one fails", async () => {
      const t = await createTestNextly({ dialect });
      current = t;
      const upgrade = databaseUpgradeRun(t.adapter);

      const failure = await pluginPhase(t, () => upgrade.beforeFirstFile());
      expect(failure).toBeDefined();
      // The first module committed: the upgrade changed the database.
      const table = both[0]?.snapshot[t.adapter.dialect]?.tables[0]?.name;
      expect(table).toBeDefined();
      expect(await t.adapter.tableExists(String(table))).toBe(true);
      await upgrade.finish({ error: failure });

      expect(await upgradeOutcomes(t)).toEqual(["failed"]);
      expect(
        await t.getService("metaService").entriesWithPrefix("activity.run.")
      ).toEqual([]);
    }, 120_000);

    it("leaves a marker when the process dies in the plugin phase, so the next start records it stopped", async () => {
      const t = await createTestNextly({ dialect });
      current = t;
      const upgrade = databaseUpgradeRun(t.adapter);

      expect(
        await pluginPhase(t, () => upgrade.beforeFirstFile())
      ).toBeDefined();
      // The process dies here: the upgrade never ends. Its marker says so.
      const [marker] = await t
        .getService("metaService")
        .entriesWithPrefix("activity.run.");
      expect(marker).toBeDefined();
      expect(await upgradeOutcomes(t)).toEqual([]);

      const target = systemRunTargetFor(t.adapter);
      if (target === undefined) throw new Error("no run target");
      const leaseUntil = (marker?.value as { leaseUntil: string }).leaseUntil;
      await recordStoppedRuns(target, {
        now: new Date(Date.parse(leaseUntil) + 1),
      });
      expect(await upgradeOutcomes(t)).toEqual(["stopped"]);
      // A run left open by this test stops renewing once its database is gone.
      await upgrade.finish({ error: new Error("ended by the test") });
    }, 120_000);
  }
);
