/**
 * `nextly migrate:create` and `nextly migrate` on a site translated before the fix keep the value a
 * translated field inside a group with no name holds, on every dialect, for a collection and a
 * field group.
 *
 * The earlier release stored that field's one value on the main row and gave it no column in the
 * translations table, and its snapshots record the tables so. The fix gives the field a
 * translations column and no main column. Upgrading changes none of the entity's fields, so the
 * value is moved by the layout the history records: the main column there, the translations table
 * without it. Each case builds that layout by hand, in the database and in every snapshot (no
 * applied file's checksum moves), then runs `migrate:create` with the config unchanged and
 * `migrate`. The value has to become the default language's before the main column is dropped.
 *
 * Each case runs on a database of its own, as `field-joins-migration` explains.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { createMySqlAdapter } from "@nextlyhq/adapter-mysql";
import { createPostgresAdapter } from "@nextlyhq/adapter-postgres";
import { createSqliteAdapter } from "@nextlyhq/adapter-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createScratchDatabase,
  type ScratchDatabase,
} from "../../../../__tests__/helpers/fresh-database";
import { runFileMigrations } from "../../../../cli/commands/migrate";
import { createLogger } from "../../../../cli/utils/logger";
import { installRegistryResolver } from "../../../../cli/utils/registry-resolver";
import { loadDialectTables } from "../../../../database/dialect-tables";
import { forgetFieldGroupStorageNames } from "../../../field-groups/storage/resolve-storage-names";
import { resolveTransitionStore } from "../transition-recorder";
import { recordI18nSeededFromMain } from "../transition-state";
import { reconcileCore } from "../../../schema/migrate/core-reconcile";
import {
  buildDesiredSnapshotFromConfig,
  generateMigration,
  type MinimalConfigEntity,
} from "../../../schema/migrate-create/generate";
import { introspectLiveSnapshot } from "../../../schema/pipeline/diff/introspect-live";
import type { ColumnSpec } from "../../../schema/pipeline/diff/types";
import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";

// As every installation stores translations: per language (`storage-layout`).
perLanguageStorageSuite();

interface TestAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  executeQuery<T = unknown>(sql: string): Promise<T[]>;
  getDrizzle<T = unknown>(): T;
}

const DIALECTS: {
  dialect: SupportedDialect;
  url: string | null;
  make: (url: string) => TestAdapter;
}[] = [
  {
    dialect: "postgresql",
    url: process.env.TEST_POSTGRES_URL ?? null,
    make: url => createPostgresAdapter({ url }) as unknown as TestAdapter,
  },
  {
    dialect: "mysql",
    url: process.env.TEST_MYSQL_URL ?? null,
    make: url => createMySqlAdapter({ url }) as unknown as TestAdapter,
  },
  {
    dialect: "sqlite",
    url: "memory",
    make: () => createSqliteAdapter({ memory: true }) as unknown as TestAdapter,
  },
];

const quiet = createLogger({ quiet: true });

// A server database boots and migrates slower than SQLite, the more so beside other runs.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

/** The entity's own translated field, and one inside a group with no name. */
const FIELDS = [
  { name: "headline", type: "text" },
  { type: "group", fields: [{ name: "subtitle", type: "text" }] },
] as unknown as MinimalConfigEntity["fields"];

