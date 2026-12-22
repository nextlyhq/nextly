/**
 * Which plugin added each part of an app's or a core table, recorded in every snapshot
 * (`SnapshotFile.owners`), and what a plugin taken out of the configuration keeps of them on the
 * roads that compare the configuration with the history (`appMigrationInputs`, then `planRun`).
 *
 * - The record round-trips: written with the snapshot in its canonical order, and read back.
 *   A file without it reads as before, and a malformed one is refused, naming the field.
 * - A departed plugin's index on an app collection's column and its column on `users` are kept:
 *   the plan with the plugin gone changes neither.
 * - A history written before the record keeps nothing on its word: the same plan drops them, as
 *   it always has.
 *
 * What separates the rule from a plausible broken one: the plan keeps the plugin's parts only
 * where the record names them. The last case runs the same history with the record taken out, and
 * finds the drops, so the empty plan above is the record's doing, not a plan that compares nothing.
 */
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defineCollection, number, text } from "../../../../config";
import { definePlugin } from "../../../../plugins/plugin-context";
import { col } from "../../extension/dsl";
import { planPending } from "../../pending/plan-pending";
import { appMigrationInputs } from "../app-migration-inputs";
import { declaredPermissionsOf } from "../declared-permissions";
import { generateMigration } from "../generate";
import {
  parseSnapshotFile,
  SnapshotFileError,
  writeSnapshot,
} from "../snapshot-io";

const PLUGIN = "@test/kpo";
const NOTES_TABLE = "dc_kpo_notes";
/** The plugin's index on the app collection's `code`, and its column on `users`. */
const INDEX = "idx_kpo_code";
const USER_COLUMN = "kpo_note";

/** The plugin, adding an index to the app's collection and a column to a core table. */
const THE_PLUGIN = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    schema: {
      extend: [
        ({ schema }) => {
          schema.extendTable(NOTES_TABLE, {
            indexes: [{ columns: ["code"], name: INDEX }],
          });
          schema.extendTable("users", {
            columns: { [USER_COLUMN]: col.shortText({ nullable: true }) },
          });
        },
      ],
    },
  },
});

const NOTES = defineCollection({
  slug: "kpo_notes",
  fields: [text({ name: "title" }), number({ name: "code" })],
});

describe("the snapshot's owners record", () => {
  let metaDir: string;

  beforeEach(async () => {
    metaDir = join(await mkdtemp(join(tmpdir(), "nextly-owners-io-")), "meta");
    await mkdir(metaDir);
  });

  afterEach(async () => {
    await rm(join(metaDir, ".."), { recursive: true, force: true });
  });

  it("is written in its canonical order and read back as written", async () => {
    const path = await writeSnapshot(
      metaDir,
      "20260101_000000_000_x",
      { tables: [] },
      "-- up",
      {},
      undefined,
      undefined,
      undefined,
      "legacy",
      {
        users: {
          "@z/b": {
            columns: ["b_col", "a_col"],
            indexes: [],
            foreignKeys: [],
            checks: [],
          },
          "@a/a": { columns: [], indexes: ["i"], foreignKeys: [], checks: [] },
        },
      }
    );
    const content = await readFile(path, "utf8");
    expect(parseSnapshotFile(content, "x").owners).toEqual({
      users: {
        "@a/a": { columns: [], indexes: ["i"], foreignKeys: [], checks: [] },
        "@z/b": {
          columns: ["a_col", "b_col"],
          indexes: [],
          foreignKeys: [],
          checks: [],
        },
      },
    });
    // Plugins in name order within the table.
    expect(content.indexOf('"@a/a"')).toBeLessThan(content.indexOf('"@z/b"'));
  });

  it("is left out where no plugin added anything, so the file is as it was written before", async () => {
    const path = await writeSnapshot(
      metaDir,
      "20260101_000000_000_x",
      { tables: [] },
      "-- up"
    );
    const content = await readFile(path, "utf8");
    expect(content).not.toContain('"owners"');
    expect(parseSnapshotFile(content, "x").owners).toBeUndefined();
  });

  it("refuses a malformed record, naming it", () => {
    const file = JSON.stringify({
      version: 1,
      migrationHash: "a".repeat(64),
      snapshot: { tables: [] },
      owners: { users: { "@a/a": { columns: "x" } } },
    });
    expect(() => parseSnapshotFile(file, "x")).toThrow(SnapshotFileError);
    expect(() => parseSnapshotFile(file, "x")).toThrow(/owners/);
  });
});

