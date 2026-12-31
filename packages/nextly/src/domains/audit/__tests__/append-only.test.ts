/**
 * Nothing but the retention pass deletes an activity or security row, and
 * nothing but erasing a person and renaming a collection edits one.
 *
 * Read over the whole package's source rather than over the routes, the
 * Direct API, the CLI and the agent operations one by one: each of those is
 * code in this tree, so a write any of them could make is a write this scan
 * reads, and a door added later is in the population without being listed.
 *
 * The instrument is `log-writes-scan`; the columns each edit may set come
 * from the docs page an operator grants from (`append-only-docs`), so the
 * code and the published permissions cannot disagree without this failing.
 *
 * What the scan cannot see is said where it is built: code reaching a table
 * without naming it. The database permissions on the page stand against
 * that, and `append-only-grants.integration.test.ts` runs them.
 *
 * @module domains/audit/__tests__/append-only.test
 */
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSource, walk } from "@nextlyhq/module-specifiers/parse-source";
import { getColumns, getTableName, is, Table } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";

import * as mysqlBundle from "../../../schemas/_dialect-bundles/mysql";
import * as postgresBundle from "../../../schemas/_dialect-bundles/postgres";
import * as sqliteBundle from "../../../schemas/_dialect-bundles/sqlite";
import { activityLog, auditLog } from "../../../schemas/audit/postgres";
import {
  jsonSlugColumns,
  renamedSlugColumns,
} from "../../entity-rename/slug-columns";

import {
  DEFAULT_ACTIVITY_MAX_AGE_MS,
  DEFAULT_AGENT_READ_MAX_AGE_MS,
  DEFAULT_AUTH_MAX_AGE_MS,
} from "../retention-config";

import {
  deleteWindowsDays,
  grantedUpdateColumns,
  triggerHeldColumns,
} from "./append-only-docs";

const DAY_MS = 24 * 60 * 60 * 1000;
import { LOG_TABLES } from "../log-tables";

import { LogWritesScan, type LogReference } from "./log-writes-scan";

/** The package's source tree. */
const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The two logs, by their Drizzle tables. */
const LOGS: readonly Table[] = [activityLog, auditLog];
const LOG_NAMES = LOGS.map(table => getTableName(table));

/**
 * The properties every dialect bundle exposes a log under, read from the
 * bundles: a table found by its name in the database, whatever the property
 * it is published as.
 */
const BUNDLE_KEYS: Record<string, string> = Object.fromEntries(
  [postgresBundle, mysqlBundle, sqliteBundle].flatMap(bundle =>
    Object.entries(bundle).flatMap(([key, value]) =>
      is(value, Table) && LOG_NAMES.includes(getTableName(value))
        ? [[key, getTableName(value)] as const]
        : []
    )
  )
);

const scan = new LogWritesScan({
  sqlNames: LOG_NAMES,
  bundleKeys: BUNDLE_KEYS,
});

const { files, references } = scan.scanTree(SRC);

/** A Drizzle property of a log, to its column's name in the database. */
function sqlColumn(table: string, key: string): string {
  const log = LOGS.find(each => getTableName(each) === table);
  const column = log ? getColumns(log)[key] : undefined;
  // A key that is no column is returned as it is, which no grant names.
  return column?.name ?? key;
}

/** Where a reference is, as the lists below name it. */
function placeOf(reference: LogReference): string {
  return `${reference.file} ${reference.use}${reference.to ? ` to ${reference.to}` : ""} ${reference.table ?? "either log"}`;
}

/**
 * The only places that delete or edit either log, each with why. The editors
 * are erasure, which removes a person and keeps the record, and the rename,
 * which `renamesOnlyTheCollection` below reads from the rename's own list.
 */
