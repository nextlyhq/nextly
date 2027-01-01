/**
 * Collections and Singles removed from code, staged in the suite's own
 * database, for the removed-from-code spec.
 *
 * An entity is removed from code when its registry row says the app's code
 * defines it and the running configuration does not declare its slug. No
 * request makes one: the configuration is fixed for the whole run, and
 * changing it would restart the server under every other spec. So a removed
 * entity is staged as a deploy leaves one, by copying a declared entity's
 * registry row under a slug the configuration does not declare, with the
 * tables, migration files and ledger rows each state needs:
 *
 * - `kept`: its tables exist and no migration drops it;
 * - `pending`: its tables exist and an unapplied migration file drops it;
 * - `half`: an applied migration dropped its main table (the ledger records
 *   the file as applied, the table is gone) and its registry row remains;
 * - `stopped`: an attempt to apply the migration that drops it failed outside
 *   a transaction, before it dropped anything;
 * - `unfinished`: as `half`, with the applied snapshots that record the drop;
 * - `lost`: its main table is gone and no migration drops it;
 * - `lostpending`: as `lost`, with an unapplied migration file that drops it.
 *
 * The guard rails, as in `release-states.ts`: it writes only to the suite's
 * throwaway `e2e.db` and to migration files named by this run, every write is
 * checked to have changed what it meant to, and {@link unstageRemovedEntities}
 * removes all of it.
 *
 * @module e2e/tests/support/removed-from-code
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, type APIRequestContext } from "@playwright/test";

import { oweMigrationsOf } from "../../support/owed-migrations.mjs";

import { createEntry, expectOk } from "./runtime-collection";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The suite's own database, never the one `pnpm dev:app` uses. */
const E2E_DB = path.resolve(HERE, "../../../apps/playground/data/e2e.db");

/** The playground's `db.migrationsDir`, which the server reads per request. */
const MIGRATIONS_DIR = path.resolve(
  HERE,
  "../../../apps/playground/src/db/migrations"
);

/** Where a migration's snapshot stands, beside the migration files. */
const META_DIR = path.join(MIGRATIONS_DIR, "meta");

export const REMOVED_STATES = [
  "kept",
  "pending",
  "half",
  "stopped",
  "unfinished",
  "lost",
  "lostpending",
] as const;

export type RemovedState = (typeof REMOVED_STATES)[number];

/** What each state is staged with beside its registry rows. */
const STAGED_WITH: Record<
  RemovedState,
  {
    /** Whether its tables are there. */
    tables: boolean;
    /** What the ledger says of the file dropping them; absent where no file does. */
    drop?: "pending" | "applied" | "failed";
    /** Whether the applied snapshots record the drop. */
    recorded?: true;
  }
> = {
  kept: { tables: true },
  pending: { tables: true, drop: "pending" },
  half: { tables: false, drop: "applied" },
  stopped: { tables: true, drop: "failed" },
  unfinished: { tables: false, drop: "applied", recorded: true },
  lost: { tables: false },
  lostpending: { tables: false, drop: "pending" },
};

/** Whether `state` leaves the entity's tables, so its entries are listed. */
export function keepsTables(state: RemovedState): boolean {
  return STAGED_WITH[state].tables;
}

export interface StagedEntity {
  slug: string;
  /** The name the admin shows for it. */
  label: string;
  table: string;
}

export interface StagedState {
  state: RemovedState;
  collection: StagedEntity & { entryId: string };
  single: StagedEntity;
  /** The migration file dropping both, where the state has one. */
  migration?: string;
}

export interface StagedRun {
  states: StagedState[];
  /** Everything to remove afterwards. */
  files: string[];
  eventIds: string[];
  /**
   * The outermost folder staging created on the way to the migrations folder,
   * if any, to remove again with what it made inside it.
   */
  createdDir: string | undefined;
  /** Whether staging created the snapshots' folder, to remove it again. */
  createdMeta: boolean;
}