for (const dialect of ["postgresql", "mysql", "sqlite"] as const) {
  describe(`what a departed plugin added to an app's and a core table (${dialect})`, () => {
    let dir: string;
    const quiet = { warn: () => undefined, error: () => undefined };

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "nextly-plugin-owners-"));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    const configOf = (withPlugin: boolean) =>
      ({
        collections: [NOTES],
        singles: [],
        fieldGroups: [],
        plugins: withPlugin ? [THE_PLUGIN] : [],
        localization: undefined,
        db: { uiSchemaFile: "./ui-schema.json", migrationsDir: dir },
      }) as unknown as Parameters<typeof appMigrationInputs>[0]["config"];

    const inputsOf = (withPlugin: boolean) =>
      appMigrationInputs({
        config: configOf(withPlugin),
        projectRoot: dir,
        migrationsDir: dir,
        dialect,
        logger: quiet,
      });

    /** `migrate:create`'s own steps, with the plugin configured. */
    async function writeWithPlugin(): Promise<void> {
      const inputs = await inputsOf(true);
      await generateMigration({
        name: "with_plugin",
        dialect,
        migrationsDir: dir,
        collections: inputs.collections,
        singles: inputs.singles,
        components: inputs.components,
        previous: inputs.latest,
        metadataUpserts: inputs.metadataUpserts,
        previousMetadataUpserts: inputs.previousMetadataUpserts,
        appStream: inputs.appStream,
        permissions: declaredPermissionsOf(configOf(true) as never, {
          collections: inputs.collections,
          singles: inputs.singles,
        }),
        nonInteractive: true,
      });
    }

    /** The newest snapshot file's path and content. */
    async function newest(): Promise<{ path: string; content: string }> {
      const meta = join(dir, "meta");
      const name = (await readdir(meta))
        .filter(file => file.endsWith(".snapshot.json"))
        .sort()
        .at(-1);
      if (name === undefined) throw new Error("no snapshot was written");
      const path = join(meta, name);
      return { path, content: await readFile(path, "utf8") };
    }

    /** What a run plans with the plugin taken out of the configuration. */
    async function plannedWithout() {
      const inputs = await inputsOf(false);
      const plan = await planPending({
        inputs,
        dialect,
        migrationsDir: dir,
        permissions: inputs.permissions,
      });
      if (plan === null) throw new Error("nothing was planned");
      return plan;
    }

    it("records whose each part is, and keeps them once the plugin is taken out", async () => {
      await writeWithPlugin();
      const file = parseSnapshotFile((await newest()).content, "x");
      expect(file.owners?.[NOTES_TABLE]?.[PLUGIN]?.indexes).toEqual([INDEX]);
      expect(file.owners?.users?.[PLUGIN]?.columns).toEqual([USER_COLUMN]);

      const plan = await plannedWithout();

      expect(plan.operations).toEqual([]);
      // And the snapshot the next migration writes keeps the record, so the run after it does too.
      expect(plan.pluginOwners[NOTES_TABLE]?.[PLUGIN]?.indexes).toEqual([
        INDEX,
      ]);
    });

    it("keeps nothing on the word of a history written before the record: the parts are dropped as before", async () => {
      await writeWithPlugin();
      const { path, content } = await newest();
      const parsed = JSON.parse(content) as Record<string, unknown>;
      delete parsed.owners;
      await writeFile(path, JSON.stringify(parsed, null, 2));

      const plan = await plannedWithout();

      expect(plan.operations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "drop_index",
            tableName: NOTES_TABLE,
          }),
          expect.objectContaining({
            type: "drop_column",
            tableName: "users",
            columnName: USER_COLUMN,
          }),
        ])
      );
    });
  });
}