const EDITORS: Readonly<Record<string, { count: number; why: string }>> = {
  "domains/audit/prune.ts delete either log in pruneTable": {
    count: 1,
    why: "The retention pass: deletes the rows past their configured window, from both logs.",
  },
  "domains/audit/erase-actor-personal-data.ts update activity_log in eraseActorPersonalData":
    {
      count: 1,
      why: "Erasing a deleted staff user: their name and email go, the record stays.",
    },
  "domains/audit/erase-actor-personal-data.ts update audit_log in eraseActorPersonalData":
    {
      count: 2,
      why: "Erasing a deleted staff user: the address and client they connected from, then a plugin row's metadata.",
    },
  "domains/audit/erase-principal.ts update audit_log in erasePrincipalAuditRows":
    {
      count: 4,
      why: "Erasing a person a plugin defines: their address and client, plugin metadata, then their id as actor and as target replaced by a digest.",
    },
};

/** Where a write is, as `EDITORS` names it: the file, the write, the function. */
function writePlace(reference: LogReference): string {
  return `${placeOf(reference)} in ${reference.in}`;
}

/** How many writes each place makes. */
function writeCounts(found: readonly LogReference[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const reference of found) {
    if (!WRITES.has(reference.use)) continue;
    const place = writePlace(reference);
    counts[place] = (counts[place] ?? 0) + 1;
  }
  return counts;
}

/**
 * The writes `EDITORS` doesn't approve: a place it doesn't name, or more
 * writes at one place than it names. Each approved write is counted, so a
 * second write added beside an approved one, in the same function and of
 * the same kind, is refused although its file, kind and table are approved.
 */
function unapprovedWrites(counts: Record<string, number>): string[] {
  return Object.entries(counts)
    .filter(([place, count]) => count > (EDITORS[place]?.count ?? 0))
    .map(
      ([place, count]) => `${place} (${count} of ${EDITORS[place]?.count ?? 0})`
    )
    .sort();
}

/**
 * Each place a log is handed to code this file cannot see into, and why that
 * code only defines, reads or inserts. A new one fails here until someone
 * says what happens to the table there.
 */