function open(): DatabaseSync {
  const db = new DatabaseSync(E2E_DB);
  // The dev server holds the same file: wait for its lock rather than fail.
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

const quote = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** The registry row's table name for `slug`. */
function tableOf(db: DatabaseSync, registry: string, slug: string): string {
  const row = db
    .prepare(`SELECT table_name FROM ${registry} WHERE slug = ?`)
    .get(slug) as { table_name?: string } | undefined;
  expect(row?.table_name, `${registry} row for ${slug}`).toBeTruthy();
  return row!.table_name!;
}

/** Whether `table` exists in this database. */
function tableExists(db: DatabaseSync, table: string): boolean {
  return (
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table) !== undefined
  );
}

/**
 * The table a collection or Single keeps its values per language in, beside
 * its main table: every text field is stored there, so a copy of the main
 * table alone holds no values.
 */
const localesOf = (table: string): string => `${table}_locales`;

/**
 * Move the stored schema version's `seq`, as every writer of registry rows
 * does once its rows are written: a migration file, `nextly migrate`, another
 * copy of the app. A server re-reads the registry it holds only when `seq`
 * moves (`domains/schema/stored-schema-seq.ts`), so rows written without it
 * would stay unseen by the running suite's server until it restarted, which
 * is what a deploy of the edited configuration does and this cannot.
 *
 * The statement a migration file carries for SQLite, as
 * `schemaVersionStoreSql` in `domains/schema/schema-version.ts` writes it.
 */
function moveSchemaSeq(db: DatabaseSync): void {
  const now = "CAST(strftime('%s', 'now') AS INTEGER)";
  const { changes } = db
    .prepare(
      `INSERT INTO "nextly_meta" ("key", "value", "updated_at") ` +
        `VALUES ('schema_version', '{"migration":null,"seq":1}', ${now}) ` +
        `ON CONFLICT ("key") DO UPDATE SET "value" = json_object(` +
        `'migration', json_extract("nextly_meta"."value", '$.migration'), ` +
        `'seq', COALESCE(json_extract("nextly_meta"."value", '$.seq'), 0) + 1), ` +
        `"updated_at" = ${now}`
    )
    .run();
  expect(changes, "moving the stored schema version").toBe(1);
}

/** The slugs the server lists in one registry, as the admin's lists read it. */
async function listedSlugs(
  api: APIRequestContext,
  registry: "collections" | "singles"
): Promise<string[]> {
  const listed = await api.get(`/admin/api/${registry}?limit=500`);
  await expectOk(listed, `listing the ${registry}`);
  const { items } = (await listed.json()) as {
    items: Array<{ slug?: string; name?: string }>;
  };
  return items.map(item => item.slug ?? item.name ?? "");
}

/**
 * Wait until the server lists every one of `slugs`. A server reads the stored
 * version at most every couple of seconds, so a list read straight after the
 * write can still be the one from before it, and an admin page drawn from
 * that list keeps it.
 */
async function untilListed(
  api: APIRequestContext,
  slugs: { collections: string[]; singles: string[] }
): Promise<void> {
  for (const registry of ["collections", "singles"] as const) {
    await expect
      .poll(
        async () => {
          const listed = await listedSlugs(api, registry);
          return slugs[registry].filter(slug => listed.includes(slug));
        },
        { message: `the staged ${registry} listed`, timeout: 15_000 }
      )
      .toEqual(slugs[registry]);
  }
}

/** The staged collections' and Singles' slugs. */
function slugsOf(staged: StagedRun): {
  collections: string[];
  singles: string[];
} {
  return {
    collections: staged.states.map(state => state.collection.slug),
    singles: staged.states.map(state => state.single.slug),
  };
}

/**
 * Copy `from`'s registry row as a new code-defined row, `overrides` replacing
 * columns by name. Every other column is copied as it is, so the row is one a
 * deploy of the earlier configuration would have written.
 */
