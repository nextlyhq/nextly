// F11 PR 3: snapshot-io tests.

import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { modeBitsDenyReads } from "../../../../__tests__/helpers/unreadable-files";
import {
  computeMigrationHash,
  EMPTY_SNAPSHOT,
  loadLatestSnapshot,
  newestSnapshotName,
  parseSnapshotFile,
  SnapshotFileError,
  snapshotFieldGroupNaming,
  snapshotFileNaming,
  snapshotPathOf,
  verifyMigrationHash,
  writeSnapshot,
  type SnapshotFile,
} from "../snapshot-io";

describe("snapshot-io", () => {
  let metaDir: string;

  beforeEach(async () => {
    // A migration folder's `meta/`, so a migration file has a folder of the
    // test's own to sit in beside it.
    metaDir = join(
      await mkdtemp(join(tmpdir(), "nextly-snapshot-test-")),
      "meta"
    );
    await mkdir(metaDir);
  });

  afterEach(async () => {
    // Cleanup is best-effort; vitest's tmpdir is auto-cleaned by the OS.
  });

  describe("snapshotPathOf", () => {
    it("is where writeSnapshot writes a migration's snapshot", async () => {
      // A dry run names the snapshot by this path without writing it, so the
      // writer must put it nowhere else.
      const written = await writeSnapshot(
        metaDir,
        "20260101000000_init",
        EMPTY_SNAPSHOT,
        "-- UP\n"
      );
      expect(written).toBe(snapshotPathOf(metaDir, "20260101000000_init"));
    });
  });

  describe("loadLatestSnapshot", () => {
    it("returns null when meta directory doesn't exist", async () => {
      const result = await loadLatestSnapshot(join(metaDir, "does-not-exist"));
      expect(result).toBeNull();
    });

    it("returns null when meta directory is empty", async () => {
      const result = await loadLatestSnapshot(metaDir);
      expect(result).toBeNull();
    });

    it("ignores non-snapshot files", async () => {
      await writeFile(join(metaDir, "README.md"), "ignore me", "utf-8");
      const result = await loadLatestSnapshot(metaDir);
      expect(result).toBeNull();
    });

    it("returns the alphabetically last snapshot file", async () => {
      const fileA: SnapshotFile = {
        version: 1,
        migrationHash: "a".repeat(64),
        snapshot: { tables: [{ name: "dc_a", columns: [] }] },
      };
      const fileB: SnapshotFile = {
        version: 1,
        migrationHash: "b".repeat(64),
        snapshot: { tables: [{ name: "dc_b", columns: [] }] },
      };
      await writeFile(
        join(metaDir, "20260101_120000_001_first.snapshot.json"),
        JSON.stringify(fileA),
        "utf-8"
      );
      await writeFile(
        join(metaDir, "20260102_120000_001_second.snapshot.json"),
        JSON.stringify(fileB),
        "utf-8"
      );
      // Each beside its migration file, as a written migration leaves them.
      for (const base of [
        "20260101_120000_001_first",
        "20260102_120000_001_second",
      ]) {
        await writeFile(join(metaDir, "..", `${base}.sql`), "", "utf-8");
      }
      const result = await loadLatestSnapshot(metaDir);
      expect(result).not.toBeNull();
      expect(result!.filename).toBe("20260102_120000_001_second.snapshot.json");
      expect(result!.data.snapshot.tables[0].name).toBe("dc_b");
    });

    it("passes over a snapshot whose migration file was never written", async () => {
      // As a writer stopped between its two files leaves the folder: the
      // snapshot is there, and the migration it describes is not.
      const file = (table: string): SnapshotFile => ({
        version: 1,
        migrationHash: "a".repeat(64),
        snapshot: { tables: [{ name: table, columns: [] }] },
      });
      await writeFile(
        join(metaDir, "20260101_120000_001_first.snapshot.json"),
        JSON.stringify(file("dc_a")),
        "utf-8"
      );
      await writeFile(
        join(metaDir, "..", "20260101_120000_001_first.sql"),
        "",
        "utf-8"
      );
      await writeFile(
        join(metaDir, "20260102_120000_001_unwritten.snapshot.json"),
        JSON.stringify(file("dc_b")),
        "utf-8"
      );

      expect(await newestSnapshotName(metaDir)).toBe(
        "20260101_120000_001_first.snapshot.json"
      );
      const result = await loadLatestSnapshot(metaDir);
      expect(result!.data.snapshot.tables[0].name).toBe("dc_a");

      // Alone in the folder, it is no snapshot to start from at all.
      await rm(join(metaDir, "..", "20260101_120000_001_first.sql"));
      expect(await loadLatestSnapshot(metaDir)).toBeNull();
    });

    it("counts a snapshot whose migration is written for one dialect", async () => {
      await writeFile(
        join(metaDir, "0001_000000_schema.snapshot.json"),
        JSON.stringify({
          version: 1,
          migrationHash: "a".repeat(64),
          snapshot: { tables: [{ name: "dc_a", columns: [] }] },
        } satisfies SnapshotFile),
        "utf-8"
      );
      await writeFile(
        join(metaDir, "..", "0001_000000_schema.mysql.sql"),
        "",
        "utf-8"
      );

      expect(await newestSnapshotName(metaDir)).toBe(
        "0001_000000_schema.snapshot.json"
      );
    });
  });

  describe("writeSnapshot", () => {
    it("writes a deterministic envelope with version + migrationHash + snapshot", async () => {
      const snapshot = {
        tables: [
          {
            name: "dc_posts",
            columns: [
              { name: "id", type: "uuid", nullable: false },
              { name: "title", type: "text", nullable: false },
            ],
          },
        ],
      };
      const sqlContent = "CREATE TABLE dc_posts (id uuid PRIMARY KEY);";
      const path = await writeSnapshot(
        metaDir,
        "20260429_154500_001_create_posts",
        snapshot,
        sqlContent
      );
      const raw = await readFile(path, "utf-8");
      const parsed = JSON.parse(raw) as SnapshotFile;
      expect(parsed.version).toBe(1);
      expect(parsed.migrationHash).toMatch(/^[a-f0-9]{64}$/);
      expect(parsed.migrationHash).toBe(computeMigrationHash(sqlContent));
      expect(parsed.snapshot.tables[0].name).toBe("dc_posts");
    });

    // A history on the legacy field-group names is written exactly as before the record existed.
    it("writes a legacy snapshot byte for byte as before the field-group naming record", async () => {
      const snapshot = {
        tables: [
          {
            name: "comp_card",
            columns: [
              { name: "_component_type", type: "text", nullable: true },
            ],
          },
        ],
      };
      const sql = "SELECT 1;";
      const unnamed = await readFile(
        await writeSnapshot(metaDir, "20260101_000000_000_a", snapshot, sql),
        "utf-8"
      );
      const named = await readFile(
        await writeSnapshot(
          metaDir,
          "20260101_000000_000_b",
          snapshot,
          sql,
          {},
          undefined,
          undefined,
          undefined,
          "legacy"
        ),
        "utf-8"
      );
      expect(named).toBe(unnamed);
      const parsed = JSON.parse(named) as Record<string, unknown>;
      expect(parsed.version).toBe(1);
      expect(parsed).not.toHaveProperty("fieldGroupStorage");
      expect(snapshotFieldGroupNaming(parseSnapshotFile(named, "a"))).toBe(
        "legacy"
      );
    });

    // An older CLI refuses any version but 1 ("upgrade your CLI"), so it stops at a history on the
    // current names instead of planning to drop each fg_ table and create its comp_ twin.
    it("writes a snapshot on the current field-group names as version 2, which an older CLI refuses", async () => {
      const raw = await readFile(
        await writeSnapshot(
          metaDir,
          "20260101_000000_000_c",
          { tables: [] },
          "SELECT 1;",
          {},
          undefined,
          undefined,
          undefined,
          "current"
        ),
        "utf-8"
      );
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      expect(parsed.version).toBe(2);
      expect(parsed.fieldGroupStorage).toBe("current");
      expect(snapshotFieldGroupNaming(parseSnapshotFile(raw, "c"))).toBe(
        "current"
      );
    });

    // A release before the record could write the current names into a version 1 snapshot after
    // the site's storage moved. Only a moved database's field-group tables hold the current type
    // column, so such a snapshot is on the current names, and is read so.
    it("reads an unmarked snapshot whose field-group tables hold the current type column as current", () => {
      expect(
        snapshotFieldGroupNaming({
          migration: "20261101_120000_000_add_banner",
          snapshot: {
            tables: [
              {
                name: "fg_banner",
                columns: [
                  { name: "_parent_id", type: "text", nullable: false },
                  { name: "_parent_table", type: "text", nullable: false },
                  { name: "_parent_field", type: "text", nullable: false },
                  { name: "_order", type: "integer", nullable: false },
                  { name: "_field_group_type", type: "text", nullable: true },
                ],
              },
            ],
          } as never,
        })
      ).toBe("current");
    });

    // Storage moved before any group existed, then an earlier release made the first one: its
    // table is the slug's current name, still on the legacy type column. The snapshot's own record
    // of the group says the name is its slug's, so the snapshot is on the current names.
    it("reads an unmarked snapshot holding a recorded group's fg_ table as current, whatever its type column", () => {
      const snapshot = {
        tables: [
          {
            name: "fg_banner",
            columns: [
              { name: "_parent_id", type: "text", nullable: false },
              { name: "_parent_table", type: "text", nullable: false },
              { name: "_parent_field", type: "text", nullable: false },
              { name: "_order", type: "integer", nullable: false },
              { name: "_component_type", type: "text", nullable: true },
            ],
          },
        ],
      } as never;
      const recorded = (settings: Record<string, unknown>) => ({
        collections: {},
        singles: {},
        fieldGroups: {
          banner: { source: "builder" as const, settings: settings as never },
        },
      });

      expect(
        snapshotFieldGroupNaming({
          snapshot,
          entities: recorded({ fields: [] }),
        })
      ).toBe("current");
      // A table its author named fg_banner says nothing about the names.
      expect(
        snapshotFieldGroupNaming({
          snapshot,
          entities: recorded({ fields: [], dbName: "fg_banner" }),
        })
      ).toBe("legacy");
    });

    // A template's older-format file records no tables: it says outright, and one from before it
    // could is legacy. A word it does not know is refused, not taken for either.
    it("reads a template's older-format file by its own word", () => {
      const file = (fieldGroupStorage?: unknown) =>
        JSON.stringify({
          version: 1,
          collections: [],
          singles: [],
          ...(fieldGroupStorage === undefined ? {} : { fieldGroupStorage }),
        });
      expect(snapshotFileNaming(file(), "t.snapshot.json")).toBe("legacy");
      expect(snapshotFileNaming(file("current"), "t.snapshot.json")).toBe(
        "current"
      );
      expect(() =>
        snapshotFileNaming(file("newest"), "t.snapshot.json")
      ).toThrow(/t\.snapshot\.json is invalid: expected fieldGroupStorage/);
    });

    // What `migrate:create` starts from in a template's project: the same word, as any snapshot's.
    it.each([
      ["current", { version: 2, fieldGroupStorage: "current" }],
      [undefined, { version: 1 }],
    ] as const)(
      "starts a template's first migration on the names its file says (%s)",
      async (said, expected) => {
        const root = await mkdtemp(join(tmpdir(), "nextly-template-"));
        const metaDir = join(root, "meta");
        await mkdir(metaDir, { recursive: true });
        await writeFile(join(root, "0001_blog.sql"), "SELECT 1;");
        await writeFile(
          join(metaDir, "0001_blog.snapshot.json"),
          JSON.stringify({
            version: 1,
            collections: [],
            singles: [],
            ...(said === undefined ? {} : { fieldGroupStorage: said }),
          })
        );
        const latest = await loadLatestSnapshot(metaDir, () => ({
          tables: [],
        }));
        expect(latest?.template).toBe(true);
        expect(latest?.data).toMatchObject(expected);
        expect(latest?.data.fieldGroupStorage).toBe(said);
      }
    );

    // A slug-derived legacy table beside them cannot be on the same names: no reading of the
    // snapshot plans against the tables the database holds, so it is refused.
    it("refuses an unmarked snapshot that holds field groups under both namings", () => {
      let thrown: unknown;
      try {
        snapshotFieldGroupNaming({
          migration: "20261101_120000_000_add_banner",
          snapshot: {
            tables: [
              {
                name: "fg_banner",
                columns: [
                  { name: "_parent_id", type: "text", nullable: false },
                  { name: "_parent_table", type: "text", nullable: false },
                  { name: "_parent_field", type: "text", nullable: false },
                  { name: "_order", type: "integer", nullable: false },
                  { name: "_field_group_type", type: "text", nullable: true },
                ],
              },
              {
                name: "comp_card",
                columns: [
                  { name: "_parent_id", type: "text", nullable: false },
                  { name: "_parent_table", type: "text", nullable: false },
                  { name: "_parent_field", type: "text", nullable: false },
                  { name: "_order", type: "integer", nullable: false },
                  { name: "_component_type", type: "text", nullable: true },
                ],
              },
            ],
          } as never,
        });
      } catch (error) {
        thrown = error;
      }
      expect((thrown as { logContext?: unknown }).logContext).toMatchObject({
        reason: "field-group-history-names-unrecorded",
        migration: "20261101_120000_000_add_banner",
        current: ["fg_banner"],
        legacy: ["comp_card"],
      });
    });

    // Only a field group's table says which names the history is on: a collection's own column
    // that happens to be spelled `_field_group_type` says nothing about them.
    it("reads an unmarked snapshot as legacy when only a non-field-group table has that column", () => {
      expect(
        snapshotFieldGroupNaming({
          snapshot: {
            tables: [
              {
                name: "dc_posts",
                columns: [
                  { name: "id", type: "text", nullable: false },
                  { name: "_field_group_type", type: "text", nullable: true },
                ],
              },
            ],
          } as never,
        })
      ).toBe("legacy");
    });

    // Every declared permission, by owner, travels in the snapshot so it alone says what they were;
    // a snapshot written without the record keeps no key, which a reader takes as saying nothing.
    it("writes the permission record it is given, and none when given none", async () => {
      const permissions = {
        app: {},
        plugins: {
          "@nextlyhq/plugin-form-builder": {
            "export-submissions": {
              action: "export",
              resource: "submissions",
              name: "Export submissions",
              description: null,
              group: "Forms",
              danger: false,
            },
          },
        },
        collections: {},
        singles: {},
      };
      const withRecord = await writeSnapshot(
        metaDir,
        "20260429_154500_001_with",
        { tables: [] },
        "SELECT 1;",
        {},
        undefined,
        permissions
      );
      expect(
        parseSnapshotFile(await readFile(withRecord, "utf-8"), "x").permissions
      ).toEqual(permissions);
      const without = await writeSnapshot(
        metaDir,
        "20260429_154500_002_without",
        { tables: [] },
        "SELECT 1;"
      );
      expect(JSON.parse(await readFile(without, "utf-8"))).not.toHaveProperty(
        "permissions"
      );
    });

    // A snapshot that accounts for hand-written migrations names them, in name order, so a reader
    // of the folder finds them accounted for; every other snapshot is written as before, without
    // the field.
    it("records the hand-written migrations it accounts for, in name order, and none when it accounts for none", async () => {
      const accounting = await writeSnapshot(
        metaDir,
        "20260429_154500_003_record_snapshot",
        { tables: [] },
        "SELECT 1;",
        {},
        undefined,
        undefined,
        undefined,
        "legacy",
        {},
        [],
        undefined,
        [
          { migration: "20260429_154500_002_backfill", files: { b: "2" } },
          { migration: "20260429_154500_001_add_slug", files: { a: "1" } },
        ]
      );
      expect(
        parseSnapshotFile(await readFile(accounting, "utf-8"), "x").accountsFor
      ).toEqual([
        { migration: "20260429_154500_001_add_slug", files: { a: "1" } },
        { migration: "20260429_154500_002_backfill", files: { b: "2" } },
      ]);
      const none = await writeSnapshot(
        metaDir,
        "20260429_154500_004_none",
        { tables: [] },
        "SELECT 1;"
      );
      expect(JSON.parse(await readFile(none, "utf-8"))).not.toHaveProperty(
        "accountsFor"
      );
    });

    // Where an index the file drops before its column was found, for `nextly migrate` to check
    // that an index of that name stands there; only a file that holds such a drop records it.
    it("records the indexes the file drops before their column, in name order, and none when it drops none", async () => {
      const dropping = await writeSnapshot(
        metaDir,
        "20260429_154500_001_dropping",
        { tables: [] },
        "SELECT 1;",
        {},
        undefined,
        undefined,
        undefined,
        "legacy",
        {},
        [
          { table: "dc_posts", index: "p_slug_idx", column: "slug" },
          { table: "dc_posts", index: "p_code_idx", column: "code" },
        ]
      );
      expect(
        parseSnapshotFile(await readFile(dropping, "utf-8"), "x")
          .goingIndexDrops
      ).toEqual([
        { table: "dc_posts", index: "p_code_idx", column: "code" },
        { table: "dc_posts", index: "p_slug_idx", column: "slug" },
      ]);
      const none = await writeSnapshot(
        metaDir,
        "20260429_154500_002_none",
        { tables: [] },
        "SELECT 1;"
      );
      expect(JSON.parse(await readFile(none, "utf-8"))).not.toHaveProperty(
        "goingIndexDrops"
      );
    });

    // The same bytes on every machine: sorted by code point, where a locale puts "é" beside "e" and
    // "Z" after "a".
    it("records the older unique indexes the file drops, sorted by code point as the other drops are, and none when it drops none", async () => {
      const at = (index: string) => ({ table: "dc_posts", index, column: "c" });
      const names = ["é_key", "a_key", "Z_key", "z_key"];
      const sorted = ["Z_key", "a_key", "z_key", "é_key"].map(at);
      const path = await writeSnapshot(
        metaDir,
        "20260429_154500_003_leftover",
        { tables: [] },
        "SELECT 1;",
        {},
        undefined,
        undefined,
        undefined,
        "legacy",
        {},
        names.map(at),
        [{ ...at("b_key"), renamedTo: "ref" }, ...names.map(at)]
      );
      const read = parseSnapshotFile(await readFile(path, "utf-8"), "x");
      expect(read.goingIndexDrops).toEqual(sorted);
      expect(read.leftoverUniqueDrops).toEqual([
        ...sorted.slice(0, 2),
        { ...at("b_key"), renamedTo: "ref" },
        ...sorted.slice(2),
      ]);

      const none = await writeSnapshot(
        metaDir,
        "20260429_154500_004_none",
        { tables: [] },
        "SELECT 1;"
      );
      expect(await readFile(none, "utf-8")).not.toContain("Drops");
    });

    it("says it records translated fields, with or without a translated table", async () => {
      // Without the statement, a snapshot with no translated table reads the same as one
      // written before snapshots recorded translated fields.
      const path = await writeSnapshot(
        metaDir,
        "20260429_154500_001_create_posts",
        { tables: [{ name: "dc_posts", columns: [] }] },
        "SELECT 1;"
      );
      const parsed = parseSnapshotFile(await readFile(path, "utf-8"), "x");
      expect(parsed.translatedFieldsRecorded).toBe(true);
    });

    it("persists indexes when present and leaves them undefined when absent", async () => {
      const snapshot = {
        tables: [
          {
            name: "dc_x",
            columns: [{ name: "id", type: "text", nullable: false }],
            indexes: [
              { name: "idx_dc_x_slug", columns: ["slug"], unique: true },
            ],
          },
          {
            name: "dc_y",
            columns: [{ name: "id", type: "text", nullable: false }],
            // no indexes key -> stays undefined (pre-C1 sentinel)
          },
        ],
      };
      await writeSnapshot(
        metaDir,
        "20260601_120000_001_idx",
        snapshot,
        "-- sql"
      );
      // Beside its migration file, as a written migration leaves it.
      await writeFile(
        join(metaDir, "..", "20260601_120000_001_idx.sql"),
        "",
        "utf-8"
      );
      const loaded = await loadLatestSnapshot(metaDir);
      const tables = loaded!.data.snapshot.tables;
      const x = tables.find(t => t.name === "dc_x")!;
      const y = tables.find(t => t.name === "dc_y")!;
      expect(x.indexes).toEqual([
        { name: "idx_dc_x_slug", columns: ["slug"], unique: true },
      ]);
      expect(y.indexes).toBeUndefined();
    });

    // A container's overlay column is what the next run reads to know the column is there: a
    // snapshot that drops it has the next `migrate:create` add the column again.
    it("persists a translated table's overlay columns, so the next run knows they are there", async () => {
      const snapshot = {
        tables: [
          {
            name: "dc_x",
            columns: [{ name: "id", type: "text", nullable: false }],
            localized: true,
            localizedColumns: ["title"],
            overlayColumns: ["slides", "box"],
          },
        ],
      };
      await writeSnapshot(
        metaDir,
        "20260601_120000_002_overlay",
        snapshot,
        "-- sql"
      );
      await writeFile(
        join(metaDir, "..", "20260601_120000_002_overlay.sql"),
        "",
        "utf-8"
      );
      const loaded = await loadLatestSnapshot(metaDir);
      const x = loaded!.data.snapshot.tables.find(t => t.name === "dc_x")!;
      expect(x.overlayColumns).toEqual(["box", "slides"]);
      expect(x.localizedColumns).toEqual(["title"]);
    });

    it("sorts tables and columns alphabetically for reproducibility", async () => {
      const snapshot = {
        tables: [
          {
            name: "dc_zebra",
            columns: [
              { name: "z_col", type: "text", nullable: true },
              { name: "a_col", type: "text", nullable: true },
            ],
          },
          {
            name: "dc_alpha",
            columns: [{ name: "id", type: "text", nullable: false }],
          },
        ],
      };
      const path = await writeSnapshot(metaDir, "test", snapshot, "");
      const raw = await readFile(path, "utf-8");
      const parsed = JSON.parse(raw) as SnapshotFile;
      expect(parsed.snapshot.tables.map(t => t.name)).toEqual([
        "dc_alpha",
        "dc_zebra",
      ]);
      expect(parsed.snapshot.tables[1].columns.map(c => c.name)).toEqual([
        "a_col",
        "z_col",
      ]);
    });

    it("creates the meta directory if missing", async () => {
      const nestedMetaDir = join(metaDir, "nested", "meta");
      await writeSnapshot(nestedMetaDir, "test", { tables: [] }, "");
      await writeFile(join(nestedMetaDir, "..", "test.sql"), "", "utf-8");
      const result = await loadLatestSnapshot(nestedMetaDir);
      expect(result).not.toBeNull();
    });

    it("writes JSON with sorted keys at the top level", async () => {
      const path = await writeSnapshot(metaDir, "test", { tables: [] }, "");
      const raw = await readFile(path, "utf-8");
      // The first key should be "migrationHash" (m comes before s and v
      // alphabetically). If keys weren't sorted, "version" might come first.
      const firstKeyMatch = raw.match(/^\{\s*"([^"]+)"/);
      expect(firstKeyMatch?.[1]).toBe("migrationHash");
    });
  });

  describe("computeMigrationHash", () => {
    it("returns a 64-char hex SHA-256", () => {
      const hash = computeMigrationHash("hello world");
      expect(hash).toBe(
        "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9"
      );
    });

    it("is deterministic", () => {
      const a = computeMigrationHash("CREATE TABLE foo;");
      const b = computeMigrationHash("CREATE TABLE foo;");
      expect(a).toBe(b);
    });

    it("differs for different content", () => {
      expect(computeMigrationHash("a")).not.toBe(computeMigrationHash("b"));
    });
  });

  describe("verifyMigrationHash", () => {
    it("returns ok=true when content matches recorded hash", async () => {
      const sql = "CREATE TABLE foo (id text);";
      await writeSnapshot(
        metaDir,
        "20260429_154500_001_test",
        { tables: [] },
        sql
      );
      const result = await verifyMigrationHash(
        metaDir,
        "20260429_154500_001_test.sql",
        sql
      );
      expect(result.ok).toBe(true);
      expect(result.expected).toBe(result.actual);
    });

    it("returns ok=false when content was modified", async () => {
      const original = "CREATE TABLE foo (id text);";
      await writeSnapshot(
        metaDir,
        "20260429_154500_001_test",
        { tables: [] },
        original
      );
      const tampered = "CREATE TABLE foo (id text); DROP TABLE foo;";
      const result = await verifyMigrationHash(
        metaDir,
        "20260429_154500_001_test.sql",
        tampered
      );
      expect(result.ok).toBe(false);
      expect(result.actual).not.toBe(result.expected);
    });

    it("returns ok=false with no expected when snapshot file is missing", async () => {
      const result = await verifyMigrationHash(
        metaDir,
        "no_paired_snapshot.sql",
        "anything"
      );
      expect(result.ok).toBe(false);
      expect(result.expected).toBeUndefined();
    });

    it("reads a meta path that is a file, not a folder, as no snapshot", async () => {
      const parent = join(metaDir, "..");
      await rm(metaDir, { recursive: true });
      await writeFile(metaDir, "not a folder");
      const result = await verifyMigrationHash(
        metaDir,
        "20260429_154500_001_test.sql",
        "anything"
      );
      expect(result.expected).toBeUndefined();
      await rm(parent, { recursive: true, force: true });
    });

    // Where mode bits refuse no read (Windows, or root), the snapshot cannot be made unreadable.
    it.skipIf(!modeBitsDenyReads)(
      "rethrows a snapshot that is there and cannot be read, rather than calling it missing",
      async () => {
        const sql = "CREATE TABLE foo (id text);";
        await writeSnapshot(
          metaDir,
          "20260429_154500_001_test",
          { tables: [] },
          sql
        );
        const path = join(metaDir, "20260429_154500_001_test.snapshot.json");
        await chmod(path, 0o000);
        try {
          // A missing snapshot is a finding; one that cannot be read is a check that could not run.
          await expect(
            verifyMigrationHash(metaDir, "20260429_154500_001_test.sql", sql)
          ).rejects.toMatchObject({ code: "EACCES" });
        } finally {
          await chmod(path, 0o644);
        }
      }
    );
  });

  describe("EMPTY_SNAPSHOT", () => {
    it("is the well-known empty schema", () => {
      expect(EMPTY_SNAPSHOT).toEqual({ tables: [] });
    });
  });

  describe("parseSnapshotFile (F11 PR 3 review fix #4)", () => {
    const VALID_HASH = "a".repeat(64);

    it("accepts a well-formed envelope", () => {
      const json = JSON.stringify({
        version: 1,
        migrationHash: VALID_HASH,
        snapshot: { tables: [] },
      });
      expect(() => parseSnapshotFile(json, "test.snapshot.json")).not.toThrow();
    });

    it("throws SnapshotFileError on invalid JSON", () => {
      expect(() => parseSnapshotFile("not json", "test.snapshot.json")).toThrow(
        SnapshotFileError
      );
    });

    it("throws on non-object root", () => {
      expect(() => parseSnapshotFile("[]", "test.snapshot.json")).toThrow(
        /expected a JSON object/
      );
    });

    it("throws on missing version", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            migrationHash: VALID_HASH,
            snapshot: { tables: [] },
          }),
          "test.snapshot.json"
        )
      ).toThrow(/expected version: 1/);
    });

    it("throws on a version it does not know (e.g. a future v3 snapshot)", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            version: 3,
            migrationHash: VALID_HASH,
            snapshot: { tables: [] },
          }),
          "test.snapshot.json"
        )
      ).toThrow(/expected version: 1 or 2, got 3\. .*upgrade your CLI/);
    });

    // The field-group naming record and the version go together, so a file whose two disagree
    // was edited by hand and is refused rather than read by either one.
    it("accepts a version 2 snapshot on the current field-group names", () => {
      const parsed = parseSnapshotFile(
        JSON.stringify({
          version: 2,
          fieldGroupStorage: "current",
          migrationHash: VALID_HASH,
          snapshot: { tables: [] },
        }),
        "test.snapshot.json"
      );
      expect(snapshotFieldGroupNaming(parsed)).toBe("current");
    });

    it("refuses a version 2 snapshot that does not say it is on the current names", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            version: 2,
            migrationHash: VALID_HASH,
            snapshot: { tables: [] },
          }),
          "test.snapshot.json"
        )
      ).toThrow(/fieldGroupStorage: "current" in a version 2 snapshot/);
    });

    it("refuses a version 1 snapshot that says it is on the current names", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            version: 1,
            fieldGroupStorage: "current",
            migrationHash: VALID_HASH,
            snapshot: { tables: [] },
          }),
          "test.snapshot.json"
        )
      ).toThrow(/expected version: 2 for a snapshot on the current/);
    });

    it("refuses a field-group naming record it does not know", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            version: 2,
            fieldGroupStorage: "legacy",
            migrationHash: VALID_HASH,
            snapshot: { tables: [] },
          }),
          "test.snapshot.json"
        )
      ).toThrow(/fieldGroupStorage to be "current" when present/);
    });

    it.each([
      ["not a list", { table: "t", index: "i", column: "c" }],
      ["an entry without its column", [{ table: "t", index: "i" }]],
      [
        "an entry whose index is not a name",
        [{ table: "t", index: 1, column: "c" }],
      ],
    ])(
      "refuses a record of the indexes a file drops first that is %s",
      (_, record) => {
        expect(() =>
          parseSnapshotFile(
            JSON.stringify({
              version: 1,
              migrationHash: VALID_HASH,
              snapshot: { tables: [] },
              goingIndexDrops: record,
            }),
            "test.snapshot.json"
          )
        ).toThrow(/goingIndexDrops/);
      }
    );

    it.each([
      ["not a list", { table: "t", index: "i", column: "c" }],
      [
        "a list with a new name that is not one",
        [{ table: "t", index: "i", column: "c", renamedTo: 1 }],
      ],
    ])(
      "refuses a record of the older unique indexes a file drops that is %s",
      (_, record) => {
        expect(() =>
          parseSnapshotFile(
            JSON.stringify({
              version: 1,
              migrationHash: VALID_HASH,
              snapshot: { tables: [] },
              leftoverUniqueDrops: record,
            }),
            "test.snapshot.json"
          )
        ).toThrow(/leftoverUniqueDrops/);
      }
    );

    it("throws on missing migrationHash", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({ version: 1, snapshot: { tables: [] } }),
          "test.snapshot.json"
        )
      ).toThrow(/migrationHash to be a 64-char hex SHA-256/);
    });

    it("throws on bad-shape migrationHash (too short)", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            version: 1,
            migrationHash: "abc",
            snapshot: { tables: [] },
          }),
          "test.snapshot.json"
        )
      ).toThrow(/64-char hex SHA-256/);
    });

    it("throws on a record of translated fields that isn't `true`", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            version: 1,
            migrationHash: VALID_HASH,
            snapshot: { tables: [] },
            translatedFieldsRecorded: "yes",
          }),
          "test.snapshot.json"
        )
      ).toThrow(/translatedFieldsRecorded/);
    });

    it("throws on a permission record that is not one", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            version: 1,
            migrationHash: VALID_HASH,
            snapshot: { tables: [] },
            permissions: { app: [], plugins: {} },
          }),
          "test.snapshot.json"
        )
      ).toThrow(/permissions/);
    });

    it("throws on missing snapshot.tables", () => {
      expect(() =>
        parseSnapshotFile(
          JSON.stringify({
            version: 1,
            migrationHash: VALID_HASH,
            snapshot: {},
          }),
          "test.snapshot.json"
        )
      ).toThrow(/snapshot.tables to be an array/);
    });

    // The hand-written migrations a snapshot's schema holds: absent on every snapshot recorded
    // before the record existed, which accounts for none, and each with its files when present.
    it("reads the hand-written migrations a snapshot accounts for", () => {
      const accountsFor = [
        {
          migration: "20261102_000000_000_add_slug",
          files: { "20261102_000000_000_add_slug.sql": VALID_HASH },
        },
      ];
      const parsed = parseSnapshotFile(
        JSON.stringify({
          version: 1,
          migrationHash: VALID_HASH,
          snapshot: { tables: [] },
          accountsFor,
        }),
        "test.snapshot.json"
      );
      expect(parsed.accountsFor).toEqual(accountsFor);
    });

    it("refuses an accountsFor that is not a list of migrations with their files' hashes", () => {
      for (const accountsFor of [
        "20261102_000000_000_add_slug",
        ["20261102_000000_000_add_slug"],
        [{ migration: "20261102_000000_000_add_slug" }],
        [{ migration: "20261102_000000_000_add_slug", files: { a: 1 } }],
        [1],
        null,
      ]) {
        expect(() =>
          parseSnapshotFile(
            JSON.stringify({
              version: 1,
              migrationHash: VALID_HASH,
              snapshot: { tables: [] },
              accountsFor,
            }),
            "test.snapshot.json"
          )
        ).toThrow(
          /expected accountsFor to list migrations with their files' hashes/
        );
      }
    });

    it("includes the filename in the error message for findability", () => {
      try {
        parseSnapshotFile(
          "garbage",
          "20260429_154500_001_oopsie.snapshot.json"
        );
        throw new Error("expected throw");
      } catch (err) {
        expect((err as Error).message).toContain(
          "20260429_154500_001_oopsie.snapshot.json"
        );
      }
    });
  });
});