const HANDED_ON: Readonly<Record<string, string>> = {
  "domains/audit/audit-log-writer.ts handed-on to an object audit_log":
    "The security writer's target, which it writes through `insertErasureAware`: inserts only (checked below).",
  "services/dashboard/activity-log-service.ts handed-on to an object activity_log":
    "The activity writer's row, handed to `insertErasureAware`: inserts only (checked below).",
  "domains/audit/erase-principal.ts handed-on to an object audit_log":
    "The tables a plugin-defined person's erasure reads and erases, used by `erasePrincipalAuditRows` in this file.",
  "domains/users/services/user-mutation-service.ts handed-on to an object activity_log":
    "The tables a staff user's deletion hands `eraseActorPersonalData`.",
  "domains/users/services/user-mutation-service.ts handed-on to an object audit_log":
    "The tables a staff user's deletion hands `eraseActorPersonalData`.",
  "domains/users/services/user-mutation-service.ts handed-on to a list audit_log":
    "Which erasure tables predate the stamp column, by their property names; `eraseActorPersonalData` only asks whether a table is in it.",
  "domains/users/services/user-mutation-service.ts handed-on to supportsErasure activity_log":
    "Asks which erasure columns the table has before the deletion's transaction: reads the catalog.",
  "domains/users/services/user-mutation-service.ts handed-on to supportsErasure audit_log":
    "Asks which erasure columns the table has before the deletion's transaction: reads the catalog.",
  "domains/entity-rename/slug-columns.ts handed-on to an object activity_log":
    "The rename's list of slug-keyed tables. A collection's activity rows follow its rename, so a row stays readable by whoever may read the collection; only `collection` changes, never who, when, what or which facts (checked below).",
  "domains/schema/extension/extension-columns.ts handed-on to a list audit_log":
    "The core tables a plugin may add a column to: a schema guard.",
  "domains/schema/extension/extension-columns.ts handed-on to a list activity_log":
    "The core tables a plugin may add a column to: a schema guard.",
  "schemas/core-table-names.ts handed-on to a list audit_log":
    "The core tables the schema manages: what migrations create and protect.",
  "schemas/core-table-names.ts handed-on to a list activity_log":
    "The core tables the schema manages: what migrations create and protect.",
  "domains/schema/services/core-table-contributions.ts handed-on to an object audit_log":
    "Each dialect's columns and indexes for the table: its definition.",
  "domains/schema/services/core-table-contributions.ts handed-on to an object activity_log":
    "Each dialect's columns and indexes for the table: its definition.",
  "schemas/audit/postgres.ts handed-on to pgTable audit_log":
    "The table's definition.",
  "schemas/audit/postgres.ts handed-on to pgTable activity_log":
    "The table's definition.",
  "schemas/audit/mysql.ts handed-on to mysqlTable audit_log":
    "The table's definition.",
  "schemas/audit/mysql.ts handed-on to mysqlTable activity_log":
    "The table's definition.",
  "schemas/audit/sqlite.ts handed-on to sqliteTable audit_log":
    "The table's definition.",
  "schemas/audit/sqlite.ts handed-on to sqliteTable activity_log":
    "The table's definition.",
  "schemas/audit/index.ts handed-on to an object audit_log":
    "The loaded dialect's tables, returned to whoever asks for them.",
  "schemas/audit/index.ts handed-on to an object activity_log":
    "The loaded dialect's tables, returned to whoever asks for them.",
  "domains/data/secrets/core-labels.ts handed-on to an object activity_log":
    "The table's labels, which say where its rows may be copied to: declarations a filter reads, never a write.",
  "domains/data/secrets/core-labels.ts handed-on to an object audit_log":
    "The table's labels, which say where its rows may be copied to: declarations a filter reads, never a write.",
  "domains/audit/log-tables.ts handed-on to a list activity_log":
    "The logs' names, which a door that could edit any table asks before it writes, to refuse (`ctx.db.contributed(...).set`).",
  "domains/audit/log-tables.ts handed-on to a list audit_log":
    "The logs' names, which a door that could edit any table asks before it writes, to refuse (`ctx.db.contributed(...).set`).",
  "schemas/_dialect-bundles/postgres.ts handed-on to an export (activityLog) activity_log":
    "The dialect's table bundle publishing the definition.",
  "schemas/_dialect-bundles/postgres.ts handed-on to an export (auditLog) audit_log":
    "The dialect's table bundle publishing the definition.",
  "schemas/_dialect-bundles/mysql.ts handed-on to an export (activityLog) activity_log":
    "The dialect's table bundle publishing the definition.",
  "schemas/_dialect-bundles/mysql.ts handed-on to an export (auditLog) audit_log":
    "The dialect's table bundle publishing the definition.",
  "schemas/_dialect-bundles/sqlite.ts handed-on to an export (activityLog) activity_log":
    "The dialect's table bundle publishing the definition.",
  "schemas/_dialect-bundles/sqlite.ts handed-on to an export (auditLog) audit_log":
    "The dialect's table bundle publishing the definition.",
  "schemas/index.ts handed-on to an export (activityLog) activity_log":
    "The schema index publishing the PostgreSQL definition.",
  "schemas/index.ts handed-on to an export (auditLog) audit_log":
    "The schema index publishing the PostgreSQL definition.",
  "schemas/_dialect-bundles/postgres.relations.ts handed-on to CallExpression activity_log":
    "A relation the query builder reads by.",
  "schemas/_dialect-bundles/mysql.relations.ts handed-on to CallExpression activity_log":
    "A relation the query builder reads by.",
  "schemas/_dialect-bundles/sqlite.relations.ts handed-on to CallExpression activity_log":
    "A relation the query builder reads by.",
};

/** The modules a log is handed to for an insert, which must only insert. */
const INSERT_ONLY_RECEIVERS = [
  "domains/audit/erasure-aware-insert.ts",
  "domains/audit/audit-log-writer.ts",
];

/** The mutating calls a module makes, as `method at line`. */
function mutatingCalls(text: string, file: string): string[] {
  const found: string[] = [];
  walk(parseSource(text, file).program, node => {
    if (
      node.type === "CallExpression" &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      node.callee.property.type === "Identifier" &&
      ["update", "delete", "upsert"].includes(node.callee.property.name)
    ) {
      found.push(`${node.callee.property.name} at ${node.start}`);
    }
  });
  return found;
}

const WRITES = new Set(["update", "delete", "raw-write"]);

