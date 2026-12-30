/**
 * What a plugin taken out of the configuration leaves keeps the shape the migration history
 * recorded for it, on the roads that compare the configuration with that history
 * (`appMigrationInputs`, then `planRun`, as `migrate:create`, `migrate:check` and a Schema Builder
 * save plan):
 *
 * - the departed plugin's own collection keeps its whole recorded table: the column and the index
 *   its schema hook added, the index the app's own hook added there, and the JSON column of its own
 *   field type, which nothing registers any more and whose declaration alone maps to text;
 * - an app collection's field of the departed plugin's type, recorded or new, is refused before
 *   anything is written, naming the field and its type: nothing can say how it is stored, so no
 *   road guesses text.
 *
 * What separates the rule from a plausible broken one: the first migration is written with the
 * plugin configured, and the first case checks that it recorded the parts in question (the JSON
 * column, the hooks' indexes and column) before checking that the plan with the plugin gone leaves
 * them alone. A plan that found nothing to compare would also be empty; one that read the parts
 * recorded and kept them is the only one that is empty after that check.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defineCollection, defineFieldGroup, text } from "../../../../config";
import { definePlugin } from "../../../../plugins/plugin-context";
import { fieldGroupTableNameFor } from "../../../field-groups/services/field-group-storage-names";
import type { SchemaHook } from "../../extension/draft";
import { col } from "../../extension/dsl";
import {
  clearFieldTypes,
  registerFieldType,
} from "../../field-types/field-type-registry";
import type { TableSpec } from "../../pipeline/diff/types";
import { planPending } from "../../pending/plan-pending";
import { appMigrationInputs } from "../app-migration-inputs";
import { declaredPermissionsOf } from "../declared-permissions";
import { generateMigration } from "../generate";

const PLUGIN = "@test/krs";
const EVENTS_TABLE = "dc_krs_events";
/** The plugin's own field type, stored as JSON. */
const RATING = "krs-rating";
/** What the plugin's schema hook adds to its own collection's table. */
const HOOK_INDEX = "idx_krs_venue";
const HOOK_COLUMN = "krs_stamp";
/** The index the app's own hook adds to the plugin's collection's table, while it is there. */
const APP_INDEX = "idx_krs_app_venue";

/** The plugin's collection, with a field of the plugin's own type. */
const EVENTS = defineCollection({
  slug: "krs_events",
  fields: [
    text({ name: "venue", validation: { maxLength: 60 } }),
    { name: "score", type: RATING } as never,
  ],
});

/** The same collection translated, its field of the plugin's type among the translated ones. */
const TRANSLATED_EVENTS = defineCollection({
  slug: "krs_events",
  localized: true,
  fields: [
    // Kept on the main table, where the plugin's hook indexes it.
    text({ name: "venue", localized: false, validation: { maxLength: 60 } }),
    { name: "score", type: RATING, localized: true } as never,
  ],
});

/** The plugin's field group, with a field of the plugin's own type. */
const CARD = defineFieldGroup({
  slug: "krs_card",
  fields: [text({ name: "heading" }), { name: "rate", type: RATING } as never],
});
/** Its table on the current field-group names, which a new project's history starts on. */
const CARD_TABLE = fieldGroupTableNameFor("current", "krs_card");
/** The column the app's own hook adds to the field group's table, while it is there. */
const APP_CARD_COLUMN = "krs_app_mark";

/** The plugin: its collection, its field type, and a hook adding to its collection's table. */
const THE_PLUGIN = definePlugin({
  name: PLUGIN,
  version: "1.0.0",
  nextly: ">=0.0.0",
  contributes: {
    collections: [EVENTS],
    fieldGroups: [CARD],
    fieldTypes: [
      { type: RATING, storage: "json", component: "@test/krs/rating" },
    ],
    schema: {
      extend: [
        // Typed here: the literal is cast whole (its collection's field names a type the config
        // surface does not list), so the hook takes no type from it.
        (({ schema }) => {
          schema.extendTable(EVENTS_TABLE, {
            columns: { [HOOK_COLUMN]: col.shortText({ nullable: true }) },
            indexes: [{ columns: ["venue"], name: HOOK_INDEX }],
          });
        }) satisfies SchemaHook,
      ],
    },
  },
} as never);