function copyRegistryRow(
  db: DatabaseSync,
  registry: "dynamic_collections" | "dynamic_singles",
  from: string,
  overrides: Record<string, string | number | null>
): void {
  const columns = (
    db.prepare(`PRAGMA table_info(${registry})`).all() as Array<{
      name: string;
    }>
  ).map(column => column.name);
  const values: Array<string | number | null> = [];
  const select = columns.map(column => {
    if (column in overrides) {
      values.push(overrides[column]);
      return "?";
    }
    return quote(column);
  });
  const { changes } = db
    .prepare(
      `INSERT INTO ${registry} (${columns.map(quote).join(", ")}) ` +
        `SELECT ${select.join(", ")} FROM ${registry} WHERE slug = ?`
    )
    .run(...values, from);
  expect(changes, `copying the ${from} row`).toBe(1);
}

/** The listing's wait, which a test of the staging's own cleanup stands in for. */
type ListingWait = (
  api: APIRequestContext,
  slugs: { collections: string[]; singles: string[] }
) => Promise<void>;

/**
 * Stage a collection and a Single removed from code in each state.
 *
 * The collection is a copy of `tags` holding one entry; the Single a copy of
 * `landing-page` holding its document, both with the row source `code`.
 *
 * A staging that fails part way, its wait for the listing included, undoes
 * what it wrote before it throws: its caller never receives the run, so the
 * caller's own cleanup has nothing to undo.
 */
export async function stageRemovedEntities(
  api: APIRequestContext,
  run: string,
  options: { untilListed?: ListingWait } = {}
): Promise<StagedRun> {
  // The documents the copies start from: an entry, and the Single's document,
  // which its first read creates.
  const entryId = await createEntry(api, "tags", {
    title: `Removed tag ${run}`,
    slug: `removed-tag-${run}`,
  });
  await expectOk(
    await api.get("/admin/api/singles/landing-page?status=all"),
    "reading the landing page"
  );

  const staged: StagedRun = {
    states: [],
    files: [],
    eventIds: [],
    createdDir: await mkdir(MIGRATIONS_DIR, { recursive: true }),
    createdMeta: false,
  };
  try {
    await writeStaged(staged, run, entryId);
    await (options.untilListed ?? untilListed)(api, slugsOf(staged));
  } catch (error) {
    await unstageRemovedEntities(staged);
    throw error;
  }
  return staged;
}

/** Record how an attempt to apply `filename` ended, as `nextly migrate` does. */
function recordAttempt(
  db: DatabaseSync,
  staged: StagedRun,
  filename: string,
  status: "applied" | "failed",
  content: string
): void {
  const id = randomUUID();
  const now = Date.now();
  const { changes } = db
    .prepare(
      "INSERT INTO nextly_schema_events (id, event_type, status, source, filename, sha256, started_at, ended_at) " +
        "VALUES (?, 'file_apply', ?, 'cli-migrate', ?, ?, ?, ?)"
    )
    .run(
      id,
      status,
      filename,
      createHash("sha256").update(content).digest("hex"),
      now,
      now
    );
  expect(changes, `recording ${filename} as ${status}`).toBe(1);
  staged.eventIds.push(id);
}

/**
 * The two applied snapshots `migration`'s drop is recorded by: one just before
 * it that holds the staged entities, and its own, which no longer does.
 */
async function recordDropped(
  db: DatabaseSync,
  staged: StagedRun,
  { collection, single }: StagedState,
  migration: string
): Promise<void> {
  const base = migration.replace(/\.sql$/, "");
  // The same time stamp and "before" ahead of "removed", so it sorts just before the drop.
  const before = base.replace("_e2e_removed_", "_e2e_before_removed_");
  // A snapshot is removed by its name alone, so both names are owed.
  await oweMigrationsOf(before);
  await oweMigrationsOf(base);
  const made = await mkdir(META_DIR, { recursive: true });
  if (made !== undefined) staged.createdMeta = true;
  const declared = (slug: string) => ({
    [slug]: { source: "code", settings: { slug, fields: [] } },
  });
  for (const [name, collections, singles] of [
    [before, declared(collection.slug), declared(single.slug)],
    [base, {}, {}],
  ] as const) {
    const file = path.join(META_DIR, `${name}.snapshot.json`);
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        migrationHash: "a".repeat(64),
        snapshot: { tables: [] },
        entities: { collections, singles, fieldGroups: {} },
      }),
      { flag: "wx" }
    );
    staged.files.push(file);
  }
  recordAttempt(db, staged, `${before}.sql`, "applied", "");
}