describe("only retention deletes and only erasure and a rename edit a log row", () => {
  it("reads the whole source tree, the editors and the writers among it", () => {
    // The population first: a scan that read nothing reports nothing.
    expect(files.length).toBeGreaterThan(2000);
    for (const member of [
      "domains/audit/prune.ts",
      "domains/audit/erase-actor-personal-data.ts",
      "domains/audit/erase-principal.ts",
      "domains/audit/audit-log-writer.ts",
      "domains/entity-rename/slug-columns.ts",
      "services/dashboard/activity-log-service.ts",
      "route-handler/auth-handler.ts",
      "direct-api/nextly.ts",
      "cli/program.ts",
    ]) {
      expect(files).toContain(member);
    }
    // And the two tables found by every spelling it follows.
    expect(Object.values(BUNDLE_KEYS).sort()).toEqual([...LOG_NAMES].sort());
  });

  it("finds a delete or an edit nowhere but in the editors, each counted", () => {
    const counts = writeCounts(references);
    expect(unapprovedWrites(counts)).toEqual([]);
    // And every approved write is still there, so the list cannot outlive
    // what it approves.
    expect(counts).toEqual(
      Object.fromEntries(
        Object.entries(EDITORS).map(([place, { count }]) => [place, count])
      )
    );
  });

  it("edits only the columns the docs grant", () => {
    const granted = grantedUpdateColumns();
    const edits = references.filter(r => r.use === "update");
    expect(edits.length).toBeGreaterThan(0);
    for (const edit of edits) {
      // Unknown columns or an unknown table cannot be checked, and are
      // refused rather than passed.
      expect(edit.table, placeOf(edit)).toBeDefined();
      expect(edit.sets, `${placeOf(edit)}: ${edit.text}`).toBeDefined();
      const allowed = granted.get(edit.table ?? "") ?? new Set<string>();
      for (const key of edit.sets ?? []) {
        expect(
          allowed.has(sqlColumn(edit.table ?? "", key)),
          `${placeOf(edit)} sets ${key}`
        ).toBe(true);
      }
    }
  });

  it("hands a log on only where it is defined, read or inserted", () => {
    const handed = references.filter(r => r.use === "handed-on");
    expect([...new Set(handed.map(placeOf))].sort()).toEqual(
      Object.keys(HANDED_ON).sort()
    );
  });

  it("hands a log to an insert only where the receiver only inserts", () => {
    for (const file of INSERT_ONLY_RECEIVERS) {
      const text = readFileSync(join(SRC, file), "utf8");
      expect(mutatingCalls(text, file), file).toEqual([]);
    }
  });

  it("renames only the collection of an activity row, and no security row", () => {
    // The rename's own lists, the ones it writes from.
    const logEntries = [...renamedSlugColumns(), ...jsonSlugColumns()].filter(
      column => LOG_NAMES.includes(column.table)
    );
    expect(logEntries).toHaveLength(1);
    const [entry] = logEntries;
    expect(entry.table).toBe(getTableName(activityLog));
    expect(entry.onRename).toBe("follow");
    if (entry.onRename !== "follow") return;
    expect(entry.slugColumn).toBe("collection");
    // No column derived from the slug is written beside it.
    expect(entry.derived).toBeUndefined();
    expect(grantedUpdateColumns().get(entry.table)?.has(entry.slugColumn)).toBe(
      true
    );
  });

  it("names the logs a door must refuse an edit of, as the schema names them", () => {
    expect([...LOG_TABLES].sort()).toEqual([...LOG_NAMES].sort());
  });

  it.todo(
    "lists shortening retention or removing rows as deleting the activity log, never always allowed, once the approval list exists"
  );
});