/** The app's own hook: an index on the plugin's collection's table, while the table is there. */
const appHook: SchemaHook = ({ schema }) => {
  if (schema.getTable(EVENTS_TABLE) !== undefined) {
    schema.extendTable(EVENTS_TABLE, {
      // Over two columns, so it is not the plugin's index again: one shape is kept once.
      indexes: [{ columns: ["venue", "created_at"], name: APP_INDEX }],
    });
  }
  // And a column on the plugin's field group's table, while that is there.
  if (schema.getTable(CARD_TABLE) !== undefined) {
    schema.extendTable(CARD_TABLE, {
      columns: { [APP_CARD_COLUMN]: col.shortText({ nullable: true }) },
    });
  }
};

/** The app's own collection, with `fields`. */
const notes = (fields: unknown[]) =>
  defineCollection({
    slug: "krs_notes",
    fields: [text({ name: "body" }), ...(fields as never[])],
  });

const RATED = { name: "rating", type: RATING };

for (const dialect of ["postgresql", "mysql", "sqlite"] as const) {
  describe(`what a departed plugin leaves keeps its recorded shape (${dialect})`, () => {
    let dir: string;
    const quiet = { warn: () => undefined, error: () => undefined };

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "nextly-kept-shape-"));
      clearFieldTypes();
    });

    afterEach(async () => {
      clearFieldTypes();
      await rm(dir, { recursive: true, force: true });
    });

    /** The configuration `loadConfig` returns: the plugin's collection folded in while it is there. */
    function configOf(options: {
      withPlugin: boolean;
      noteFields?: unknown[];
      /** The plugin's collection translated (`TRANSLATED_EVENTS`). */
      translated?: boolean;
      /** The plugin's field group folded in while the plugin is there. */
      card?: boolean;
    }): Parameters<typeof appMigrationInputs>[0]["config"] {
      return {
        collections: [
          notes(options.noteFields ?? []),
          ...(options.withPlugin
            ? [options.translated === true ? TRANSLATED_EVENTS : EVENTS]
            : []),
        ],
        singles: [],
        fieldGroups: options.withPlugin && options.card === true ? [CARD] : [],
        plugins: options.withPlugin ? [THE_PLUGIN] : [],
        localization: undefined,
        db: {
          uiSchemaFile: "./ui-schema.json",
          migrationsDir: dir,
          schema: { extend: [appHook] },
        },
      } as unknown as Parameters<typeof appMigrationInputs>[0]["config"];
    }

    const inputsOf = (config: ReturnType<typeof configOf>) =>
      appMigrationInputs({
        config,
        projectRoot: dir,
        migrationsDir: dir,
        dialect: dialect satisfies SupportedDialect,
        logger: quiet,
      });

    /** `migrate:create`'s own steps, writing the next migration of `config`. */
    async function write(
      config: ReturnType<typeof configOf>,
      name: string
    ): Promise<void> {
      const inputs = await inputsOf(config);
      await generateMigration({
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
        permissions: declaredPermissionsOf(config as never, {
          collections: inputs.collections,
          singles: inputs.singles,
        }),
        nonInteractive: true,
      });
    }

    /** What a run would plan for `config`, as `migrate:check` and `nextly migrate` ask it. */
    async function planned(config: ReturnType<typeof configOf>) {
      const inputs = await inputsOf(config);
      const plan = await planPending({
        inputs,
        dialect,
        migrationsDir: dir,
        permissions: inputs.permissions,
      });
      if (plan === null) throw new Error("nothing was planned");
      return plan;
    }

    /** The newest snapshot's table `name`, as the history recorded it. */
    async function recorded(name: string): Promise<TableSpec | undefined> {
      const meta = join(dir, "meta");
      const newest = (await readdir(meta))
        .filter(file => file.endsWith(".snapshot.json"))
        .sort()
        .at(-1);
      if (newest === undefined) return undefined;
      const file = JSON.parse(await readFile(join(meta, newest), "utf8")) as {
        snapshot: { tables: TableSpec[] };
      };
      return file.snapshot.tables.find(table => table.name === name);
    }

    /** The plugin's field type as the loader registers it while the plugin is configured. */
    const registered = () =>
      registerFieldType({
        type: RATING,
        storage: "json",
        component: "@test/krs/rating",
      } as never);

    it("keeps the departed plugin's collection whole: its hook's parts, the app hook's index, and its own type's column", async () => {
      registered();
      await write(configOf({ withPlugin: true }), "with_plugin");
      // What the history recorded, so an empty plan below is about keeping it and not about absence.
      const table = await recorded(EVENTS_TABLE);
      expect(table?.columns.map(column => column.name)).toEqual(
        expect.arrayContaining([HOOK_COLUMN, "score"])
      );
      expect(table?.indexes?.map(index => index.name)).toEqual(
        expect.arrayContaining([HOOK_INDEX, APP_INDEX])
      );
      const score = table?.columns.find(column => column.name === "score");
      // JSON where the dialect has it (`jsonb` on PostgreSQL); SQLite keeps JSON as text.
      expect(score?.type).toMatch(dialect === "sqlite" ? /^text$/ : /json/);

      // The plugin is taken out of the configuration: its type is no longer registered.
      clearFieldTypes();
      const plan = await planned(configOf({ withPlugin: false }));

      expect(
        plan.operations.filter(
          op => "tableName" in op && op.tableName === EVENTS_TABLE
        )
      ).toEqual([]);
      expect(
        plan.desiredSnapshot.tables.find(t => t.name === EVENTS_TABLE)
      ).toEqual(
        expect.objectContaining({
          columns: expect.arrayContaining([
            expect.objectContaining({ name: HOOK_COLUMN }),
            expect.objectContaining({ name: "score", type: score?.type }),
          ]),
          indexes: expect.arrayContaining([
            expect.objectContaining({ name: HOOK_INDEX }),
            expect.objectContaining({ name: APP_INDEX }),
          ]),
        })
      );
      expect(plan.operations).toEqual([]);
    });

    it("keeps a departed plugin's field group whole on the current names: its own type's column and the app hook's", async () => {
      registered();
      await write(configOf({ withPlugin: true, card: true }), "with_plugin");
      const table = await recorded(CARD_TABLE);
      expect(table?.columns.map(column => column.name)).toEqual(
        expect.arrayContaining([APP_CARD_COLUMN, "rate"])
      );
      const rate = table?.columns.find(column => column.name === "rate");
      expect(rate?.type).toMatch(dialect === "sqlite" ? /^text$/ : /json/);

      clearFieldTypes();
      const plan = await planned(configOf({ withPlugin: false }));

      expect(
        plan.desiredSnapshot.tables.find(t => t.name === CARD_TABLE)?.columns
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: APP_CARD_COLUMN }),
          expect.objectContaining({ name: "rate", type: rate?.type }),
        ])
      );
      expect(plan.operations).toEqual([]);
    });

    it("plans no change to the translations table of a translated departed collection with a field of its own type", async () => {
      registered();
      await write(
        configOf({ withPlugin: true, translated: true }),
        "with_plugin"
      );
      // The translations table holds the field's column, written by its own file.
      const companions = (await readdir(dir)).filter(name =>
        name.includes("localization_krs_events")
      );
      expect(companions).toHaveLength(1);
      expect(await readFile(join(dir, companions[0] ?? ""), "utf8")).toContain(
        "score"
      );

      clearFieldTypes();
      const plan = await planned(configOf({ withPlugin: false }));

      expect(plan.hasCompanions).toBe(false);
      expect(plan.retypesPlans).toEqual([]);
      expect(plan.operations).toEqual([]);
    });

    it("refuses an app field of the departed plugin's type before anything is written, naming the field and its type", async () => {
      registered();
      await write(
        configOf({ withPlugin: true, noteFields: [RATED] }),
        "with_plugin"
      );
      const before = await readdir(dir);

      clearFieldTypes();
      // Its column was made by the plugin's type, and a new one would have no storage to take:
      // both are refused, before a migration or a plan, as every road that reads the history asks.
      const refused = {
        code: "VALIDATION_ERROR",
        publicData: {
          errors: expect.arrayContaining([
            expect.objectContaining({
              path: "collections.krs_notes.rating.type",
              code: "FIELD_TYPE_INVALID",
              message: expect.stringContaining(`'${RATING}'`),
            }),
          ]),
        },
      };
      await expect(
        planned(configOf({ withPlugin: false, noteFields: [RATED] }))
      ).rejects.toMatchObject(refused);
      await expect(
        write(
          configOf({
            withPlugin: false,
            noteFields: [RATED, { name: "stars", type: RATING }],
          }),
          "new_field"
        )
      ).rejects.toMatchObject({
        code: "VALIDATION_ERROR",
        publicData: {
          errors: expect.arrayContaining([
            expect.objectContaining({
              path: "collections.krs_notes.stars.type",
              code: "FIELD_TYPE_INVALID",
            }),
          ]),
        },
      });
      expect(await readdir(dir)).toEqual(before);
    });
  });
}
