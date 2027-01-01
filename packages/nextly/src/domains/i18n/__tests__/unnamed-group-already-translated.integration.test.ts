/**
 * A site that was translated before the fix keeps the value a translated field inside a group with
 * no name holds, on every dialect, for a collection and a field group.
 *
 * Before the fix such a field had no column in the translations table: the earlier release stored
 * its one value on the main row. The fix gives it its translations column and no main column, and
 * upgrading changes none of the entity's fields, so nothing that compares the fields before and
 * after sees the field join translation. What moves the value is the layout itself: the main
 * column still there and filled, the translations table without it. Each case builds that layout by
 * hand, in the database and in the history the Builder's saves recorded, then takes one road the
 * upgraded site can take:
 *
 * - a development start, which adds the translations column and copies the value into the default
 *   language's row, dropping nothing;
 * - a Builder save that does not touch the field, which copies the value before the push drops the
 *   main column;
 * - production after the deploy and before `nextly migrate`, where the translations column is
 *   missing: a read and a save lose nothing, and a refusal says to run the migration.
 *
 * `migrate:create` and `migrate` are proven in `unnamed-group-already-translated-migration`.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import { dispatchComponents } from "../../../dispatcher/handlers/component-dispatcher";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { introspectLiveSnapshot } from "../../schema/pipeline/diff/introspect-live";
import type { ColumnSpec } from "../../schema/pipeline/diff/types";
import {
  getColumnDescriptor,
  getComponentRowColumnDescriptor,
} from "../../schema/services/field-column-descriptor";
import { buildOverlaySeedStatements } from "../migration/generate-up";
import { resolveTransitionStore } from "../migration/transition-recorder";
import {
  markI18nSeedPendingSeeded,
  readI18nSeededFromMain,
  readI18nSeedPending,
  recordI18nSeedPending,
} from "../migration/transition-state";
import { reconcileCompanionColumns } from "../runtime/companion-io";
import {
  expireCompanionReadiness,
  forgetCompanionReadiness,
} from "../runtime/companion-readiness";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";

// As every installation stores translations: per language (`storage-layout`).
perLanguageStorageSuite();

interface Entries {
  createEntry(
    params: {
      collectionName: string;
      overrideAccess?: boolean;
      locale?: string;
    },
    data: Record<string, unknown>
  ): Promise<{ success: boolean; data: unknown; message?: string }>;
  updateEntry(
    params: {
      collectionName: string;
      entryId: string;
      overrideAccess?: boolean;
      locale?: string;
    },
    data: Record<string, unknown>
  ): Promise<{ success: boolean; message?: string }>;
  getEntry(params: {
    collectionName: string;
    entryId: string;
    overrideAccess?: boolean;
    locale?: string;
  }): Promise<{ success: boolean; data: unknown; message?: string }>;
}

interface CollectionsHandler {
  createCollection(
    data: Record<string, unknown>
  ): Promise<{ success: boolean; message?: string }>;
  getEntryService(): Entries;
}

/** The entity's own translated field, and one inside a group with no name. */
const FIELDS = [
  { name: "heading", type: "text" },
  { type: "group", fields: [{ name: "subtitle", type: "text" }] },
];
/** The same fields and one more: a save that does not touch `subtitle`. */
const WITH_EXTRA = [...FIELDS, { name: "extra", type: "text" }];

const DB = { migrationsDir: "./migrations", uiSchemaFile: "./ui-schema.json" };

// A server database boots, and runs each Builder save, slower than SQLite, the more so beside
// other runs.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

function quote(dialect: TestDialect, name: string): string {
  return dialect === "mysql" ? `\`${name}\`` : `"${name}"`;
}

/** The text a refusal tells its reader, whichever form it comes in. */
function told(result: unknown): string {
  if (result instanceof Error) {
    return `${result.message} ${String((result as { publicMessage?: unknown }).publicMessage)}`;
  }
  return JSON.stringify(result);
}

/** Where an entity's values live: its main table and the column naming a row of it. */
interface Layout {
  main: string;
  /** The main row holding the value. */
  row: string;
  fieldGroup: boolean;
}