for (const entry of DIALECTS) {
  const suite = entry.url === null ? describe.skip : describe;

  suite(
    `a translated field inside a group with no name, migrated on a site translated before the fix (${entry.dialect})`,
    () => {
      const { dialect } = entry;
      const q = (name: string) =>
        dialect === "mysql" ? `\`${name}\`` : `"${name}"`;

      let adapter: TestAdapter;
      let scratch: ScratchDatabase | null = null;
      let migrationsDir: string;
      let tag: string;
      let created = 0;

      beforeEach(async () => {
        tag = randomBytes(4).toString("hex");
        created = 0;
        scratch =
          dialect === "sqlite"
            ? null
            : await createScratchDatabase(dialect, "unnamed_group");
        adapter = entry.make(scratch?.url ?? entry.url ?? "");
        await adapter.connect();
        await loadDialectTables(dialect);
        installRegistryResolver(adapter as unknown as DrizzleAdapter);
        await reconcileCore({
          db: adapter.getDrizzle(),
          dialect,
          logger: { info: () => {}, warn: () => {} },
        });
        // A new site keeps its field groups under the current names, which the files
        // `migrate:create` writes are on.
        const [legacy] = await adapter.executeQuery<{ n: number | string }>(
          dialect === "sqlite"
            ? "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'dynamic_components'"
            : dialect === "mysql"
              ? "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dynamic_components'"
              : "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'dynamic_components'"
        );
        if (Number(legacy?.n) > 0) {
          await adapter.executeQuery(
            dialect === "mysql"
              ? "RENAME TABLE `dynamic_components` TO `dynamic_field_groups`"
              : `ALTER TABLE "dynamic_components" RENAME TO "dynamic_field_groups"`
          );
        }
        forgetFieldGroupStorageNames();
        migrationsDir = await mkdtemp(join(tmpdir(), "nextly-unnamed-group-"));
      });

      afterEach(async () => {
        try {
          await adapter.disconnect();
        } finally {
          await scratch?.drop();
          scratch = null;
          await rm(migrationsDir, { recursive: true, force: true });
        }
      });

      async function migrateCreate(
        kind: "collection" | "fieldGroup",
        entity: MinimalConfigEntity,
        opts: { autoAcceptRenames?: boolean } = {}
      ): Promise<void> {
        created += 1;
        await generateMigration({
          name: `unnamed_${tag}_${created}`,
          dialect,
          migrationsDir,
          defaultLocale: "en",
          collections: kind === "collection" ? [entity] : [],
          singles: [],
          components: kind === "fieldGroup" ? [entity] : [],
          nonInteractive: true,
          autoAcceptRenames: opts.autoAcceptRenames,
          now: new Date(Date.UTC(2026, 11, 16, 10, created)),
        });
      }

      function migrate(): Promise<number> {
        return runFileMigrations({
          adapter: adapter as never,
          db: adapter.getDrizzle(),
          dialect,
          migrationsDir,
          logger: quiet,
        });
      }

      async function live(tables: string[]) {
        return introspectLiveSnapshot(adapter.getDrizzle(), dialect, tables);
      }

      /** A filler value for a required column with no default: `0` for a number, its name for text. */
      const filler = (column: ColumnSpec): string =>
        /int|num|dec|real|float|double|bool/i.test(column.type)
          ? "0"
          : `'${column.name}'`;

      /** A row of `table` with `values`, every other required column given a value of its type. */
      async function insert(
        table: string,
        values: Record<string, string>
      ): Promise<void> {
        const [spec] = (await live([table])).tables;
        const row: Record<string, string> = { ...values };
        for (const column of spec?.columns ?? []) {
          if (column.name in row) continue;
          if (column.nullable !== false) continue;
          if ((column as { default?: unknown }).default != null) continue;
          row[column.name] = filler(column);
        }
        const names = Object.keys(row);
        await adapter.executeQuery(
          `INSERT INTO ${q(table)} (${names.map(q).join(", ")}) VALUES (${names.map(n => row[n]).join(", ")})`
        );
      }

      /**
       * The layout the earlier release left, in the database and in every snapshot: `subtitle`'s
       * value on the main row, no `subtitle` in the translations table.
       */
      async function asBeforeTheFix(
        kind: "collection" | "fieldGroup",
        entity: MinimalConfigEntity
      ): Promise<void> {
        const main = entity.tableName;
        // The column as the earlier release recorded and created it: the config's own snapshot
        // of the entity with `subtitle` shared, which is what a field outside the companion had.
        const asShared = {
          ...entity,
          fields: [
            { name: "headline", type: "text" },
            { name: "subtitle", type: "text", localized: false },
          ] as unknown as MinimalConfigEntity["fields"],
        };
        const shared = buildDesiredSnapshotFromConfig(
          kind === "collection" ? [asShared] : [],
          [],
          kind === "fieldGroup" ? [asShared] : [],
          dialect
        )
          .tables.find(t => t.name === main)
          ?.columns.find(c => c.name === "subtitle");
        if (!shared) throw new Error("subtitle has no column");
        const companion = `${main}_locales`;
        await adapter.executeQuery(
          `ALTER TABLE ${q(main)} ADD COLUMN ${q("subtitle")} ${shared.type}`
        );
        await adapter.executeQuery(
          `ALTER TABLE ${q(companion)} DROP COLUMN ${q("subtitle")}`
        );
        const columns = new Map<string, ColumnSpec[]>(
          (await live([main, companion])).tables.map(t => [t.name, t.columns])
        );
        const meta = join(migrationsDir, "meta");
        for (const file of (await readdir(meta)).filter(f =>
          f.endsWith(".snapshot.json")
        )) {
          const path = join(meta, file);
          const parsed = JSON.parse(await readFile(path, "utf-8")) as {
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
            // Only `subtitle` moves: every other column keeps what the snapshot recorded.
            const shape = new Map(now.map(c => [c.name, c]));
            table.columns = [
              ...table.columns.filter(
                c => c.name !== "subtitle" && shape.has(c.name)
              ),
              ...(table.name === main ? [shared] : []),
            ];
            if (table.localizedColumns) {
              table.localizedColumns = table.localizedColumns.filter(
                c => c !== "subtitle"
              );
            }
          }
          await writeFile(path, JSON.stringify(parsed, null, 2));
        }
      }

      async function subtitles(
        companion: string,
        parent: string
      ): Promise<{ locale: string; subtitle: unknown }[]> {
        return adapter.executeQuery(
          `SELECT ${q("_locale")} AS locale, ${q("subtitle")} AS subtitle FROM ${q(companion)} WHERE ${q("_parent")} = '${parent}' ORDER BY ${q("_locale")}`
        );
      }

      for (const kind of ["collection", "fieldGroup"] as const) {
        it(`moves the value into English's row before dropping the main column (${kind})`, async () => {
          const fieldGroup = kind === "fieldGroup";
          const main = fieldGroup ? `fg_parts${tag}` : `dc_docs${tag}`;
          const entity: MinimalConfigEntity = {
            slug: fieldGroup ? `parts${tag}` : `docs${tag}`,
            tableName: main,
            localized: true,
            fields: FIELDS,
          };
          const companion = `${main}_locales`;

          await migrateCreate(kind, entity);
          await migrate();
          await asBeforeTheFix(kind, entity);
          await insert(
            main,
            fieldGroup
              ? { id: "'r1'", subtitle: "'Kept'" }
              : { id: "'e1'", subtitle: "'Kept'" }
          );
          const parent = fieldGroup ? "r1" : "e1";
          await adapter.executeQuery(
            `INSERT INTO ${q(companion)} (${q("_parent")}, ${q("_locale")}, ${q("headline")}) VALUES ('${parent}', 'en', 'Head'), ('${parent}', 'es', 'Cabeza')`
          );

          // The config is unchanged: only the layout says the value has to move.
          await migrateCreate(kind, entity);
          await migrate();

          const [mainAfter] = (await live([main])).tables;
          expect(mainAfter?.columns.map(c => c.name)).not.toContain("subtitle");
          // English takes the value; Spanish, which never had one, is given none.
          expect(await subtitles(companion, parent)).toEqual([
            { locale: "en", subtitle: "Kept" },
            { locale: "es", subtitle: null },
          ]);
        });
      }

      it("brings English's value back to the main row when the field leaves translation", async () => {
        const main = `dc_docs${tag}`;
        const companion = `${main}_locales`;
        const entity: MinimalConfigEntity = {
          slug: `docs${tag}`,
          tableName: main,
          localized: true,
          fields: FIELDS,
        };
        await migrateCreate("collection", entity);
        await migrate();
        await insert(main, { id: "'e1'" });
        await adapter.executeQuery(
          `INSERT INTO ${q(companion)} (${q("_parent")}, ${q("_locale")}, ${q("headline")}, ${q("subtitle")}) VALUES ('e1', 'en', 'Head', 'Sub'), ('e1', 'es', 'Cabeza', 'Subtítulo')`
        );

        // The field inside the group with no name is made shared; the collection stays translated.
        await migrateCreate("collection", {
          ...entity,
          fields: [
            { name: "headline", type: "text" },
            {
              type: "group",
              fields: [{ name: "subtitle", type: "text", localized: false }],
            },
          ] as unknown as MinimalConfigEntity["fields"],
        });
        await migrate();

        const [row] = await adapter.executeQuery<{ subtitle: unknown }>(
          `SELECT ${q("subtitle")} AS subtitle FROM ${q(main)} WHERE ${q("id")} = 'e1'`
        );
        expect(row?.subtitle).toBe("Sub");
      });

      // A start added the field's translations column without a file — the unattended reconcile
      // runs ahead of any migration — copied the default language's value into it and recorded
      // the copy. The author cleared that value, and then the field's `joins` file, written from
      // snapshots that never saw the column, applies: its ADD names a column that is already
      // there, and its copy carries the main value the column's cleared cell must not take back.
      // The file runs without the ADD of a column the table holds and without the copy of one a
      // record names, the main file drops the main column behind it, and the cleared value stays
      // cleared.
      it("applies the joins file over a column the start added without a file, keeping a value cleared since", async () => {
        const main = `dc_docs${tag}`;
        const companion = `${main}_locales`;
        const slug = `docs${tag}`;
        const entity: MinimalConfigEntity = {
          slug,
          tableName: main,
          localized: true,
          fields: [
            { name: "headline", type: "text" },
            {
              type: "group",
              fields: [{ name: "subtitle", type: "text", localized: false }],
            },
          ] as unknown as MinimalConfigEntity["fields"],
        };
        await migrateCreate("collection", entity);
        await migrate();
        await insert(main, { id: "'e1'", subtitle: "'Kept'" });
        await adapter.executeQuery(
          `INSERT INTO ${q(companion)} (${q("_parent")}, ${q("_locale")}, ${q("headline")}) VALUES ('e1', 'en', 'Head')`
        );

        // The start's work, as a stopped-then-finished run leaves it: the column added, the
        // default language's value copied in, the copy recorded. The author clears it.
        await adapter.executeQuery(
          `ALTER TABLE ${q(companion)} ADD COLUMN ${q("subtitle")} text`
        );
        await adapter.executeQuery(
          `UPDATE ${q(companion)} SET ${q("subtitle")} = 'Kept' WHERE ${q("_parent")} = 'e1' AND ${q("_locale")} = 'en'`
        );
        const store = await resolveTransitionStore(
          adapter as unknown as Parameters<typeof resolveTransitionStore>[0]
        );
        await recordI18nSeededFromMain(store, "collection", slug, ["subtitle"]);
        await adapter.executeQuery(
          `UPDATE ${q(companion)} SET ${q("subtitle")} = NULL WHERE ${q("_parent")} = 'e1' AND ${q("_locale")} = 'en'`
        );

        // The field becomes translated: the snapshots record it shared on main, so the change
        // writes the `joins` file, whose UP adds the column and copies the main value, ahead of
        // the main file that drops the column.
        await migrateCreate("collection", {
          ...entity,
          fields: FIELDS,
        });
        await expect(migrate()).resolves.toBeGreaterThan(0);

        // The file ran over the column that was already there, the cleared value stayed
        // cleared, and the main column is gone.
        const rows = await adapter.executeQuery<{
          locale: string;
          subtitle: unknown;
        }>(
          `SELECT ${q("_locale")} AS locale, ${q("subtitle")} AS subtitle FROM ${q(companion)} WHERE ${q("_parent")} = 'e1' ORDER BY ${q("_locale")}`
        );
        expect(rows).toEqual([{ locale: "en", subtitle: null }]);
        const [mainAfter] = (await live([main])).tables;
        expect(mainAfter?.columns.map(c => c.name)).not.toContain("subtitle");
      });

      // A record outlives the column it names: an earlier move copied the value in and recorded
      // it, then the field went back to shared and its column left the translations table. The
      // record alone says nothing of what the table holds, so the `joins` file that makes the
      // field translated again copies the main value into the column it adds, before the main
      // file drops the main column.
      it("copies the main value into a column the joins file adds anew, though a record of an earlier copy survives", async () => {
        const main = `dc_docs${tag}`;
        const companion = `${main}_locales`;
        const slug = `docs${tag}`;
        const entity: MinimalConfigEntity = {
          slug,
          tableName: main,
          localized: true,
          fields: [
            { name: "headline", type: "text" },
            {
              type: "group",
              fields: [{ name: "subtitle", type: "text", localized: false }],
            },
          ] as unknown as MinimalConfigEntity["fields"],
        };
        await migrateCreate("collection", entity);
        await migrate();
        await insert(main, { id: "'e1'", subtitle: "'Edited'" });
        await adapter.executeQuery(
          `INSERT INTO ${q(companion)} (${q("_parent")}, ${q("_locale")}, ${q("headline")}) VALUES ('e1', 'en', 'Head')`
        );

        // The earlier copy's record, its column gone with the move back to shared.
        const store = await resolveTransitionStore(
          adapter as unknown as Parameters<typeof resolveTransitionStore>[0]
        );
        await recordI18nSeededFromMain(store, "collection", slug, ["subtitle"]);
        const [before] = (await live([companion])).tables;
        expect(before?.columns.map(c => c.name)).not.toContain("subtitle");

        await migrateCreate("collection", { ...entity, fields: FIELDS });
        await expect(migrate()).resolves.toBeGreaterThan(0);

        // The main value is English's now, and the main column is gone.
        const rows = await adapter.executeQuery<{
          locale: string;
          subtitle: unknown;
        }>(
          `SELECT ${q("_locale")} AS locale, ${q("subtitle")} AS subtitle FROM ${q(companion)} WHERE ${q("_parent")} = 'e1' ORDER BY ${q("_locale")}`
        );
        expect(rows).toEqual([{ locale: "en", subtitle: "Edited" }]);
        const [mainAfter] = (await live([main])).tables;
        expect(mainAfter?.columns.map(c => c.name)).not.toContain("subtitle");
      });

      it("renames the child's translations column instead of adding one anew", async () => {
        const main = `dc_docs${tag}`;
        const companion = `${main}_locales`;
        const entity: MinimalConfigEntity = {
          slug: `docs${tag}`,
          tableName: main,
          localized: true,
          fields: FIELDS,
        };
        await migrateCreate("collection", entity);
        await migrate();
        await insert(main, { id: "'e1'" });
        await insert(companion, {
          _parent: "'e1'",
          _locale: "'en'",
          headline: "'Head'",
          subtitle: "'Kept'",
        });
        await insert(companion, {
          _parent: "'e1'",
          _locale: "'es'",
          headline: "'Cabeza'",
          subtitle: "'Subtítulo'",
        });

        // The child inside the group with no name is renamed; the collection stays translated.
        // The rename is answered the way `migrate:create --accept-renames` answers it.
        await migrateCreate(
          "collection",
          {
            ...entity,
            fields: [
              { name: "headline", type: "text" },
              { type: "group", fields: [{ name: "tagline", type: "text" }] },
            ] as unknown as MinimalConfigEntity["fields"],
          },
          { autoAcceptRenames: true }
        );
        await migrate();

        // A rename, not an add: the column carries the old name's values under the new one, and
        // no column of the old name is left behind.
        const [table] = (await live([companion])).tables;
        expect(table?.columns.map(c => c.name)).toContain("tagline");
        expect(table?.columns.map(c => c.name)).not.toContain("subtitle");
        const rows = await adapter.executeQuery<{
          locale: string;
          tagline: unknown;
        }>(
          `SELECT ${q("_locale")} AS locale, ${q("tagline")} AS tagline FROM ${q(companion)} WHERE ${q("_parent")} = 'e1' ORDER BY ${q("_locale")}`
        );
        expect(rows).toEqual([
          { locale: "en", tagline: "Kept" },
          { locale: "es", tagline: "Subtítulo" },
        ]);
      });
    }
  );
}