/** The rows, tables, files and ledger rows of every state, noted in `staged` as each is made. */
async function writeStaged(
  staged: StagedRun,
  run: string,
  entryId: string
): Promise<void> {
  const db = open();
  try {
    const tagsTable = tableOf(db, "dynamic_collections", "tags");
    const landingTable = tableOf(db, "dynamic_singles", "landing-page");

    for (const [index, state] of REMOVED_STATES.entries()) {
      const collection = {
        slug: `rfc_${state}_${run}`,
        // Ending in "s", so the list's plural of it is itself.
        label: `Removed ${state} ${run} pages`,
        table: `dc_rfc_${state}_${run}`,
        entryId,
      };
      const single = {
        slug: `rfc-${state}-banner-${run}`,
        label: `Removed ${state} ${run} banner`,
        table: `single_rfc_${state}_banner_${run}`,
      };
      // Noted before anything is written for it, so a failure part way
      // through still names everything a cleanup must look for.
      const staging: StagedState = { state, collection, single };
      staged.states.push(staging);
      copyRegistryRow(db, "dynamic_collections", "tags", {
        id: randomUUID(),
        slug: collection.slug,
        table_name: collection.table,
        labels: JSON.stringify({
          singular: collection.label,
          plural: collection.label,
        }),
        source: "code",
      });
      copyRegistryRow(db, "dynamic_singles", "landing-page", {
        id: randomUUID(),
        slug: single.slug,
        table_name: single.table,
        label: single.label,
        // Its title alone: the copy is about the notice, not the blocks field.
        fields: JSON.stringify([
          { type: "text", name: "title", label: "Title" },
        ]),
        admin: null,
        source: "code",
      });

      // The main tables, with the entry and the document, where the state has
      // them.
      const { tables, drop, recorded } = STAGED_WITH[state];
      if (tables) {
        db.prepare(
          `CREATE TABLE ${quote(collection.table)} AS SELECT * FROM ${quote(tagsTable)} WHERE id = ?`
        ).run(entryId);
        // The entry's values, kept per language beside the main table.
        if (tableExists(db, localesOf(tagsTable))) {
          db.prepare(
            `CREATE TABLE ${quote(localesOf(collection.table))} AS SELECT * FROM ${quote(localesOf(tagsTable))} WHERE _parent = ?`
          ).run(entryId);
        }
        db.exec(
          `CREATE TABLE ${quote(single.table)} AS SELECT * FROM ${quote(landingTable)}`
        );
        // And the document's, its title among them: without this table the
        // Single's read fails, and its edit screen shows no editor.
        if (tableExists(db, localesOf(landingTable))) {
          db.exec(
            `CREATE TABLE ${quote(localesOf(single.table))} AS SELECT * FROM ${quote(localesOf(landingTable))}`
          );
        }
      }

      if (drop !== undefined) {
        // After every real migration, and unique to this run.
        const migration = `29991231_00000${index}_e2e_removed_${state}_${run}.sql`;
        const file = path.join(MIGRATIONS_DIR, migration);
        // Owed to the run's cleanup before it exists, so a run stopped at any
        // point leaves it to the next reset rather than to a later start.
        await oweMigrationsOf(collection.table);
        const content = [
          // Outside a transaction, so its failed attempt may be partial.
          ...(drop === "failed" ? ["-- nextly:no-transaction"] : []),
          "-- UP",
          `DROP TABLE IF EXISTS ${quote(localesOf(collection.table))};`,
          `DROP TABLE ${quote(collection.table)};`,
          `DROP TABLE IF EXISTS ${quote(localesOf(single.table))};`,
          `DROP TABLE ${quote(single.table)};`,
          "",
          "-- DOWN",
          "SELECT 1;",
          "",
        ].join("\n");
        await writeFile(file, content, { flag: "wx" });
        staged.files.push(file);
        if (drop !== "pending") {
          recordAttempt(db, staged, migration, drop, content);
        }
        if (recorded) await recordDropped(db, staged, staging, migration);
        staging.migration = migration;
      }
    }
    // Once every row is written, so a server that reads the moved version
    // reads all of them.
    moveSchemaSeq(db);
  } finally {
    db.close();
  }
}