describeEachDialect(
  "a translated field inside a group with no name, on a site translated before the fix",
  dialect => {
    let current: TestNextly;
    const q = (name: string) => quote(dialect, name);

    beforeEach(async () => {
      // The Builder's saves run their migrations in development only.
      vi.stubEnv("NODE_ENV", "development");
      current = await createTestNextly({
        dialect,
        collections: [],
        db: DB,
        localization: { locales: ["en", "es"], defaultLocale: "en" },
      });
    });

    afterEach(async () => {
      await current.destroy();
      vi.unstubAllEnvs();
    });

    function handler(): CollectionsHandler {
      return current.getService(
        "collectionsHandler"
      ) as unknown as CollectionsHandler;
    }

    function adapter() {
      return current.adapter as unknown as Parameters<
        typeof reconcileCompanionColumns
      >[0] & {
        executeQuery<R>(statement: string): Promise<R[]>;
        getDrizzle(): unknown;
      };
    }

    function query<R>(sql: string): Promise<R[]> {
      return adapter().executeQuery<R>(sql);
    }

    async function columnsOf(table: string): Promise<string[]> {
      const live = await introspectLiveSnapshot(
        adapter().getDrizzle(),
        dialect,
        [table]
      );
      return live.tables[0]?.columns.map(c => c.name) ?? [];
    }

    /** `subtitle` in each language's translations row of `parent`. */
    async function translated(
      companion: string,
      parent: string
    ): Promise<Record<string, unknown>> {
      const rows = await query<{ locale: string; subtitle: unknown }>(
        `SELECT ${q("_locale")} AS locale, ${q("subtitle")} AS subtitle FROM ${q(companion)} WHERE ${q("_parent")} = '${parent}'`
      );
      return Object.fromEntries(rows.map(r => [r.locale, r.subtitle]));
    }

    /** `subtitle` on the main row. */
    async function onMain(layout: Layout): Promise<unknown> {
      const [row] = await query<{ subtitle: unknown }>(
        `SELECT ${q("subtitle")} AS subtitle FROM ${q(layout.main)} WHERE ${q("id")} = '${layout.row}'`
      );
      return row?.subtitle;
    }

    /**
     * The layout the earlier release left: `subtitle`'s value on the main row, in a column of the
     * type a shared field of its kind has, and no `subtitle` in the translations table. The
     * history the Builder's saves recorded says the same, as the earlier release wrote it: every
     * snapshot holds the two tables as the database now has them, so only the snapshots change and
     * no applied file's checksum moves.
     */
    async function asBeforeTheFix(layout: Layout, value: string) {
      const describe = layout.fieldGroup
        ? getComponentRowColumnDescriptor
        : getColumnDescriptor;
      const shared = describe(
        { name: "subtitle", type: "text", localized: false } as Parameters<
          typeof describe
        >[0],
        dialect,
        layout.fieldGroup ? "fieldGroup" : "collection"
      );
      if (!shared) throw new Error("subtitle has no column");
      const companion = `${layout.main}_locales`;
      await query(
        `ALTER TABLE ${q(layout.main)} ADD COLUMN ${q("subtitle")} ${shared.dialectType}`
      );
      await query(
        `UPDATE ${q(layout.main)} SET ${q("subtitle")} = '${value}' WHERE ${q("id")} = '${layout.row}'`
      );
      await query(`ALTER TABLE ${q(companion)} DROP COLUMN ${q("subtitle")}`);

      const live = await introspectLiveSnapshot(
        adapter().getDrizzle(),
        dialect,
        [layout.main, companion]
      );
      const columns = new Map<string, ColumnSpec[]>(
        live.tables.map(t => [t.name, t.columns])
      );
      const meta = join(current.basePath, "migrations", "meta");
      for (const file of readdirSync(meta).filter(f =>
        f.endsWith(".snapshot.json")
      )) {
        const path = join(meta, file);
        const parsed = JSON.parse(readFileSync(path, "utf-8")) as {
          snapshot: {
            tables: {
              name: string;
              columns: ColumnSpec[];
              localizedColumns?: string[];
            }[];
          };
        };
        for (const table of parsed.snapshot.tables) {
          const now = columns.get(table.name);
          if (!now) continue;
          table.columns = now;
          if (table.localizedColumns) {
            table.localizedColumns = table.localizedColumns.filter(
              c => c !== "subtitle"
            );
          }
        }
        writeFileSync(path, JSON.stringify(parsed, null, 2));
      }
      // The process saw the translations table with the column; it forgets what it saw, as a
      // process started on this database would know nothing of it. Forgotten, not aged: a
      // production process keeps a verdict until a schema change, however old.
      forgetCompanionReadiness(current.adapter as object);
      expect(await columnsOf(layout.main)).toContain("subtitle");
      expect(await columnsOf(companion)).not.toContain("subtitle");
    }

    function applyCollection(fields: unknown[], schemaVersion: number) {
      return dispatchCollections(
        {} as unknown as Parameters<typeof dispatchCollections>[0],
        "applySchemaChanges",
        { collectionName: "posts" },
        { fields, confirmed: true, schemaVersion }
      );
      // The process saw the tables as they were; it is told to look again.
      expireCompanionReadiness(current.adapter as object);
    }

    /** A translated collection `posts` as the earlier release left it, its value on the main row. */
    async function seedCollection(): Promise<Layout> {
      const created = await handler().createCollection({
        name: "posts",
        label: "Post",
        localized: true,
        fields: [FIELDS[0]],
      });
      expect(created.success, JSON.stringify(created)).toBe(true);
      await applyCollection(FIELDS, 1);
      const english = await handler()
        .getEntryService()
        .createEntry(
          { collectionName: "posts", overrideAccess: true, locale: "en" },
          { heading: "Hello", subtitle: "placeholder" }
        );
      expect(english.success, JSON.stringify(english)).toBe(true);
      const layout = {
        main: "dc_posts",
        row: String((english.data as { id: unknown }).id),
        fieldGroup: false,
      };
      await asBeforeTheFix(layout, "Kept");
      return layout;
    }

    function fieldGroups() {
      return current.getService("fieldGroupRegistryService") as unknown as {
        getComponentBySlug(
          slug: string
        ): Promise<{ schemaVersion?: number; tableName: string } | null>;
      };
    }

    async function applyFieldGroup(fields: unknown[]) {
      const loaded = await fieldGroups().getComponentBySlug("lug_parts");
      return dispatchComponents(
        "applyComponentSchemaChanges",
        { slug: "lug_parts" },
        { fields, confirmed: true, schemaVersion: loaded?.schemaVersion }
      );
    }

    /**
     * A translated field group placed in a collection, as the earlier release left it: the
     * placement's value on its row of the field group's table. `entry` is the collection's entry.
     */
    async function seedFieldGroup(): Promise<Layout & { entry: string }> {
      await dispatchComponents(
        "createComponent",
        {},
        {
          slug: "lug_parts",
          label: "Parts",
          localized: true,
          fields: [FIELDS[0]],
        }
      );
      await applyFieldGroup(FIELDS);
      const created = await handler().createCollection({
        name: "posts",
        label: "Post",
        localized: true,
        fields: [
          FIELDS[0],
          { name: "part", type: "component", component: "lug_parts" },
        ],
      });
      expect(created.success, JSON.stringify(created)).toBe(true);
      const english = await handler()
        .getEntryService()
        .createEntry(
          { collectionName: "posts", overrideAccess: true, locale: "en" },
          { heading: "Hello", part: { heading: "Part", subtitle: "x" } }
        );
      expect(english.success, JSON.stringify(english)).toBe(true);
      const main = (await fieldGroups().getComponentBySlug("lug_parts"))!
        .tableName;
      const [row] = await query<{ id: unknown }>(
        `SELECT ${q("id")} AS id FROM ${q(main)}`
      );
      const layout = { main, row: String(row?.id), fieldGroup: true };
      await asBeforeTheFix(layout, "Kept");
      return { ...layout, entry: String((english.data as { id: unknown }).id) };
    }

    async function readPost(id: string, locale = "en") {
      return handler().getEntryService().getEntry({
        collectionName: "posts",
        entryId: id,
        overrideAccess: true,
        locale,
      });
    }

    async function subtitleRead(
      id: string,
      fieldGroup: boolean
    ): Promise<unknown> {
      const read = await readPost(id);
      expect(read.success, JSON.stringify(read)).toBe(true);
      const data = read.data as Record<string, unknown>;
      return fieldGroup
        ? (data.part as Record<string, unknown> | undefined)?.subtitle
        : data.subtitle;
    }

    /** The reconcile a development start runs for the entity, over the app's own records. */
    async function developmentStart(layout: Layout) {
      const transitionStore = await resolveTransitionStore(
        adapter() as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      return reconcileCompanionColumns(adapter(), {
        builtBy: layout.fieldGroup ? "fieldGroup" : "collection",
        slug: layout.fieldGroup ? "lug_parts" : "posts",
        tableName: layout.main,
        fields: FIELDS as { name: string; type: string }[],
        dialect,
        status: false,
        defaultLocale: "en",
        kind: layout.fieldGroup ? "fieldGroup" : "collection",
        transitionStore,
      });
    }

    for (const kind of ["collection", "field group"] as const) {
      const fieldGroup = kind === "field group";
      const seed = async () => {
        if (!fieldGroup) {
          const layout = await seedCollection();
          return { ...layout, entry: layout.row };
        }
        return seedFieldGroup();
      };

      it(`a ${kind}: a development start copies the value into English's row, dropping nothing`, async () => {
        const layout = await seed();

        expect(await developmentStart(layout)).toBe(true);

        expect(await translated(`${layout.main}_locales`, layout.row)).toEqual({
          en: "Kept",
        });
        // A start drops nothing: the main column is still there, with its value, copied before
        // anything takes it away.
        expect(await onMain(layout)).toBe("Kept");
        expect(await subtitleRead(layout.entry, fieldGroup)).toBe("Kept");
      });

      it(`a ${kind}: a Builder save that does not touch the field copies the value before dropping the main column`, async () => {
        const layout = await seed();

        if (fieldGroup) await applyFieldGroup(WITH_EXTRA);
        else await applyCollection(WITH_EXTRA, 2);

        // The main column is gone, and its value is English's.
        expect(await columnsOf(layout.main)).not.toContain("subtitle");
        expect(await translated(`${layout.main}_locales`, layout.row)).toEqual({
          en: "Kept",
        });
        expect(await subtitleRead(layout.entry, fieldGroup)).toBe("Kept");
      });

      // The start leaves the main column standing beside the companion, so the default language's
      // value exists in BOTH tables — the companion's is the one reads and writes serve, and an
      // edit made after the start lands there. The save's move of the still-standing main column
      // then copies that stale value into the companion as it drops the column: written companion
      // values must survive the move (`keepWritten`, as the column's own seed keeps), or every
      // edit made between the start and the save is lost.
      it(`a ${kind}: the move of a still-standing main column keeps an English edit made after the start`, async () => {
        const layout = await seed();

        await developmentStart(layout);

        // The edit, made in the companion after the start; and a second entry created after it,
        // whose value never touched the main column.
        await query(
          `UPDATE ${q(`${layout.main}_locales`)} SET ${q("subtitle")} = 'Edited' WHERE ${q("_parent")} = '${layout.row}' AND ${q("_locale")} = 'en'`
        );
        const second = fieldGroup
          ? null
          : await handler()
              .getEntryService()
              .createEntry(
                { collectionName: "posts", overrideAccess: true, locale: "en" },
                { heading: "Second", subtitle: "Fresh" }
              );
        expect(second === null || second.success, JSON.stringify(second)).toBe(
          true
        );
        const secondId =
          second === null ? null : String((second.data as { id: unknown }).id);

        // The move the save's apply runs for the main column the start left standing: the field
        // as the main table still holds it (shared), and as the change leaves it (translated).
        const { moveValuesOfFieldsJoiningTranslation } = await import(
          "../../i18n/runtime/move-joining-values"
        );
        const { resolveTransitionStore } = await import(
          "../../i18n/migration/transition-recorder"
        );
        // The record of the copy is the one the start left, as it left it.
        const transitionStore = await resolveTransitionStore(
          adapter() as unknown as Parameters<typeof resolveTransitionStore>[0]
        );
        const moved = await moveValuesOfFieldsJoiningTranslation(
          adapter() as unknown as Parameters<
            typeof moveValuesOfFieldsJoiningTranslation
          >[0],
          {
            slug: fieldGroup ? "lug_parts" : "posts",
            tableName: layout.main,
            builtBy: fieldGroup ? "fieldGroup" : "collection",
            defaultLocale: "en",
            oldFields: [
              { name: "heading", type: "text", localized: true },
              { name: "subtitle", type: "text", localized: false },
            ],
            newFields: FIELDS as Parameters<
              typeof moveValuesOfFieldsJoiningTranslation
            >[1]["newFields"],
            wasLocalized: true,
            isLocalized: true,
            wasStatus: false,
            status: false,
            kind: fieldGroup ? "fieldGroup" : "collection",
            transitionStore,
          }
        );
        expect(moved).toContain("subtitle");

        // The values written after the start are still there — the stale main value did not come
        // back over them.
        expect(await subtitleRead(layout.entry, fieldGroup)).toBe("Edited");
        if (secondId !== null) {
          expect(await subtitleRead(secondId, fieldGroup)).toBe("Fresh");
        }
      });

      it(`a ${kind}: in production before the migration, a read and a save lose nothing, and a refusal says to run it`, async () => {
        const layout = await seed();
        vi.stubEnv("NODE_ENV", "production");

        const read = await readPost(layout.entry).catch((e: unknown) => e);
        const saved = await handler()
          .getEntryService()
          .updateEntry(
            {
              collectionName: "posts",
              entryId: layout.entry,
              overrideAccess: true,
              locale: "en",
            },
            fieldGroup
              ? {
                  heading: "Hello again",
                  part: { heading: "Part", subtitle: "Changed" },
                  _overwrite: true,
                }
              : {
                  heading: "Hello again",
                  subtitle: "Changed",
                  _overwrite: true,
                }
          )
          .catch((e: unknown) => e);

        // Both are refused, saying to run the migration, and neither reaches the driver.
        for (const result of [read, saved]) {
          const said = told(result);
          expect(said).toContain("nextly migrate");
          expect(said).not.toMatch(
            /Failed query|no such column|does not exist|Unknown column/
          );
        }
        // The value is where the earlier release left it, for the migration to move.
        expect(await onMain(layout)).toBe("Kept");
      });
    }

    // The start's copy leaves the companion authoritative while the main column still stands
    // beside it, so a value the author clears afterwards is a write to keep: a move that later
    // drops the main column must not read the null as a cell its copy still owes and bring the
    // stale main value back. Nothing is recorded by hand: the start leaves its own state. Both
    // moves that copy such a column are run as they run: the apply's planner, which a push runs
    // before its drops (`planJoiningMovesForApply`), and the one a Single's or a field group's
    // save runs (`moveValuesOfFieldsJoiningTranslation`).
    it("a collection: a value cleared after the start stays cleared through the moves that drop the main column", async () => {
      const layout = await seedCollection();
      expect(await developmentStart(layout)).toBe(true);
      expect(await subtitleRead(layout.row, false)).toBe("Kept");

      // The author clears the field in English, after the start.
      const cleared = await handler().getEntryService().updateEntry(
        {
          collectionName: "posts",
          entryId: layout.row,
          overrideAccess: true,
          locale: "en",
        },
        { subtitle: null, _overwrite: true }
      );
      expect(cleared.success, JSON.stringify(cleared)).toBe(true);
      expect(await translated("dc_posts_locales", layout.row)).toEqual({
        en: null,
      });
      expect(await onMain(layout)).toBe("Kept");

      // The apply's move of the main column a push drops.
      const { planJoiningMovesForApply } = await import(
        "../migration/field-joins-translation"
      );
      const planned = await planJoiningMovesForApply({
        desired: {
          collections: {
            posts: {
              slug: "posts",
              tableName: "dc_posts",
              fields: FIELDS as Parameters<
                typeof planJoiningMovesForApply
              >[0]["desired"]["collections"][string]["fields"],
              localized: true,
              builderOwned: true,
            },
          },
          singles: {},
          components: {},
        },
        operations: [
          {
            type: "drop_column",
            tableName: "dc_posts",
            columnName: "subtitle",
          },
        ],
        db: adapter().getDrizzle(),
        dialect,
        defaultLocale: "en",
      });
      expect(planned.moved.map(m => m.fieldName)).toEqual(["subtitle"]);
      for (const statement of planned.statements) await query(statement);
      expect(await translated("dc_posts_locales", layout.row)).toEqual({
        en: null,
      });

      // The move a Single's or a field group's save runs, on the same state.
      const { moveValuesOfFieldsJoiningTranslation } = await import(
        "../runtime/move-joining-values"
      );
      await moveValuesOfFieldsJoiningTranslation(
        adapter() as unknown as Parameters<
          typeof moveValuesOfFieldsJoiningTranslation
        >[0],
        {
          slug: "posts",
          tableName: "dc_posts",
          builtBy: "collection",
          defaultLocale: "en",
          oldFields: [
            { name: "heading", type: "text", localized: true },
            { name: "subtitle", type: "text", localized: false },
          ],
          newFields: FIELDS as Parameters<
            typeof moveValuesOfFieldsJoiningTranslation
          >[1]["newFields"],
          wasLocalized: true,
          isLocalized: true,
          wasStatus: false,
          status: false,
          kind: "collection",
          transitionStore: await resolveTransitionStore(
            adapter() as unknown as Parameters<typeof resolveTransitionStore>[0]
          ),
        }
      );
      expect(await translated("dc_posts_locales", layout.row)).toEqual({
        en: null,
      });
      expect(await subtitleRead(layout.row, false)).toBeFalsy();

      // Once the main column is gone, the next start keeps no record of the copy.
      await query(`ALTER TABLE ${q("dc_posts")} DROP COLUMN ${q("subtitle")}`);
      await developmentStart(layout);
      const store = await resolveTransitionStore(
        adapter() as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      expect(
        await readI18nSeededFromMain(store, "collection", "posts")
      ).toEqual([]);
    });

    // The record of a start's copy belongs to the companion column that copy filled. Once a save
    // has finished the move, made the field shared again (its translations column dropped, its
    // main column back) and its shared value edited, a save that translates it again creates a
    // new translations column: that column holds no copy, so the move copies the main value the
    // author edited into it before the main column goes, as it does for any field joining
    // translation. Run without a restart, so nothing in between forgets the record.
    it("a collection: a field translated again after the move takes the shared value it was given", async () => {
      const layout = await seedCollection();
      expect(await developmentStart(layout)).toBe(true);
      const { planJoiningMovesForApply } = await import(
        "../migration/field-joins-translation"
      );
      const move = async () => {
        const planned = await planJoiningMovesForApply({
          desired: {
            collections: {
              posts: {
                slug: "posts",
                tableName: "dc_posts",
                fields: FIELDS as Parameters<
                  typeof planJoiningMovesForApply
                >[0]["desired"]["collections"][string]["fields"],
                localized: true,
                builderOwned: true,
              },
            },
            singles: {},
            components: {},
          },
          operations: [
            {
              type: "drop_column",
              tableName: "dc_posts",
              columnName: "subtitle",
            },
          ],
          db: adapter().getDrizzle(),
          dialect,
          defaultLocale: "en",
        });
        expect(planned.moved.map(m => m.fieldName)).toEqual(["subtitle"]);
        for (const statement of planned.statements) await query(statement);
      };

      // The move finished: the main column is dropped after its copy.
      await move();
      await query(`ALTER TABLE ${q("dc_posts")} DROP COLUMN ${q("subtitle")}`);
      expect(await translated("dc_posts_locales", layout.row)).toEqual({
        en: "Kept",
      });

      // Made shared again: the value goes back on the main row, the translations column goes,
      // and the author edits the shared value.
      const shared = getColumnDescriptor(
        { name: "subtitle", type: "text", localized: false } as Parameters<
          typeof getColumnDescriptor
        >[0],
        dialect,
        "collection"
      );
      if (!shared) throw new Error("subtitle has no column");
      await query(
        `ALTER TABLE ${q("dc_posts")} ADD COLUMN ${q("subtitle")} ${shared.dialectType}`
      );
      await query(
        `ALTER TABLE ${q("dc_posts_locales")} DROP COLUMN ${q("subtitle")}`
      );
      await query(
        `UPDATE ${q("dc_posts")} SET ${q("subtitle")} = 'Edited' WHERE ${q("id")} = '${layout.row}'`
      );

      // Translated again: the move creates the translations column and copies the edit into it
      // before the main column, which holds it, goes.
      await move();
      expect(await translated("dc_posts_locales", layout.row)).toEqual({
        en: "Edited",
      });
    });

    // The record of a start's copy retired, the field removed and its main column with it, the
    // translations column the removal left behind holding the field's OLD value, and the field
    // shared again with its value edited: translated once more, the move must give the edited
    // main value over what the column kept — the move is followed by the main column's drop, so
    // whatever the copy leaves is all there is. Only a column a copy record names keeps what the
    // translations table holds; the rest take the main value.
    it("a collection: a field shared again after removal takes the edited value its main column holds", async () => {
      const layout = await seedCollection();
      const transitionStore = await resolveTransitionStore(
        adapter() as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      expect(await developmentStart(layout)).toBe(true);

      // The field is removed: its main column goes with it, and the reconcile the removal's
      // reload runs retires the record of the copy, whose main column is gone. The translations
      // column stays, holding the old value.
      await query(`ALTER TABLE ${q(layout.main)} DROP COLUMN ${q("subtitle")}`);
      expect(
        await reconcileCompanionColumns(
          adapter() as unknown as Parameters<
            typeof reconcileCompanionColumns
          >[0],
          {
            builtBy: "collection",
            slug: "posts",
            tableName: layout.main,
            fields: [{ name: "heading", type: "text" }],
            dialect,
            status: false,
            defaultLocale: "en",
            kind: "collection",
            transitionStore,
          }
        )
      ).toBe(true);
      expect(
        await readI18nSeededFromMain(transitionStore, "collection", "posts")
      ).toEqual([]);
      expect(await columnsOf(`${layout.main}_locales`)).toContain("subtitle");

      // Shared again, the author edits the value on the main row.
      const shared = getColumnDescriptor(
        { name: "subtitle", type: "text", localized: false } as Parameters<
          typeof getColumnDescriptor
        >[0],
        dialect,
        "collection"
      );
      if (!shared) throw new Error("subtitle has no column");
      await query(
        `ALTER TABLE ${q(layout.main)} ADD COLUMN ${q("subtitle")} ${shared.dialectType}`
      );
      await query(
        `UPDATE ${q(layout.main)} SET ${q("subtitle")} = 'Edited' WHERE ${q("id")} = '${layout.row}'`
      );

      // Translated once more: the apply's move copies the edit into the kept translations
      // column, and the main column goes after it.
      const { planJoiningMovesForApply } = await import(
        "../migration/field-joins-translation"
      );
      const planned = await planJoiningMovesForApply({
        desired: {
          collections: {
            posts: {
              slug: "posts",
              tableName: layout.main,
              fields: FIELDS as Parameters<
                typeof planJoiningMovesForApply
              >[0]["desired"]["collections"][string]["fields"],
              localized: true,
              builderOwned: true,
            },
          },
          singles: {},
          components: {},
        },
        operations: [
          {
            type: "drop_column",
            tableName: layout.main,
            columnName: "subtitle",
          },
        ],
        db: adapter().getDrizzle(),
        dialect,
        defaultLocale: "en",
      });
      expect(planned.moved.map(m => m.fieldName)).toEqual(["subtitle"]);
      for (const statement of planned.statements) await query(statement);
      await query(`ALTER TABLE ${q(layout.main)} DROP COLUMN ${q("subtitle")}`);
      expect(await translated("dc_posts_locales", layout.row)).toEqual({
        en: "Edited",
      });
    });

    it("a collection: a development start finishes a copy a crash interrupted, and leaves a row that exists alone", async () => {
      const layout = await seedCollection();
      // Spanish has its own heading: a row that exists stays as it is, whatever the main column
      // holds.
      await query(
        `INSERT INTO ${q("dc_posts_locales")} (${q("_parent")}, ${q("_locale")}, ${q("heading")}) VALUES ('${layout.row}', 'es', 'Hola')`
      );
      // The crash, as the crashed run left it: the columns were recorded seed-pending before its
      // statements ran, the ADD landed, and the process died before the seed.
      const transitionStore = await resolveTransitionStore(
        adapter() as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      await recordI18nSeedPending(
        transitionStore,
        "collection",
        "posts",
        ["subtitle"],
        "en"
      );
      const shared = getColumnDescriptor(
        { name: "subtitle", type: "text", localized: false } as Parameters<
          typeof getColumnDescriptor
        >[0],
        dialect,
        "collection"
      );
      if (!shared) throw new Error("subtitle has no column");
      await query(
        `ALTER TABLE ${q("dc_posts_locales")} ADD COLUMN ${q("subtitle")} ${shared.dialectType}`
      );

      await developmentStart(layout);

      // English's value is copied; Spanish's row exists and is left as it is.
      expect(await translated(`${layout.main}_locales`, layout.row)).toEqual({
        en: "Kept",
        es: null,
      });
      // A start still drops nothing.
      expect(await onMain(layout)).toBe("Kept");
      // The seed the record owed was given, and the record says so.
      expect(
        await readI18nSeedPending(transitionStore, "collection", "posts")
      ).toBeUndefined();
    });

    // The copy ran and only the clearing of its record was cut short. The record then says the
    // companion's values are in place — so a later deliberate `null` save is a write to keep,
    // not an unfilled copy to re-run: re-issuing the seed over it would copy main's stale value
    // back over what the author cleared.
    it("a collection: a later deliberate null survives a record that only waits to be cleared", async () => {
      const layout = await seedCollection();
      // The copy ran; the record it left behind says so.
      await developmentStart(layout);
      const transitionStore = await resolveTransitionStore(
        adapter() as unknown as Parameters<typeof resolveTransitionStore>[0]
      );
      await recordI18nSeedPending(
        transitionStore,
        "collection",
        "posts",
        ["subtitle"],
        "en"
      );
      await markI18nSeedPendingSeeded(transitionStore, "collection", "posts");
      // The author clears the field, after the copy.
      await query(
        `UPDATE ${q("dc_posts_locales")} SET ${q("subtitle")} = NULL WHERE ${q("_parent")} = '${layout.row}' AND ${q("_locale")} = 'en'`
      );

      await developmentStart(layout);

      // The null was written, not owed: it survives, and the record is gone.
      expect(await translated(`${layout.main}_locales`, layout.row)).toEqual({
        en: null,
      });
      expect(
        await readI18nSeedPending(transitionStore, "collection", "posts")
      ).toBeUndefined();
    });

    it("a column added to an existing translations table never overwrites a translation already there", async () => {
      const layout = await seedCollection();
      // Spanish has its own heading; English's heading is in its row too.
      await query(
        `INSERT INTO ${q("dc_posts_locales")} (${q("_parent")}, ${q("_locale")}, ${q("heading")}) VALUES ('${layout.row}', 'es', 'Hola')`
      );

      await developmentStart(layout);

      // The added column takes the main value for English alone; every translation already
      // written stays as it was.
      const rows = await query<{
        locale: string;
        heading: unknown;
        subtitle: unknown;
      }>(
        `SELECT ${q("_locale")} AS locale, ${q("heading")} AS heading, ${q("subtitle")} AS subtitle FROM ${q("dc_posts_locales")} WHERE ${q("_parent")} = '${layout.row}' ORDER BY ${q("_locale")}`
      );
      expect(rows).toEqual([
        { locale: "en", heading: "Hello", subtitle: "Kept" },
        { locale: "es", heading: "Hola", subtitle: null },
      ]);

      // The seed again, once English's translation has been written: it is kept.
      await query(
        `UPDATE ${q("dc_posts_locales")} SET ${q("subtitle")} = 'Written' WHERE ${q("_parent")} = '${layout.row}' AND ${q("_locale")} = 'en'`
      );
      for (const statement of buildOverlaySeedStatements(
        {
          dialect,
          mainTable: "dc_posts",
          companionTable: "dc_posts_locales",
          defaultLocale: "en",
        },
        ["subtitle"]
      )) {
        await query(statement);
      }
      expect(await translated("dc_posts_locales", layout.row)).toEqual({
        en: "Written",
        es: null,
      });
    });
  }
);
