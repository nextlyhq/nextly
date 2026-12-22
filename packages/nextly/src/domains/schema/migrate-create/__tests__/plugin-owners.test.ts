/**
 * Which plugin added each part of an app's or a core table, recorded in every snapshot
 * (`SnapshotFile.owners`), and what a plugin taken out of the configuration keeps of them on the
 * roads that compare the configuration with the history (`appMigrationInputs`, then `planRun`).
 *
 * - The record round-trips: written with the snapshot in its canonical order, and read back.
 *   A file without it reads as before, and a malformed one is refused, naming the field.
 * - A departed plugin's index on an app collection's column and its column on `users` are kept:
 *   the plan with the plugin gone changes neither.
 * - A core table the departed plugin's column is kept on stays recorded, whether the plugin was its
 *   only contributor or not, so an unrelated migration keeps the column and the plugin added back
 *   plans no second add of it.
 * - A Schema Builder save scoped to one collection keeps the record of every table outside it.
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
import type { SchemaHook } from "../../extension/draft";
import { col } from "../../extension/dsl";
import { planPending } from "../../pending/plan-pending";
import type { TableSpec } from "../../pipeline/diff/types";
import { appMigrationInputs } from "../app-migration-inputs";
import { NO_APP_STREAM_TABLES } from "../app-stream";
import { generateMigration } from "../generate";
import { withDepartedPluginParts } from "../plugin-owners";
import type { GenerateScope } from "../scope";
import {
  parseSnapshotFile,
  SnapshotFileError,
  writeSnapshot,
  type PluginOwners,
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

/** The plugin's next release, whose hook no longer adds the index (its own change, not migrated yet). */
const NEXT_RELEASE = definePlugin({
  name: PLUGIN,
  version: "2.0.0",
  nextly: ">=0.0.0",
  contributes: {
    schema: {
      extend: [
        (({ schema }) => {
          schema.extendTable("users", {
            columns: { [USER_COLUMN]: col.shortText({ nullable: true }) },
          });
        }) satisfies SchemaHook,
      ],
    },
  },
});

/** The app's own column on `users`, so the plugin is not the table's only contributor. */
const APP_USER_COLUMN = "kpo_app_note";
const appOnUsers: SchemaHook = ({ schema }) => {
  schema.extendTable("users", {
    columns: { [APP_USER_COLUMN]: col.shortText({ nullable: true }) },
  });
};