/** Remove every row, table and file {@link stageRemovedEntities} made. */
export async function unstageRemovedEntities(
  staged: StagedRun | undefined
): Promise<void> {
  if (staged === undefined) return;
  for (const file of staged.files) await rm(file, { force: true });
  if (staged.createdMeta) await rmdir(META_DIR).catch(() => undefined);
  // Only folders this run made, innermost first, and only while empty.
  if (staged.createdDir !== undefined) {
    for (
      let dir = MIGRATIONS_DIR;
      dir.startsWith(staged.createdDir);
      dir = path.dirname(dir)
    ) {
      await rmdir(dir).catch(() => undefined);
    }
  }
  const db = open();
  try {
    for (const { collection, single } of staged.states) {
      db.prepare("DELETE FROM dynamic_collections WHERE slug = ?").run(
        collection.slug
      );
      db.prepare("DELETE FROM dynamic_singles WHERE slug = ?").run(single.slug);
      db.exec(`DROP TABLE IF EXISTS ${quote(localesOf(collection.table))}`);
      db.exec(`DROP TABLE IF EXISTS ${quote(collection.table)}`);
      db.exec(`DROP TABLE IF EXISTS ${quote(localesOf(single.table))}`);
      db.exec(`DROP TABLE IF EXISTS ${quote(single.table)}`);
    }
    for (const id of staged.eventIds) {
      db.prepare("DELETE FROM nextly_schema_events WHERE id = ?").run(id);
    }
    // So the server forgets the rows too, rather than listing entities whose
    // tables are gone to the specs that run after this one.
    moveSchemaSeq(db);
  } finally {
    db.close();
  }
}

/**
 * What a staging named by `run` has left in the database and the migrations
 * folder: registry rows, tables and migration files carrying its name. Read
 * by name, as every one of them carries the run's, so a cleanup that missed
 * something is seen whichever step it missed.
 */
export async function leftoversOf(run: string): Promise<{
  rows: string[];
  tables: string[];
  files: string[];
}> {
  const db = new DatabaseSync(E2E_DB, { readOnly: true });
  try {
    const named = (sql: string): string[] =>
      (db.prepare(sql).all(`%${run}%`) as Array<{ name: string }>).map(
        row => row.name
      );
    return {
      rows: [
        ...named(
          "SELECT slug AS name FROM dynamic_collections WHERE slug LIKE ?"
        ),
        ...named("SELECT slug AS name FROM dynamic_singles WHERE slug LIKE ?"),
      ],
      tables: named(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE ?"
      ),
      files: [
        ...(await readdir(MIGRATIONS_DIR).catch(() => [])),
        ...(await readdir(META_DIR).catch(() => [])),
      ].filter(name => name.includes(run)),
    };
  } finally {
    db.close();
  }
}

/** The step the notice of one of its entities names for each state, as the admin reads it out. */
export function stepFor(staged: StagedState, entity: StagedEntity): string {
  switch (staged.state) {
    case "kept":
      return `To retire it, run npx nextly migrate:create retire_${entity.slug.replace(/-/g, "_")}, then npx nextly migrate.`;
    case "pending":
      return `Run npx nextly migrate to apply ${staged.migration}.`;
    case "half":
      return "Run npx nextly prune, which lists what remains.";
    case "stopped":
      return `An attempt to apply ${staged.migration}, which retires it, stopped, or is still running. If it stopped, there are two ways on:`;
    case "unfinished":
      return `The migration ${staged.migration} dropped its table, and its retirement is not finished. Run npx nextly migrate to finish it.`;
    case "lost":
    case "lostpending":
      return "Its table was lost outside a migration. Run npx nextly migrate:status, which reports it.";
  }
}
