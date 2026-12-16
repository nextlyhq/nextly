/**
 * A pending app migration is recorded applied without running only when its snapshot proves all
 * of it, on PostgreSQL, MySQL and SQLite.
 *
 * Each case generates two migrations with the real generator: `one` creates a collection, `two`
 * adds its `summary` column. `one` is applied; the database is then brought to `two`'s end
 * through what `nextly db:sync` runs (`syncCollections`), or left at its start.
 *
 * - At `two`'s end, the generated, unedited `two` is recorded applied without running.
 * - `two` edited to add an `UPDATE` that backfills `summary` is refused naming the file and the
 *   `UPDATE`, the column's values and the ledger as they were; once the `UPDATE` is run by hand and
 *   the file is recorded with `migrate:resolve --applied`, later runs go on.
 * - `two` with a trigger beside its column, its snapshot's checksum matching, is refused naming
 *   the trigger's statement; no trigger exists afterwards and the ledger is unchanged.
 * - On MySQL, `two` restating a column with `MODIFY` is refused where the column keeps a
 *   collation and a comment a run would put back, and recorded where it keeps nothing.
 * - On PostgreSQL and MySQL, `two` creating a table whose key the database assigns is refused
 *   where the table stands with a plain integer key, and recorded where the key is assigned.
 * - At `two`'s start, the edited `two` runs whole and backfills the column.
 * - A pending data-only file and one that drops an index and creates it again, each starting and
 *   ending at the same schema, both run and are recorded applied by a run.
 */
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defineCollection, defineConfig, text } from "../../../config";
import { ensureSchemaEventsTable } from "../../../domains/schema/events/schema-events-ddl";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import {
  generateMigration,
  type MinimalConfigEntity,
} from "../../../domains/schema/migrate-create/generate";
import {
  computeMigrationHash,
  parseSnapshotFile,
} from "../../../domains/schema/migrate-create/snapshot-io";
import { checksumOf } from "../../../domains/schema/migrate/applied-checksums";
import { NO_CONSENT } from "../../../domains/schema/migrate/data-loss-consent";
import { resolveMigration } from "../../../domains/schema/migrate/resolve";
import { introspectLiveSnapshot } from "../../../domains/schema/pipeline/diff/introspect-live";
import type { NextlySchemaSnapshot } from "../../../domains/schema/pipeline/diff/types";
import { schemaVersionStoreSql } from "../../../domains/schema/schema-version";
import { buildCollectionMetadataUpsert } from "../../../domains/schema/ui-schema/metadata-sql";
import { NextlyError } from "../../../errors/nextly-error";
import { clearCachedSnapshot } from "../../../init/schema-snapshot-cache";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CommandContext } from "../../program";
import type { CLIDatabaseAdapter } from "../../utils/adapter";
import type { LoadConfigResult } from "../../utils/config-loader";
import { createLogger } from "../../utils/logger";
import type { ResolvedDevOptions } from "../db-sync";
import { syncCollections } from "../dev-build";
import { migrateCore, migrateExitCode } from "../migrate";

const logger = createLogger({ quiet: true });
const context = { logger, options: {} } as CommandContext;

const SLUG = "pfp_notes";
const TABLE = `dc_${SLUG}`;

/** The collection as `migrate:create` reads it, with `summary` or without. */
const entity = (withSummary: boolean): MinimalConfigEntity => ({
  slug: SLUG,
  tableName: TABLE,
  fields: [
    { name: "title", type: "text" },
    ...(withSummary ? [{ name: "summary", type: "text", index: true }] : []),
  ],
});

/** The same collection as configuration declares it, for `db:sync`. */
const config = (withSummary: boolean) =>
  defineConfig({
    collections: [
      defineCollection({
        slug: SLUG,
        fields: [
          text({ name: "title" }),
          ...(withSummary ? [text({ name: "summary", index: true })] : []),
        ],
      }),
    ],
  });