describe("the docs' optional delete windows", () => {
  /**
   * Each log's default windows, in days, from the one place they are set: its
   * own first, then agents' reads' where the log holds them.
   */
  const DEFAULT_DAYS: Record<string, readonly number[]> = {
    activity_log: [
      DEFAULT_ACTIVITY_MAX_AGE_MS / DAY_MS,
      DEFAULT_AGENT_READ_MAX_AGE_MS / DAY_MS,
    ],
    audit_log: [DEFAULT_AUTH_MAX_AGE_MS / DAY_MS],
  };

  it.each(
    LOG_NAMES.flatMap(table =>
      (["PostgreSQL, optional", "MySQL, optional"] as const).map(
        block => [table, block] as const
      )
    )
  )("give %s its default windows (%s)", (table, block) => {
    // Smaller would let the site's user delete records the site still keeps;
    // larger would keep the site from deleting what is past its window.
    expect(deleteWindowsDays(table, block)).toEqual(DEFAULT_DAYS[table]);
  });
});

describe("the docs' MySQL triggers", () => {
  it.each(LOG_NAMES)(
    "hold every column of %s the PostgreSQL grants do not let change",
    name => {
      // Read from the MySQL schema, which is the one the trigger runs on, so
      // a column added to the table and not to the trigger fails here rather
      // than staying editable on MySQL.
      const table = (Object.values(mysqlBundle) as unknown[]).find(
        (value): value is Table =>
          is(value, Table) && getTableName(value) === name
      );
      if (table === undefined) throw new Error(`no MySQL table ${name}`);
      const columns = Object.values(getColumns(table)).map(c => c.name);
      const editable = grantedUpdateColumns().get(name) ?? new Set<string>();
      expect([...triggerHeldColumns(name)].sort()).toEqual(
        columns.filter(column => !editable.has(column)).sort()
      );
      // Every editable column is a real one.
      for (const column of editable) expect(columns).toContain(column);
    }
  );
});