/** Another app collection, which a Schema Builder save is scoped to. */
const OTHER_TABLE = "dc_kpo_other";
const other = (withExtra: boolean) =>
  defineCollection({
    slug: "kpo_other",
    fields: [
      text({ name: "name" }),
      ...(withExtra ? [number({ name: "extra" })] : []),
    ],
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

    interface Shape {
      /** The plugin as configured, or none. */
      plugin?: typeof THE_PLUGIN | typeof NEXT_RELEASE;
      /** The app's own hook adding to `users`. */
      appHook?: boolean;
      /** A field added to the app's own collection, an unrelated change. */
      noteExtra?: boolean;
      /** The other collection, and whether it has its extra field. */
      other?: { extra: boolean };
    }

    const configOf = (shape: Shape) =>
      ({
        collections: [
          shape.noteExtra === true
            ? defineCollection({
                slug: "kpo_notes",
                fields: [
                  text({ name: "title" }),
                  number({ name: "code" }),
                  text({ name: "later" }),
                ],
              })
            : NOTES,
          ...(shape.other === undefined ? [] : [other(shape.other.extra)]),
        ],
        singles: [],
        fieldGroups: [],
        plugins: shape.plugin === undefined ? [] : [shape.plugin],
        localization: undefined,
        db: {
          uiSchemaFile: "./ui-schema.json",
          migrationsDir: dir,
          ...(shape.appHook === true
            ? { schema: { extend: [appOnUsers] } }
            : {}),
        },
      }) as unknown as Parameters<typeof appMigrationInputs>[0]["config"];

    const inputsOf = (shape: Shape) =>
      appMigrationInputs({
        config: configOf(shape),
        projectRoot: dir,
        migrationsDir: dir,
        dialect,
        logger: quiet,
      });

    /** `migrate:create`'s own steps for `shape`, or a Builder save's where `scope` is given. */
    async function write(
      shape: Shape,
      name: string,
      scope?: GenerateScope
    ): Promise<void> {
      const inputs = await inputsOf(shape);
      const written = await generateMigration({
        name,
        dialect,
        migrationsDir: dir,
        collections: inputs.collections,
        singles: inputs.singles,
        components: inputs.components,
        previous: inputs.latest,
        metadataUpserts: inputs.metadataUpserts,
        previousMetadataUpserts: inputs.previousMetadataUpserts,
        appStream: inputs.appStream,
        permissions: inputs.permissions,
        nonInteractive: true,
        ...(scope === undefined ? {} : { scope }),
      });
      if (written === null) throw new Error(`${name}: nothing was written`);
    }

    const writeWithPlugin = () => write({ plugin: THE_PLUGIN }, "with_plugin");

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

    /** What a run plans for `shape`, as `migrate:check` and `nextly migrate` ask it. */
    async function planned(shape: Shape) {
      const inputs = await inputsOf(shape);
      const plan = await planPending({
        inputs,
        dialect,
        migrationsDir: dir,
        permissions: inputs.permissions,
      });
      if (plan === null) throw new Error("nothing was planned");
      return plan;
    }

    const plannedWithout = () => planned({});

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

    // Whether the plugin was the core table's only contributor or the app adds there too, the
    // kept column stays recorded on the table: an unrelated migration written without the plugin
    // keeps it, and the plugin added back finds it there rather than adding it a second time.
    // Whether the plugin was the core table's only contributor or the app adds there too, the
    // kept column stays recorded on the table through every later migration: each one written
    // without the plugin, its snapshot read back by the next, keeps it, and the plugin added back
    // finds it there rather than adding it a second time.
    for (const appHook of [false, true]) {
      it(`keeps its column on users through two later migrations, and plans no second add when it comes back (${appHook ? "beside the app's own column" : "its only contributor"})`, async () => {
        await write({ plugin: THE_PLUGIN, appHook }, "with_plugin");

        const runs: Shape[] = [
          { appHook, noteExtra: true },
          { appHook, noteExtra: true, other: { extra: false } },
        ];
        for (const [index, shape] of runs.entries()) {
          await write(shape, `unrelated_${index}`);
          const file = parseSnapshotFile((await newest()).content, "x");
          expect(file.owners?.users?.[PLUGIN]?.columns, `run ${index}`).toEqual(
            [USER_COLUMN]
          );
          expect(file.contributions?.users?.columns, `run ${index}`).toContain(
            USER_COLUMN
          );
          expect(
            file.snapshot.tables
              .find(table => table.name === "users")
              ?.columns.map(column => column.name),
            `run ${index}`
          ).toContain(USER_COLUMN);
          expect((await planned(shape)).operations, `run ${index}`).toEqual([]);
        }

        const back = await planned({ ...runs[1], plugin: THE_PLUGIN });
        expect(back.operations).toEqual([]);
      });
    }

    it("a Schema Builder save scoped to another collection keeps the owners of the tables outside it", async () => {
      await write(
        { plugin: THE_PLUGIN, other: { extra: false } },
        "with_plugin"
      );

      // The plugin's next release no longer adds the index; the save is about another collection,
      // so the notes table, and whose its index is, stay as the history recorded them.
      await write(
        { plugin: NEXT_RELEASE, other: { extra: true } },
        "save_other",
        {
          kind: "collection",
          slug: "kpo_other",
          tables: new Set([OTHER_TABLE]),
        }
      );
      const file = parseSnapshotFile((await newest()).content, "x");
      expect(file.owners?.[NOTES_TABLE]?.[PLUGIN]?.indexes).toEqual([INDEX]);

      // So once the plugin is taken out, its index is still kept.
      const plan = await planned({ other: { extra: true } });
      expect(
        plan.operations.filter(
          op => "tableName" in op && op.tableName === NOTES_TABLE
        )
      ).toEqual([]);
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

/**
 * What a departed plugin's part goes with, judged on the snapshots alone (`withDepartedPluginParts`):
 * a check or an index whose expression or predicate names a column the change removes, and a foreign
 * key whose referenced table the change removes, go with them; what stands on what remains is kept.
 */
describe("a departed plugin's part goes with what it stands on", () => {
  const column = (name: string) => ({ name, type: "text", nullable: true });
  const NOTES_BEFORE: TableSpec = {
    name: NOTES_TABLE,
    columns: [column("id"), column("code"), column("title"), column("p_ref")],
    indexes: [
      {
        name: "idx_p_expr",
        columns: [],
        unique: false,
        expression: "lower(code)",
      },
      {
        name: "idx_p_part",
        columns: ["title"],
        unique: false,
        where: "code > 0",
      },
      { name: "idx_p_title", columns: ["title"], unique: false },
    ],
    checks: [
      { name: "ck_p_code", sql: "code >= 0" },
      { name: "ck_p_title", sql: "title <> ''" },
    ],
    foreignKeys: [
      {
        name: "fk_p_ref",
        columns: ["p_ref"],
        referencesTable: OTHER_TABLE,
        referencesColumns: ["id"],
        onDelete: "no action",
        onUpdate: "no action",
      },
    ],
  };
  const OTHER: TableSpec = { name: OTHER_TABLE, columns: [column("id")] };
  // The app removed `code` and the other collection; the plugin's parts are on nothing desired.
  const NOTES_AFTER: TableSpec = {
    name: NOTES_TABLE,
    columns: [column("id"), column("title"), column("p_ref")],
    indexes: [],
    checks: [],
    foreignKeys: [],
  };
  const owners: PluginOwners = {
    [NOTES_TABLE]: {
      [PLUGIN]: {
        columns: ["p_ref"],
        indexes: ["idx_p_expr", "idx_p_part", "idx_p_title"],
        foreignKeys: ["fk_p_ref"],
        checks: ["ck_p_code", "ck_p_title"],
      },
    },
  };

  it("keeps only what stands on columns and tables the change keeps", () => {
    const snapshots = {
      previous: { tables: [NOTES_BEFORE, OTHER] },
      desired: { tables: [NOTES_AFTER] },
      written: { tables: [NOTES_AFTER] },
      contributions: {},
    };
    const kept = withDepartedPluginParts(snapshots, {
      previousOwners: owners,
      tables: { ...NO_APP_STREAM_TABLES, configuredPlugins: new Set() },
    }).desired.tables[0];

    expect(kept?.indexes?.map(index => index.name)).toEqual(["idx_p_title"]);
    expect(kept?.checks?.map(check => check.name)).toEqual(["ck_p_title"]);
    expect(kept?.foreignKeys).toEqual([]);
  });
});