describe.each(getConfiguredTestDialects())(
  "a pending migration the database already stands at the end of (%s)",
  dialect => {
    const q = (id: string) => (dialect === "mysql" ? `\`${id}\`` : `"${id}"`);
    let handle: TestNextly;
    let adapter: DrizzleAdapter;
    let migrationsDir: string;
    /** The base names `generate` wrote: `one`'s, then `two`'s. */
    let one: string;
    let two: string;

    const query = (statement: string) => adapter.executeQuery(statement);
    const repo = () =>
      new SchemaEventsRepository(adapter.getDrizzle(), dialect);
    const metaDir = () => join(migrationsDir, "meta");

    async function generate(name: string, withSummary: boolean, at: string) {
      const before = new Set(await readdir(migrationsDir));
      await generateMigration({
        name,
        dialect,
        migrationsDir,
        fieldGroupNaming: "current",
        collections: [entity(withSummary)],
        singles: [],
        components: [],
        nonInteractive: true,
        now: new Date(at),
      });
      const added = (await readdir(migrationsDir)).filter(
        file => file.endsWith(".sql") && !before.has(file)
      );
      expect(added).toHaveLength(1);
      return added[0].replace(/\.sql$/, "");
    }

    const migrate = () =>
      migrateCore({
        extensionSchema: undefined,
        dialect,
        db: adapter.getDrizzle(),
        adapter: adapter as never,
        migrationsDir,
        logger,
        lockMode: "fail-fast",
        consent: NO_CONSENT,
        interactive: false,
        ensureLedger: () => ensureSchemaEventsTable(adapter),
      } as never);

    /** What `nextly db:sync` runs for the collection, with no terminal attached. */
    async function dbSync(withSummary: boolean): Promise<void> {
      clearCachedSnapshot();
      await syncCollections(
        { config: config(withSummary) } as LoadConfigResult,
        adapter as unknown as CLIDatabaseAdapter,
        { cwd: "", autoSync: true } as ResolvedDevOptions,
        context
      );
    }

    const sqlPath = (name: string) => join(migrationsDir, `${name}.sql`);
    const snapshotPath = (name: string) =>
      join(metaDir(), `${name}.snapshot.json`);

    /** `two`'s text with `statements` added at the end of its UP section. */
    async function withUp(name: string, statements: string[]): Promise<string> {
      const text = await readFile(sqlPath(name), "utf8");
      const at = text.indexOf("-- DOWN");
      expect(at).toBeGreaterThan(-1);
      const added = statements.map(statement => `${statement};\n`).join("");
      return `${text.slice(0, at)}${added}\n${text.slice(at)}`;
    }

    /** Record `text`'s checksum in `name`'s snapshot, as `migrate:create` would have written it. */
    async function rehash(name: string, text: string): Promise<void> {
      const file = JSON.parse(await readFile(snapshotPath(name), "utf8")) as {
        migrationHash: string;
      };
      file.migrationHash = computeMigrationHash(text);
      await writeFile(snapshotPath(name), JSON.stringify(file, null, 2));
    }

    async function targetOf(name: string): Promise<NextlySchemaSnapshot> {
      const file = `${name}.snapshot.json`;
      return parseSnapshotFile(await readFile(snapshotPath(name), "utf8"), file)
        .snapshot;
    }

    async function ledger(name: string) {
      const rows = await repo().findFileApplies(`${name}.sql`);
      return [...rows]
        .sort((a, b) => +new Date(a.startedAt) - +new Date(b.startedAt))
        .map(row => ({
          status: row.status,
          statementsExecuted: row.statementsExecuted,
        }));
    }

    async function summaries(): Promise<unknown[]> {
      const rows = (await query(
        `SELECT ${q("summary")} AS summary FROM ${q(TABLE)} ORDER BY ${q("id")}`
      )) as Array<{ summary: unknown }>;
      return rows.map(row => row.summary);
    }

    /** A row of the collection, every required column filled. */
    async function insertRow(id: string): Promise<void> {
      const live = await introspectLiveSnapshot(adapter.getDrizzle(), dialect, [
        TABLE,
      ]);
      const columns = live.tables[0].columns.filter(
        column => column.name === "id" || (!column.nullable && !column.default)
      );
      const value = (name: string, type: string) => {
        if (name === "id") return `'${id}'`;
        if (/time|date/i.test(type)) return "CURRENT_TIMESTAMP";
        if (/int|num|dec|bool|real|double|float/i.test(type)) return "0";
        return `'${id}'`;
      };
      await query(
        `INSERT INTO ${q(TABLE)} (${columns.map(c => q(c.name)).join(", ")}) VALUES (${columns
          .map(c => value(c.name, c.type))
          .join(", ")})`
      );
    }

    async function refusal(): Promise<NextlyError> {
      const error = await migrate().then(
        () => undefined,
        (thrown: unknown) => thrown
      );
      if (!NextlyError.is(error))
        throw error ?? new Error("expected a refusal");
      return error;
    }

    async function resolveApplied(name: string): Promise<void> {
      await resolveMigration({
        mode: "applied",
        filename: `${name}.sql`,
        dialect,
        repo: repo(),
        fileExists: () => Promise.resolve(true),
        loadTargetSnapshot: () => targetOf(name),
        marksNoTransaction: () => Promise.resolve(false),
        fileChecksum: async () =>
          checksumOf(await readFile(sqlPath(name), "utf8")),
        introspectLive: () =>
          introspectLiveSnapshot(adapter.getDrizzle(), dialect, [TABLE]),
      });
    }

    beforeEach(async () => {
      handle = await createTestNextly({ dialect });
      adapter = handle.adapter as unknown as DrizzleAdapter;
      migrationsDir = await mkdtemp(join(tmpdir(), "nextly-pending-proof-"));
      one = await generate("one", false, "2026-11-16T10:00:00.000Z");
      two = await generate("two", true, "2026-11-16T11:00:00.000Z");
      // `one` alone: `two` written beside it, and its file kept aside while `one` applies.
      const twoText = await readFile(sqlPath(two), "utf8");
      await rm(sqlPath(two));
      await migrate();
      await writeFile(sqlPath(two), twoText);
      expect(await ledger(one)).toHaveLength(1);
      await insertRow("r1");
    }, 120_000);

    afterEach(async () => {
      await query(`DROP TABLE IF EXISTS ${q(TABLE)}`).catch(() => undefined);
      await handle?.destroy();
      await rm(migrationsDir, { recursive: true, force: true });
    }, 60_000);

    it("records a generated, unedited file the database already stands at the end of without running it", async () => {
      await dbSync(true);
      await migrate();
      expect(await ledger(two)).toEqual([
        { status: "applied", statementsExecuted: 0 },
      ]);
    });

    it("records a file that writes its collection's registry row and moves the stored schema version after it, as migrate:create writes one for a collection made in the admin", async () => {
      // What `registryRowsFor` adds to the UP of a file whose entity was made in the admin: its
      // registry row, then the statement moving the stored schema version.
      const row = buildCollectionMetadataUpsert(
        {
          slug: SLUG,
          labels: { singular: "Note", plural: "Notes" },
          fields: [
            { name: "title", type: "text" },
            { name: "summary", type: "text", index: true },
          ],
        } as never,
        dialect
      ).replace(/;\s*$/, "");
      const version = schemaVersionStoreSql(dialect).replace(/;\s*$/, "");
      const text = await withUp(two, [row, version]);
      await writeFile(sqlPath(two), text);
      await rehash(two, text);
      await dbSync(true);

      await migrate();
      expect(await ledger(two)).toEqual([
        { status: "applied", statementsExecuted: 0 },
      ]);
    });

    it("refuses an edited file whose backfill the snapshot cannot show, then goes on once it is run by hand and resolved", async () => {
      const backfill = `UPDATE ${q(TABLE)} SET ${q("summary")} = 'backfilled'`;
      await writeFile(sqlPath(two), await withUp(two, [backfill]));
      await dbSync(true);

      const error = await refusal();
      expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
      expect(migrateExitCode(error)).toBe(2);
      expect(error.publicMessage).toContain(`${two}.sql is pending`);
      expect(error.publicMessage).toContain(
        "it has changed since its snapshot was written"
      );
      expect(error.publicMessage).toContain(
        `UPDATE ${q(TABLE)} SET ${q("summary")} = (not shown by its snapshot)`
      );
      expect(error.publicMessage).toContain(
        `\`nextly migrate:resolve --applied ${two}\``
      );
      expect(await summaries()).toEqual([null]);
      expect(await ledger(two)).toEqual([]);

      // The next step the refusal names.
      await query(backfill);
      await resolveApplied(two);
      await migrate();
      expect(await summaries()).toEqual(["backfilled"]);
      expect((await ledger(two)).map(row => row.status)).toEqual(["applied"]);
    });

    it("refuses a file whose trigger the snapshot cannot show, even with its checksum matching", async () => {
      const trigger = `${SLUG}_fill`;
      const statements =
        dialect === "postgresql"
          ? [
              `CREATE FUNCTION ${trigger}_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.summary := 'filled'; RETURN NEW; END $$`,
              `CREATE TRIGGER ${trigger} BEFORE INSERT ON ${q(TABLE)} FOR EACH ROW EXECUTE FUNCTION ${trigger}_fn()`,
            ]
          : dialect === "mysql"
            ? [
                `CREATE TRIGGER ${trigger} BEFORE INSERT ON ${q(TABLE)} FOR EACH ROW SET NEW.summary = 'filled'`,
              ]
            : [
                `CREATE TRIGGER ${trigger} AFTER INSERT ON ${q(TABLE)} BEGIN UPDATE ${q(TABLE)} SET summary = 'filled' WHERE id = NEW.id; END`,
              ];
      const text = await withUp(two, statements);
      await writeFile(sqlPath(two), text);
      await rehash(two, text);
      await dbSync(true);

      const error = await refusal();
      expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
      expect(error.publicMessage).not.toContain("it has changed");
      expect(error.publicMessage).toMatch(
        new RegExp(
          `CREATE TRIGGER ${trigger}[^\\n]*\\(not shown by its snapshot\\)`
        )
      );
      expect(await ledger(two)).toEqual([]);
      const triggers =
        dialect === "postgresql"
          ? await query(
              `SELECT tgname FROM pg_trigger WHERE tgname = '${trigger}'`
            )
          : dialect === "mysql"
            ? await query(
                `SELECT TRIGGER_NAME FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = '${trigger}'`
              )
            : await query(
                `SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = '${trigger}'`
              );
      expect(triggers).toEqual([]);
    });

    it.runIf(dialect === "postgresql")(
      "refuses a file whose index the database holds but cannot use",
      async () => {
        await dbSync(true);
        // What an interrupted CREATE INDEX CONCURRENTLY leaves: the index, marked invalid. The
        // snapshot comparison reads it as there; the file's statement would have built it whole.
        const target = await targetOf(two);
        const index = target.tables
          .find(table => table.name === TABLE)
          ?.indexes?.find(each => each.columns.includes("summary"));
        expect(index).toBeDefined();
        await query(
          `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '${q(index!.name)}'::regclass`
        );

        const error = await refusal();
        expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
        expect(error.publicMessage).toContain(
          "(the database does not stand as it leaves it)"
        );
        expect(await ledger(two)).toEqual([]);
      }
    );

    /** `name`'s snapshot, its table as the live database holds it now: where the file ends. */
    async function retarget(
      name: string,
      tables: string[] = [TABLE]
    ): Promise<void> {
      const file = JSON.parse(await readFile(snapshotPath(name), "utf8")) as {
        snapshot: NextlySchemaSnapshot;
      };
      const live = await introspectLiveSnapshot(
        adapter.getDrizzle(),
        dialect,
        tables
      );
      // A snapshot records a collation only where the schema states one (MySQL's slug), never
      // one a column was given by hand; the database reports every column's, so only those the
      // file's snapshot already recorded are kept.
      const recorded = new Set(
        file.snapshot.tables.flatMap(table =>
          table.columns
            .filter(column => column.collation !== undefined)
            .map(column => `${table.name}.${column.name}`)
        )
      );
      file.snapshot.tables = [
        ...file.snapshot.tables.filter(table => !tables.includes(table.name)),
        ...live.tables.map(table => ({
          ...table,
          columns: table.columns.map(({ collation, ...column }) =>
            recorded.has(`${table.name}.${column.name}`) &&
            collation !== undefined
              ? { ...column, collation }
              : column
          ),
        })),
      ];
      await writeFile(snapshotPath(name), JSON.stringify(file, null, 2));
    }

    it.runIf(dialect !== "mysql")(
      "refuses a file whose new foreign key the database holds but does not enforce",
      async () => {
        await dbSync(true);
        const tags = `${SLUG}_tags`;
        const fk = `${tags}_note_fk`;
        const createTags = `CREATE TABLE ${q(tags)} (${q("id")} varchar(36) PRIMARY KEY, ${q("note_id")} varchar(36), CONSTRAINT ${q(fk)} FOREIGN KEY (${q("note_id")}) REFERENCES ${q(TABLE)} (${q("id")}))`;
        // The database at the file's end, the key's rows not checked: on PostgreSQL the key added
        // NOT VALID over a row it would refuse; on SQLite a row written with enforcement off.
        if (dialect === "postgresql") {
          await query(
            `CREATE TABLE ${q(tags)} (${q("id")} varchar(36) PRIMARY KEY, ${q("note_id")} varchar(36))`
          );
          await query(
            `INSERT INTO ${q(tags)} (${q("id")}, ${q("note_id")}) VALUES ('t1', 'missing')`
          );
          await query(
            `ALTER TABLE ${q(tags)} ADD CONSTRAINT ${q(fk)} FOREIGN KEY (${q("note_id")}) REFERENCES ${q(TABLE)} (${q("id")}) NOT VALID`
          );
        } else {
          await query(createTags);
          await query("PRAGMA foreign_keys = OFF");
          await query(
            `INSERT INTO ${q(tags)} (${q("id")}, ${q("note_id")}) VALUES ('t1', 'missing')`
          );
          await query("PRAGMA foreign_keys = ON");
        }
        const text = await withUp(two, [createTags]);
        await writeFile(sqlPath(two), text);
        await rehash(two, text);
        await retarget(two, [TABLE, tags]);

        const error = await refusal();
        expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
        expect(error.publicMessage).toContain(
          dialect === "postgresql"
            ? "(the database does not stand as it leaves it)"
            : `referencing rows that do not exist through a foreign key it adds (${tags} → ${TABLE})`
        );
        expect(await ledger(two)).toEqual([]);
        await query(`DROP TABLE ${q(tags)}`);
      }
    );

    it.each([
      ["refuses it where rows it would have filled are still NULL", "nulled"],
      ["records it where db:sync filled every row", "filled"],
      ["records it over an empty table", "empty"],
    ] as const)(
      "a file adding a nullable column with a default: %s",
      async (_case, rows) => {
        if (rows === "empty") await query(`DELETE FROM ${q(TABLE)}`);
        await dbSync(true);
        // The column the file adds, already in the database with its default: added with it,
        // which fills every row, and for `nulled` emptied again, as adding the column first and
        // setting its default afterwards would leave it.
        const addNote = `ALTER TABLE ${q(TABLE)} ADD COLUMN ${q("note")} varchar(32) DEFAULT 'n'`;
        await query(addNote);
        if (rows === "nulled") {
          await query(`UPDATE ${q(TABLE)} SET ${q("note")} = NULL`);
        }
        const text = await withUp(two, [addNote]);
        await writeFile(sqlPath(two), text);
        await rehash(two, text);
        await retarget(two);

        if (rows !== "nulled") {
          await migrate();
          expect(await ledger(two)).toEqual([
            { status: "applied", statementsExecuted: 0 },
          ]);
          return;
        }
        const error = await refusal();
        expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
        expect(error.publicMessage).toContain(
          `ADD COLUMN ${q("note")} varchar (rows it fills with its default are still NULL)`
        );
        expect(await ledger(two)).toEqual([]);
      }
    );

    it.runIf(dialect === "mysql").each([
      [
        "refuses it where the column keeps a collation and a comment set by hand, then records it once it is run by hand",
        "kept",
      ],
      ["records it where the column holds nothing it would reset", "plain"],
    ] as const)(
      "a file restating a column with MODIFY: %s",
      async (_case, column) => {
        await dbSync(true);
        // The column already at the file's type: brought there by the file's own statement, or
        // by hand with a collation and a comment, which a run of the file would put back.
        const widen = `ALTER TABLE ${q(TABLE)} MODIFY COLUMN ${q("title")} varchar(300)`;
        await query(
          column === "kept"
            ? `${widen} COLLATE utf8mb4_bin COMMENT 'kept by hand'`
            : widen
        );
        const text = await withUp(two, [widen]);
        await writeFile(sqlPath(two), text);
        await rehash(two, text);
        await retarget(two);
        const titleSettings = async () =>
          (await query(
            `SELECT COLLATION_NAME AS collation, COLUMN_COMMENT AS comment FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${TABLE}' AND COLUMN_NAME = 'title'`
          )) as Array<{ collation: string; comment: string }>;

        if (column === "kept") {
          const error = await refusal();
          expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
          expect(error.publicMessage).toContain(
            "the database's columns keep settings 1 statement would reset"
          );
          expect(error.publicMessage).toContain(
            `MODIFY COLUMN ${q("title")} varchar (the column keeps settings it would reset)`
          );
          expect(await ledger(two)).toEqual([]);
          expect(await titleSettings()).toEqual([
            { collation: "utf8mb4_bin", comment: "kept by hand" },
          ]);
          // The next step the refusal names: the statement run by hand resets both, and the
          // file is then one the database truly stands at the end of.
          await query(widen);
          const [after] = await titleSettings();
          expect(after.collation).not.toBe("utf8mb4_bin");
          expect(after.comment).toBe("");
        }
        await migrate();
        expect(await ledger(two)).toEqual([
          { status: "applied", statementsExecuted: 0 },
        ]);
      }
    );

    it.runIf(dialect === "mysql")(
      "refuses a file whose only statement restates a column that keeps a comment set by hand",
      async () => {
        // The whole UP of a type change as migrate:create writes it on MySQL: one MODIFY, which
        // makes and removes no object.
        const widen = `ALTER TABLE ${q(TABLE)} MODIFY COLUMN ${q("title")} varchar(300)`;
        await query(`${widen} COMMENT 'kept by hand'`);
        const generated = await readFile(sqlPath(two), "utf8");
        const up = generated.indexOf("-- UP");
        const down = generated.indexOf("-- DOWN");
        expect(up).toBeGreaterThan(-1);
        expect(down).toBeGreaterThan(up);
        const upLine = generated.slice(up, generated.indexOf("\n", up) + 1);
        const text = `${generated.slice(0, up)}${upLine}${widen};\n\n${generated.slice(down)}`;
        await writeFile(sqlPath(two), text);
        await rehash(two, text);
        await retarget(two);

        const error = await refusal();
        expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
        expect(error.publicMessage).toContain(
          `MODIFY COLUMN ${q("title")} varchar (the column keeps settings it would reset)`
        );
        expect(await ledger(two)).toEqual([]);
      }
    );

    it.runIf(dialect !== "sqlite").each([
      ["refuses it where the table's key is a plain integer", "plain"],
      ["records it where the database assigns the key", "assigned"],
    ] as const)(
      "a file creating a table whose key the database assigns: %s",
      async (_case, key) => {
        await dbSync(true);
        const counters = `${SLUG}_counters`;
        const create =
          dialect === "postgresql"
            ? `CREATE TABLE ${q(counters)} (${q("id")} serial PRIMARY KEY, ${q("label")} text)`
            : `CREATE TABLE ${q(counters)} (${q("id")} int NOT NULL AUTO_INCREMENT PRIMARY KEY, ${q("label")} text)`;
        // The table the file creates, already there: made by the file's own statement, or by
        // hand with an ordinary integer key, which reads as the same column.
        const byHand = `CREATE TABLE ${q(counters)} (${q("id")} ${dialect === "postgresql" ? "integer" : "int NOT NULL"} PRIMARY KEY, ${q("label")} text)`;
        await query(key === "assigned" ? create : byHand);
        try {
          const text = await withUp(two, [create]);
          await writeFile(sqlPath(two), text);
          await rehash(two, text);
          await retarget(two, [TABLE, counters]);

          if (key === "assigned") {
            await migrate();
            expect(await ledger(two)).toEqual([
              { status: "applied", statementsExecuted: 0 },
            ]);
            return;
          }
          const error = await refusal();
          expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
          expect(error.publicMessage).toContain(
            `CREATE TABLE ${q(counters)} (the database does not stand as it leaves it)`
          );
          expect(await ledger(two)).toEqual([]);
        } finally {
          await query(`DROP TABLE IF EXISTS ${q(counters)}`);
        }
      }
    );

    it.runIf(dialect !== "sqlite").each([
      [
        "refuses it where the constraint was made by hand without what the file declares",
        "byHand",
      ],
      ["records it where the database holds it as the file leaves it", "same"],
    ] as const)(
      "a file adding a column with a constraint named inside its definition: %s",
      async (_case, made) => {
        await dbSync(true);
        // PostgreSQL: a foreign key the file declares deferred; MySQL: a check it declares enforced.
        const inline =
          dialect === "postgresql"
            ? `${q("owner")} varchar(36) CONSTRAINT ${q(`${TABLE}_owner_fk`)} REFERENCES ${q(TABLE)} (${q("id")})`
            : `${q("score")} int CONSTRAINT ${q(`${TABLE}_score_ck`)} CHECK (${q("score")} >= 0)`;
        const add = `ALTER TABLE ${q(TABLE)} ADD COLUMN ${inline}${dialect === "postgresql" ? " DEFERRABLE INITIALLY DEFERRED" : ""}`;
        // The column already there with its constraint: made by the file's own statement, or by
        // hand under the file's name with the key not deferrable or the check not enforced.
        const byHand =
          dialect === "postgresql"
            ? `ALTER TABLE ${q(TABLE)} ADD COLUMN ${inline}`
            : `${add} NOT ENFORCED`;
        await query(made === "same" ? add : byHand);
        const text = await withUp(two, [add]);
        await writeFile(sqlPath(two), text);
        await rehash(two, text);
        await retarget(two);

        if (made === "same") {
          await migrate();
          expect(await ledger(two)).toEqual([
            { status: "applied", statementsExecuted: 0 },
          ]);
          return;
        }
        const error = await refusal();
        expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
        expect(error.publicMessage).toContain(
          "(the database does not stand as it leaves it)"
        );
        expect(await ledger(two)).toEqual([]);
      }
    );

    it.runIf(dialect !== "sqlite").each([
      [
        "refuses it where the constraint was made by hand without what the file declares",
        "byHand",
      ],
      ["records it where the database holds it as the file leaves it", "same"],
    ] as const)(
      "a file adding a constraint under an index's name and dropping that index: %s",
      async (_case, made) => {
        await migrate();
        const index = (await targetOf(two)).tables
          .find(table => table.name === TABLE)
          ?.indexes?.find(each => each.columns.length > 0);
        expect(index).toBeDefined();
        const name = index!.name;
        // The index's drop removes the index and not the constraint the file adds under its name:
        // on PostgreSQL a foreign key declared deferred, on MySQL a check declared enforced.
        const added =
          dialect === "postgresql"
            ? `ALTER TABLE ${q(TABLE)} ADD CONSTRAINT ${q(name)} FOREIGN KEY (${q("id")}) REFERENCES ${q(TABLE)} (${q("id")})`
            : `ALTER TABLE ${q(TABLE)} ADD CONSTRAINT ${q(name)} CHECK (${q("title")} <> '')`;
        const declared =
          dialect === "postgresql"
            ? `${added} DEFERRABLE INITIALLY DEFERRED`
            : added;
        const byHand =
          dialect === "postgresql" ? added : `${added} NOT ENFORCED`;
        const dropIndex =
          dialect === "postgresql"
            ? `DROP INDEX ${q(name)}`
            : `DROP INDEX ${q(name)} ON ${q(TABLE)}`;
        // A file starting where `two` ends, so its snapshot before records the index.
        const reuse = "20261116_120000_000_reuse_name";
        const text = `-- Migration: ${reuse}\n\n-- UP\n${declared};\n${dropIndex};\n\n-- DOWN\n`;
        await writeFile(sqlPath(reuse), text);
        const file = JSON.parse(await readFile(snapshotPath(two), "utf8")) as {
          migrationHash: string;
        };
        file.migrationHash = computeMigrationHash(text);
        await writeFile(snapshotPath(reuse), JSON.stringify(file, null, 2));
        // The database at the file's end: the index gone, the constraint there.
        await query(dropIndex);
        await query(made === "same" ? declared : byHand);
        await retarget(reuse);

        if (made === "same") {
          await migrate();
          expect(await ledger(reuse)).toEqual([
            { status: "applied", statementsExecuted: 0 },
          ]);
          return;
        }
        const error = await refusal();
        expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
        expect(error.publicMessage).toContain(
          "(the database does not stand as it leaves it)"
        );
        expect(await ledger(reuse)).toEqual([]);
      }
    );

    it.runIf(dialect !== "mysql").each([
      ["refuses it where the key states what no snapshot records", "stating"],
      ["records it where the key is a plain one", "plain"],
    ] as const)(
      "a file creating a table whose body declares a unique key: %s",
      async (_case, key) => {
        await dbSync(true);
        const tags = `${SLUG}_tags`;
        // PostgreSQL: NULLs that do not count as distinct; SQLite: a descending key.
        const stating =
          dialect === "postgresql"
            ? `UNIQUE NULLS NOT DISTINCT (${q("label")})`
            : `UNIQUE (${q("label")} DESC)`;
        const create = `CREATE TABLE ${q(tags)} (${q("id")} varchar(36) PRIMARY KEY, ${q("label")} varchar(64), CONSTRAINT ${q(`${tags}_label_uq`)} ${key === "stating" ? stating : `UNIQUE (${q("label")})`})`;
        // The table already there, made by the file's own statement.
        await query(create);
        try {
          const text = await withUp(two, [create]);
          await writeFile(sqlPath(two), text);
          await rehash(two, text);
          await retarget(two, [TABLE, tags]);

          if (key === "plain") {
            await migrate();
            expect(await ledger(two)).toEqual([
              { status: "applied", statementsExecuted: 0 },
            ]);
            return;
          }
          const error = await refusal();
          expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
          expect(error.publicMessage).toContain(
            `CREATE TABLE ${q(tags)} (not shown by its snapshot)`
          );
          expect(await ledger(two)).toEqual([]);
        } finally {
          await query(`DROP TABLE IF EXISTS ${q(tags)}`);
        }
      }
    );

    it.runIf(dialect === "postgresql").each([
      ["refuses it where the key was made by hand not deferrable", "byHand"],
      ["records it where the key is deferred as the file declares", "same"],
    ] as const)(
      "a file adding a column whose key references a table named generated: %s",
      async (_case, made) => {
        await dbSync(true);
        // An unquoted table name that is also a word opening a column constraint. It cannot take
        // the file's prefix or another schema: the case is the bare word itself, and a key into
        // another schema is not one migrate reads as the app's. No other file makes a table of
        // this name; a leftover one is dropped first, and the table is dropped again below.
        try {
          await query("DROP TABLE IF EXISTS generated CASCADE");
          await query("CREATE TABLE generated (id varchar(36) PRIMARY KEY)");
          const inline = `${q("owner")} varchar(36) CONSTRAINT ${q(`${TABLE}_owner_fk`)} REFERENCES generated (id)`;
          const add = `ALTER TABLE ${q(TABLE)} ADD COLUMN ${inline} DEFERRABLE INITIALLY DEFERRED`;
          await query(
            made === "same"
              ? add
              : `ALTER TABLE ${q(TABLE)} ADD COLUMN ${inline}`
          );
          const text = await withUp(two, [add]);
          await writeFile(sqlPath(two), text);
          await rehash(two, text);
          await retarget(two);

          if (made === "same") {
            await migrate();
            expect(await ledger(two)).toEqual([
              { status: "applied", statementsExecuted: 0 },
            ]);
            return;
          }
          const error = await refusal();
          expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
          expect(error.publicMessage).toContain(
            "(the database does not stand as it leaves it)"
          );
          expect(await ledger(two)).toEqual([]);
        } finally {
          await query("DROP TABLE IF EXISTS generated CASCADE");
        }
      }
    );

    it.runIf(dialect === "mysql").each([
      ["records it where the index is a plain one", "plain"],
      ["refuses it where the index states an order", "stating"],
    ] as const)(
      "a file creating a table with an index named nulls: %s",
      async (_case, index) => {
        await dbSync(true);
        const tags = `${SLUG}_tags`;
        const create = `CREATE TABLE ${q(tags)} (${q("id")} varchar(36) PRIMARY KEY, ${q("label")} varchar(64), INDEX nulls (${q("label")}${index === "stating" ? " DESC" : ""}))`;
        await query(create);
        try {
          const text = await withUp(two, [create]);
          await writeFile(sqlPath(two), text);
          await rehash(two, text);
          await retarget(two, [TABLE, tags]);

          if (index === "plain") {
            await migrate();
            expect(await ledger(two)).toEqual([
              { status: "applied", statementsExecuted: 0 },
            ]);
            return;
          }
          const error = await refusal();
          expect(error.code).toBe("NEXTLY_MIGRATION_NOT_PROVEN");
          expect(error.publicMessage).toContain(
            `CREATE TABLE ${q(tags)} (not shown by its snapshot)`
          );
          expect(await ledger(two)).toEqual([]);
        } finally {
          await query(`DROP TABLE IF EXISTS ${q(tags)}`);
        }
      }
    );

    it("runs the edited file whole where the database stands at its start, backfilling the column", async () => {
      const backfill = `UPDATE ${q(TABLE)} SET ${q("summary")} = 'backfilled'`;
      await writeFile(sqlPath(two), await withUp(two, [backfill]));
      await migrate();
      expect(await summaries()).toEqual(["backfilled"]);
      const [row] = await ledger(two);
      expect(row.status).toBe("applied");
      expect(row.statementsExecuted).toBeGreaterThan(0);
    });

    it("runs a pending data-only file and one that drops an index and creates it again", async () => {
      await migrate();
      const target = await targetOf(two);
      const index = target.tables
        .find(table => table.name === TABLE)
        ?.indexes?.find(each => each.columns.length > 0);
      expect(index).toBeDefined();
      const dataOnly = "20261116_120000_000_data_only";
      const rebuild = "20261116_130000_000_rebuild_index";
      const write = async (name: string, up: string[]) => {
        const text = `-- Migration: ${name}\n\n-- UP\n${up.map(s => `${s};\n`).join("")}\n-- DOWN\n`;
        await writeFile(sqlPath(name), text);
        // Starts and ends where `two` ends: the snapshot `two` recorded.
        const file = JSON.parse(await readFile(snapshotPath(two), "utf8")) as {
          migrationHash: string;
        };
        file.migrationHash = computeMigrationHash(text);
        await writeFile(snapshotPath(name), JSON.stringify(file, null, 2));
      };
      await write(dataOnly, [
        `UPDATE ${q(TABLE)} SET ${q("summary")} = 'data-only'`,
      ]);
      const columns = index!.columns.map(q).join(", ");
      const unique = index!.unique ? "UNIQUE " : "";
      await write(rebuild, [
        dialect === "mysql"
          ? `DROP INDEX ${q(index!.name)} ON ${q(TABLE)}`
          : `DROP INDEX ${q(index!.name)}`,
        `CREATE ${unique}INDEX ${q(index!.name)} ON ${q(TABLE)} (${columns})`,
      ]);

      await migrate();
      expect(await summaries()).toEqual(["data-only"]);
      for (const name of [dataOnly, rebuild]) {
        const [row] = await ledger(name);
        expect(row.status, name).toBe("applied");
        expect(row.statementsExecuted, name).toBeGreaterThan(0);
      }
    });
  }
);