describe("the scan, on a source planted for it", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /**
   * Scan a tree holding `code` (one `clear-log.ts`, or files by name under
   * `domains/planted/`), through the same instrument.
   */
  function scanPlanted(code: string | Record<string, string>): LogReference[] {
    const files = typeof code === "string" ? { "clear-log.ts": code } : code;
    const root = mkdtempSync(join(tmpdir(), "nextly-append-only-"));
    roots.push(root);
    // A name holding a `/` is a path from the source root, so a file can be
    // planted where a real one lives; any other is under `domains/planted/`.
    const pathOf = (name: string) =>
      name.includes("/") ? name : `domains/planted/${name}`;
    for (const [name, text] of Object.entries(files)) {
      const path = join(root, ...pathOf(name).split("/"));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    const result = scan.scanTree(root);
    // The control's own population: every planted file was read.
    expect(result.files.sort()).toEqual(Object.keys(files).map(pathOf).sort());
    return result.references.filter(
      r => WRITES.has(r.use) || r.use === "handed-on"
    );
  }

  it("sees a Drizzle update of the activity log", () => {
    expect(
      scanPlanted(
        `import { activityLog } from "../../schemas";
         export async function clear(db) {
           await db.update(activityLog).set({ action: "x" });
         }`
      ).map(placeOf)
    ).toEqual(["domains/planted/clear-log.ts update activity_log"]);
  });

  it("sees a delete through a name bound to the table", () => {
    expect(
      scanPlanted(
        `export async function clear(db, tables) {
           const log = tables.auditLog;
           await db.delete(log);
         }`
      ).map(placeOf)
    ).toEqual(["domains/planted/clear-log.ts delete audit_log"]);
  });

  it("sees an adapter's delete by the table's name", () => {
    expect(
      scanPlanted(
        `const TABLE = "activity_log";
         export const clear = adapter => adapter.delete(TABLE, { and: [] });`
      ).map(placeOf)
    ).toEqual(["domains/planted/clear-log.ts delete activity_log"]);
  });

  it("sees raw SQL that empties a log", () => {
    expect(
      scanPlanted(
        "export const clear = db => db.execute(sql`TRUNCATE TABLE audit_log`);"
      ).map(r => r.use)
    ).toEqual(["raw-write"]);
  });

  it("sees a statement assembled by concatenation as a write", () => {
    expect(
      scanPlanted(
        `export const clear = db => db.execute(sql.raw("DELETE FROM " + "audit_log"));`
      ).map(placeOf)
    ).toEqual(["domains/planted/clear-log.ts raw-write audit_log"]);
  });

  it("sees a bound name built into a string, and refuses to read through it", () => {
    expect(
      scanPlanted(
        `const T = "activity_log";
         export const clear = db => db.execute(sql.raw("DELETE FROM " + T));
         export const named = prefix => prefix + T;`
      ).map(placeOf)
    ).toEqual([
      "domains/planted/clear-log.ts raw-write activity_log",
      "domains/planted/clear-log.ts handed-on to a concatenation activity_log",
    ]);
  });

  it("sees a log's name exported for another file to delete from", () => {
    // The importer names nothing this scan can resolve on its own, so the
    // export is where the table leaves the file, and it must be named.
    expect(
      scanPlanted({
        "names.ts": `export const LOG_TABLE = "activity_log";`,
        "clear.ts": `import { LOG_TABLE } from "./names";
           export const clear = adapter => adapter.delete(LOG_TABLE, { and: [] });`,
      }).map(placeOf)
    ).toEqual([
      "domains/planted/names.ts handed-on to an export (LOG_TABLE) activity_log",
    ]);
  });

  it("sees a log's table exported under another name", () => {
    expect(
      scanPlanted({
        "alias.ts": `import { auditLog } from "../../schemas";
           export const SECURITY_LOG = auditLog;`,
        "reexport.ts": `export { auditLog as securityLog } from "../../schemas";`,
      })
        .map(placeOf)
        .sort()
    ).toEqual([
      "domains/planted/alias.ts handed-on to an export (SECURITY_LOG) audit_log",
      "domains/planted/reexport.ts handed-on to an export (securityLog) audit_log",
    ]);
  });

  it("sees a log's table exported by destructuring", () => {
    expect(
      scanPlanted(
        `import { schema } from "../../schemas";
         export const { auditLog: SEC } = schema;
         const { activityLog: local } = schema;`
      ).map(placeOf)
    ).toEqual([
      "domains/planted/clear-log.ts handed-on to an export (SEC) audit_log",
    ]);
  });

  it("excuses an expected export by its name, and not another in the same file", () => {
    // The schema index's own re-exports, planted where it lives, with one
    // more under a new name: the list names the first two and not the third.
    const planted = scanPlanted({
      "schemas/index.ts": `export { auditLog, activityLog } from "./audit/postgres";
         export { auditLog as securityLog } from "./audit/postgres";`,
    });
    expect(planted.map(placeOf).filter(place => !(place in HANDED_ON))).toEqual(
      ["schemas/index.ts handed-on to an export (securityLog) audit_log"]
    );
    // The control: the expected two were seen, and excused by name.
    expect(
      planted
        .map(placeOf)
        .filter(place => place in HANDED_ON)
        .sort()
    ).toEqual([
      "schemas/index.ts handed-on to an export (activityLog) activity_log",
      "schemas/index.ts handed-on to an export (auditLog) audit_log",
    ]);
  });

  it("sees a table read by the name it is published under", () => {
    expect(
      scanPlanted(
        `export const clear = (db, tables) => db.delete(tables["auditLog"]);
         export const table = tables => Reflect.get(tables, "activityLog");`
      ).map(placeOf)
    ).toEqual([
      "domains/planted/clear-log.ts delete audit_log",
      "domains/planted/clear-log.ts handed-on to get activity_log",
    ]);
  });

  it("refuses a second write beside an approved one, of the same kind and in the same function", () => {
    // The retention pass's own delete, planted where it lives, and one more
    // of the same kind in the same function.
    const planted = scanPlanted({
      "domains/audit/prune.ts": `const ACTIVITY_TABLE = "activity_log";
         const AUTH_TABLE = "audit_log";
         async function pruneTable(deps, table) {
           await deps.adapter.delete(table, { and: [] });
           await deps.adapter.delete(table, { and: [] });
         }
         export const prune = (deps, trail) =>
           pruneTable(deps, trail === "activity" ? ACTIVITY_TABLE : AUTH_TABLE);`,
    });
    expect(unapprovedWrites(writeCounts(planted))).toEqual([
      "domains/audit/prune.ts delete either log in pruneTable (2 of 1)",
    ]);
  });

  it("counts an approved place's writes, and refuses one more than it names", () => {
    // Erasure's four updates in its own function, and a fifth.
    const update = (set: string) =>
      `await db.update(auditLog).set({ ${set}: null }).where(x);`;
    const planted = scanPlanted({
      "domains/audit/erase-principal.ts": `export async function erasePrincipalAuditRows(db, auditLog) {
           ${update("ipAddress")} ${update("metadata")}
           ${update("actorPrincipalId")} ${update("targetPrincipalId")}
           ${update("metadata")}
         }
         export const erase = (db, tables) =>
           erasePrincipalAuditRows(db, tables.auditLog);`,
    });
    expect(unapprovedWrites(writeCounts(planted))).toEqual([
      "domains/audit/erase-principal.ts update audit_log in erasePrincipalAuditRows (5 of 4)",
    ]);
  });

  it("sees raw SQL in any case", () => {
    expect(
      // A file each, so neither spelling is read because the other is there.
      scanPlanted({
        "lower.ts": `export const clear = db => db.execute("delete from audit_log");`,
        "upper.ts": `export const empty = db => db.execute("TRUNCATE TABLE AUDIT_LOG");`,
      })
        .map(r => `${r.file} ${r.use}`)
        .sort()
    ).toEqual([
      "domains/planted/lower.ts raw-write",
      "domains/planted/upper.ts raw-write",
    ]);
  });

  it("keeps a table's binding through a cast", () => {
    expect(
      scanPlanted(
        `import { auditLog } from "../../schemas";
         export async function clear(db) {
           const t = (auditLog as unknown as Table)!;
           await db.update(t).set({ kind: "x" });
         }`
      ).map(placeOf)
    ).toEqual(["domains/planted/clear-log.ts update audit_log"]);
  });

  it("follows a bound name into raw SQL", () => {
    expect(
      scanPlanted(
        "export async function clear(db, tables) {\n" +
          "  const target = tables.auditLog;\n" +
          "  await db.execute(sql`DELETE FROM ${target} WHERE true`);\n" +
          "}"
      ).map(r => r.use)
    ).toEqual(["raw-write"]);
  });

  it("follows a table into a parameter with a default, and hands it on into one it cannot follow", () => {
    expect(
      scanPlanted(
        `function clear(db, log = fallback) { return db.delete(log); }
         function wipe(db, { log }) { return db.delete(log); }
         export const run = (db, tables) => {
           clear(db, tables.auditLog);
           wipe(db, tables.activityLog);
         };`
      )
        .map(placeOf)
        .sort()
    ).toEqual([
      "domains/planted/clear-log.ts delete audit_log",
      "domains/planted/clear-log.ts handed-on to wipe activity_log",
    ]);
  });

  it("stops at a parameter that shadows a bound name", () => {
    // The file binds `log` to the security log; `clear` declares a `log` of
    // its own, which every call fills with another table.
    expect(
      scanPlanted(
        `const log = tables.auditLog;
         function clear(db, log) { return db.delete(log); }
         export const run = (db, tables) => clear(db, tables.users);`
      ).filter(r => WRITES.has(r.use))
    ).toEqual([]);
  });

  it("sees a table-driven entry naming a log", () => {
    expect(
      scanPlanted(
        `export const WIPED = [{ table: "audit_log", onRename: "end" }];`
      ).map(placeOf)
    ).toEqual([
      "domains/planted/clear-log.ts handed-on to an object audit_log",
    ]);
  });

  it("reads the columns an edit sets", () => {
    const [edit] = scanPlanted(
      `export async function erase(db, tables) {
         const { activityLog } = tables;
         await db.update(activityLog).set({ userName: null, ...(x ? { action: "y" } : {}) });
       }`
    );
    expect(edit.sets?.sort()).toEqual(["action", "userName"]);
  });

  it("says nothing of a file that reads and inserts", () => {
    expect(
      scanPlanted(
        `export async function record(db, tables) {
           await db.insert(tables.activityLog).values({});
           return db.select().from(tables.auditLog);
         }`
      )
    ).toEqual([]);
  });
});
