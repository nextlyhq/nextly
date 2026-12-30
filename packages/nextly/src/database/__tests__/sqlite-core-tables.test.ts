/**
 * The bootstrap DDL must describe the same tables the ORM writes to.
 *
 * `generateSqliteCoreTableStatements` is a hand-maintained transcription of the
 * canonical Drizzle schemas, and nothing derives one from the other: the
 * generated path needs drizzle-kit's push, which needs a TTY, and this DDL
 * exists precisely for the environments where that is unavailable. So the two
 * drift silently, and the failure is not subtle when it lands — Drizzle names
 * every column of a table in an INSERT, so one column missing here is not a
 * column the database does without, it is every write to that table failing
 * with `no column named …`.
 *
 * It had drifted twice: `users` was missing `must_change_password` and `media`
 * was missing `focal_x`, `focal_y` and `sizes`.
 *
 * Columns, and two of their rules: whether each may be empty, and its foreign
 * key's delete rule, since a rule that differs changes what a delete does to
 * other rows on a database built from this DDL. Types and defaults are
 * deliberately out of scope: SQLite's affinity rules make a type comparison
 * mostly noise.
 */
import { getTableConfig } from "drizzle-orm/sqlite-core";
import { describe, expect, it } from "vitest";

import * as sqliteBundle from "../../schemas/_dialect-bundles/sqlite";
import {
  generateSqliteCoreTableStatements,
  sqliteCoreStatementsFor,
} from "../sqlite-core-tables";

/** One table as the canonical Drizzle schema declares it. */
interface SchemaTable {
  columns: Set<string>;
  indexes: { name: string; columns: string[]; unique: boolean }[];
}

/** Column names per table, as the bootstrap DDL declares them. */
function ddlColumns(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  for (const statement of generateSqliteCoreTableStatements()) {
    // Names may hold digits (`sha256`); a pattern of letters alone reads such
    // a column as missing from the DDL, or such a table as absent.
    const table = /CREATE TABLE IF NOT EXISTS "([a-z0-9_]+)"/.exec(
      statement
    )?.[1];
    if (table === undefined) continue;
    tables.set(
      table,
      new Set(
        [
          ...statement.matchAll(/"([a-z0-9_]+)"\s+(?:TEXT|INTEGER|REAL|BLOB)/g),
        ].map(m => m[1])
      )
    );
  }
  return tables;
}

/**
 * Every core SQLite table, read from the dialect bundle rather than parsed.
 *
 * This used to regex the schema SOURCE for `sqliteTable("literal", { ... })`,
 * and that instrument was blind twice over. It could not see a table whose
 * name is COMPUTED — `dynamic_components` is built inside a factory from
 * `STORAGE_FORMAT.registryTable` — and it had already been widened once for a
 * call shape it could not match. Both failures are silent in the same
 * direction: a table the extractor cannot see is absent from every comparison
 * below, so it is not checked against the DDL at all. It passes by absence.
 *
 * The bundle is the right source because it is the same object graph the ORM
 * writes through and `reconcileCore` hands to drizzle-kit, so "what the schema
 * declares" is answered by the schema itself rather than by a pattern that
 * approximates it. It also carries indexes, which source text did not.
 */
function schemaTables(): Map<string, SchemaTable> {
  const tables = new Map<string, SchemaTable>();
  for (const value of Object.values(sqliteBundle)) {
    let config;
    try {
      config = getTableConfig(value as never);
    } catch {
      // Not a table — the bundle also re-exports relations and types.
      continue;
    }
    if (!config?.name) continue;
    tables.set(config.name, {
      columns: new Set(config.columns.map(column => column.name)),
      indexes: config.indexes.map(index => ({
        name: index.config.name,
        // An index may be declared over a SQL EXPRESSION rather than a column,
        // and such an entry carries no name. Dropping it is correct here: the
        // only thing column names are used for below is recognising a
        // single-column UNIQUE that the DDL spells inline, which an expression
        // index can never be.
        columns: index.config.columns
          .map(column => ("name" in column ? column.name : undefined))
          .filter((name): name is string => name !== undefined),
        unique: Boolean(index.config.unique),
      })),
    });
  }
  return tables;
}

/**
 * The rules a column carries that decide what a write or a delete does to a
 * row: whether it may be empty, and the delete rule of the foreign key it
 * holds (`null` where it holds none).
 */
interface ColumnRules {
  nullable: boolean;
  onDelete: string | null;
  /** The table its foreign key points at, where the schema side reads it. */
  references?: string;
}

/** How one column's rules read in a failure message. */
function spellRules(rules: ColumnRules | undefined): string {
  if (rules === undefined) return "absent";
  const empty = rules.nullable ? "may be empty" : "NOT NULL";
  return rules.onDelete === null
    ? empty
    : `${empty}, ON DELETE ${rules.onDelete}`;
}

/**
 * Per table, each column's rules as the bootstrap DDL writes them, primary
 * keys left out, a composite one's columns too. Every column definition here
 * sits on a line of its own and every foreign key is written inline
 * (`REFERENCES "t"("c")`), so one line is one column; a key with no
 * `ON DELETE` takes SQLite's default, `no action`.
 */
function ddlRules(): Map<string, Map<string, ColumnRules>> {
  const tables = new Map<string, Map<string, ColumnRules>>();
  for (const statement of generateSqliteCoreTableStatements()) {
    const table = /CREATE TABLE IF NOT EXISTS "([a-z0-9_]+)"/.exec(
      statement
    )?.[1];
    if (table === undefined) continue;
    const compositeKey = new Set(
      [
        ...(/PRIMARY KEY \(([^)]*)\)/.exec(statement)?.[1] ?? "").matchAll(
          /"([a-z0-9_]+)"/g
        ),
      ].map(m => m[1])
    );
    const columns = new Map<string, ColumnRules>();
    for (const line of statement.split("\n")) {
      const column =
        /^\s*"([a-z0-9_]+)"\s+(?:TEXT|INTEGER|REAL|BLOB)\b(.*)$/.exec(line);
      if (
        column === null ||
        /PRIMARY KEY/.test(column[2]) ||
        compositeKey.has(column[1])
      ) {
        continue;
      }
      const reference =
        /REFERENCES\s+"[a-z0-9_]+"\s*\("[a-z0-9_]+"\)(?:\s+ON DELETE\s+(SET NULL|SET DEFAULT|CASCADE|RESTRICT|NO ACTION))?/.exec(
          column[2]
        );
      columns.set(column[1], {
        nullable: !/NOT NULL/.test(column[2]),
        onDelete:
          reference === null
            ? null
            : (reference[1] ?? "NO ACTION").toLowerCase(),
      });
    }
    tables.set(table, columns);
  }
  return tables;
}

/**
 * Per table, each column's rules as the canonical schema declares them,
 * primary keys left out, a composite one's columns too (the key makes them
 * NOT NULL whatever the column says), read from the dialect bundle as
 * `schemaTables` reads its columns.
 */
function schemaRules(): Map<string, Map<string, ColumnRules>> {
  const tables = new Map<string, Map<string, ColumnRules>>();
  for (const value of Object.values(sqliteBundle)) {
    let config;
    try {
      config = getTableConfig(value as never);
    } catch {
      continue;
    }
    if (!config?.name) continue;
    const keys = new Map<string, { onDelete: string; references: string }>();
    for (const key of config.foreignKeys) {
      const reference = key.reference();
      for (const column of reference.columns) {
        keys.set(column.name, {
          onDelete: key.onDelete ?? "no action",
          references: getTableConfig(reference.foreignTable).name,
        });
      }
    }
    const compositeKey = new Set(
      config.primaryKeys.flatMap(key => key.columns.map(column => column.name))
    );
    const columns = new Map<string, ColumnRules>();
    for (const column of config.columns) {
      if (column.primary || compositeKey.has(column.name)) continue;
      const key = keys.get(column.name);
      columns.set(column.name, {
        nullable: !column.notNull,
        onDelete: key?.onDelete ?? null,
        references: key?.references,
      });
    }
    tables.set(config.name, columns);
  }
  return tables;
}

/**
 * Whether an inline constraint already carries this index.
 *
 * SQLite builds an implicit index for a UNIQUE constraint, so a declaration
 * the DDL spells inline is the same index under a name SQLite chooses. Both
 * spellings appear here: `"email" TEXT NOT NULL UNIQUE` on the column, and
 * `UNIQUE("provider", "provider_account_id")` at the end of the table. Matching
 * on the index NAME alone reports both as missing, and emitting a named index
 * beside them builds a second B-tree over the same columns for every write.
 */
function satisfiedInline(
  index: { columns: string[]; unique: boolean },
  body: string
): boolean {
  if (!index.unique) return false;
  if (index.columns.length === 1) {
    return new RegExp(`"${index.columns[0]}"[^,\n]*UNIQUE`).test(body);
  }
  const composite = index.columns.map(column => `"${column}"`).join(", ");
  return body.includes(`UNIQUE(${composite})`);
}

describe("the SQLite bootstrap DDL", () => {
  const ddl = ddlColumns();
  const schemas = schemaTables();

  /**
   * Tables whose discovery is asserted BY NAME.
   *
   * A size floor is not enough, and that is not hypothetical: the previous
   * source-text extractor matched 38 tables while missing two completely, and
   * every count-based check stayed green. `dynamic_components` is built by a
   * factory from a COMPUTED name, and `nextly_i18n_archive` was the second.
   * Both were invisible to the pattern, so neither was ever compared against
   * the bootstrap DDL.
   *
   * These two are named because they are the ones that were actually missed.
   * A change that stops the bundle walk seeing either fails here, where the
   * message says which, rather than silently narrowing what the rest of this
   * file compares.
   */
  const TABLES_EXPECTED = ["dynamic_components", "nextly_i18n_archive"];

  it("reads back as tables at all", () => {
    // The DDL half is still parsed out of source text, so a parser that
    // quietly matched nothing would make every comparison below vacuously
    // true. The schema half now comes from the bundle, where the failure mode
    // is an empty export rather than a bad pattern; both are floored.
    expect(ddl.size).toBeGreaterThan(10);
    expect(schemas.size).toBeGreaterThan(10);
  });

  it.each(TABLES_EXPECTED)("discovers %s in the schema bundle", table => {
    expect(
      schemas.has(table),
      `the bundle walk did not find ${table}. Every comparison in this file ` +
        "iterates what it found, so a table it cannot see is not checked " +
        "against the bootstrap DDL at all -- it passes by absence."
    ).toBe(true);
  });

  /**
   * Core tables this bootstrap does not create, as measured.
   *
   * Every entry is a GAP, not a decision. A fresh SQLite database built from
   * this fallback has none of them, so anything touching them fails against
   * it — and the fallback exists precisely for the non-TTY case where
   * `pushSchema` could not run, which is where nobody is watching.
   *
   * Listed rather than left implicit for two reasons: the list can only
   * shrink, and a core table with no DDL and no entry here fails this guard
   * rather than someone's first insert. The comparison further down iterates
   * the DDL's own tables, so on its own it catches a column that drifted and
   * never a table that was never written; that is the gap this list closes.
   */
  const NOT_BOOTSTRAPPED = new Set([
    "activity_log",
    // These two were not a decision either: they were INVISIBLE. The schema
    // extractor above could not see a `sqliteTable("t", { ... })` written as a
    // single argument, so neither table reached `schemas` and neither could
    // ever appear in `missing`. Widening the pattern surfaced them, and they
    // are recorded here rather than given DDL in the same change that found
    // them -- transcribing `site_settings` by hand is how this file drifts, and
    // it is the drift this suite exists to catch. Both are real gaps: a
    // database built from this fallback has no general settings and no
    // migration lock.
    "nextly_field_group_lock",
    // The schema lock creates its own table, from the same declaration, the
    // first time anything contends for it; this fallback does not need to.
    "nextly_schema_lock",
    "site_settings",
    "api_keys",
    "audit_log",
    // The deleted-people record guards audit_log's rows, and this fallback
    // builds no audit_log, so it has nothing to guard here.
    "nextly_deleted_principals",
    "email_providers",
    "email_templates",
    "nextly_events",
    // Newly VISIBLE rather than newly missing: the source-text extractor this
    // suite used could not see it, so it was never compared. It is a real gap.
    "nextly_i18n_archive",
    "nextly_meta",
    "nextly_schema_events",
    "nextly_webhook_deliveries",
    "nextly_webhooks",
    "user_field_definitions",
    "user_invite_tokens",
  ]);

  it("creates every core table, or names the ones it does not", () => {
    // Asked in the direction the per-table comparison cannot: that one
    // iterates the DDL's own tables, so a core table absent from the DDL is
    // invisible to it however far its columns drift.
    const missing = [...schemas.keys()].filter(
      table => !ddl.has(table) && !NOT_BOOTSTRAPPED.has(table)
    );

    expect(
      missing,
      `these core tables have no bootstrap DDL: ${missing.join(", ")}. A ` +
        "database created from this fallback will not have them, and every " +
        "query against them fails. Add the DDL, or add the table to " +
        "NOT_BOOTSTRAPPED with the reason."
    ).toEqual([]);
  });

  /**
   * Indexes, for every bootstrapped table.
   *
   * The column comparison cannot see an index: a missing one breaks no insert,
   * it makes a query slow. That is why `nextly_jobs_recent_idx` was declared on
   * all three dialects and created on none, and why this check was scoped to
   * that one table when it was written — the same probe reported dozens of
   * pre-existing omissions and deciding what to do about them was left for
   * later. This is later: 35 of them are now written, so the check is
   * generalized and the scoping comment retired.
   *
   * A single-column UNIQUE index is satisfied by an inline `UNIQUE` on that
   * column, which is how this DDL already spells `users_email_unique` — SQLite
   * creates the same implicit index either way. Matching on the index NAME
   * alone would report four such constraints as missing when they are merely
   * spelled differently, so they are classified rather than counted.
   */
  it.each([...schemaTables().keys()].filter(table => ddlColumns().has(table)))(
    "creates every index the %s schema declares",
    table => {
      const statements = generateSqliteCoreTableStatements();
      const joined = statements.join("\n");
      const body =
        statements.find(statement =>
          statement.includes(`CREATE TABLE IF NOT EXISTS "${table}"`)
        ) ?? "";

      const declared = schemas.get(table)?.indexes ?? [];
      const missing = declared
        .filter(index => !joined.includes(`"${index.name}"`))
        .filter(index => !satisfiedInline(index, body))
        .map(index => index.name);

      expect(
        missing,
        `${table}: the bootstrap DDL never creates ${missing.join(", ")}, so ` +
          "the declaration is decorative on every SQLite database built from it"
      ).toEqual([]);
    }
  );

  it("compares real indexes rather than an empty list", () => {
    // The premise of the check above. If the bundle stopped reporting indexes
    // it would pass for every table while asserting nothing at all.
    const total = [...schemaTables().values()].reduce(
      (sum, table) => sum + table.indexes.length,
      0
    );
    expect(total).toBeGreaterThan(50);
  });

  it("does not carry exclusions for tables that no longer exist", () => {
    // An exclusion outliving its table turns the list above into folklore.
    const stale = [...NOT_BOOTSTRAPPED].filter(table => !schemas.has(table));
    expect(stale).toEqual([]);
  });

  it.each([...ddlColumns().keys()])(
    "declares every column the schema defines for %s",
    table => {
      const declared = schemas.get(table);
      // A table with no canonical `sqliteTable` is one this DDL owns outright;
      // there is nothing to compare it against.
      if (declared === undefined) return;

      const present = ddl.get(table) ?? new Set<string>();
      const missing = [...declared.columns].filter(
        column => !present.has(column)
      );
      expect(
        missing,
        `${table}: the bootstrap DDL omits ${missing.join(", ")}, so every ` +
          "insert naming those columns fails on a database created from it"
      ).toEqual([]);
    }
  );

  /**
   * Each column's nullability and foreign-key delete rule, for every
   * bootstrapped table.
   *
   * The comparison above sees a column that is missing, not one whose rules
   * differ, and a rule decides what a delete does to other rows: a `CASCADE`
   * here where the schema says `SET NULL` deletes, on a database built from
   * this fallback, the rows every other database keeps.
   */
  it.each([...ddlRules().keys()])(
    "declares each column's rules as the schema does for %s",
    table => {
      const declared = schemaRules().get(table);
      // A table with no canonical `sqliteTable` has nothing to compare against.
      if (declared === undefined) return;
      const written = ddlRules().get(table) ?? new Map<string, ColumnRules>();
      // A key to a table this DDL never creates (one NOT_BOOTSTRAPPED names)
      // is left out of it on purpose: SQLite would refuse every write naming
      // a row there. So the schema's key to such a table is compared as none.
      const created = ddlRules();
      const expected = (rules: ColumnRules): ColumnRules =>
        rules.references !== undefined && !created.has(rules.references)
          ? { nullable: rules.nullable, onDelete: null }
          : rules;
      const differing = [...declared]
        .map(([column, rules]) => [column, expected(rules)] as const)
        .filter(([column, rules]) => {
          const ddl = written.get(column);
          // A missing column is the comparison above's to report.
          return (
            ddl !== undefined &&
            (ddl.nullable !== rules.nullable || ddl.onDelete !== rules.onDelete)
          );
        })
        .map(
          ([column, rules]) =>
            `${column}: the schema says ${spellRules(rules)}, the DDL ` +
            spellRules(written.get(column))
        );
      expect(
        differing,
        `${table}: the bootstrap DDL's rules differ from the schema's`
      ).toEqual([]);
    }
  );

  it("compares real rules rather than empty maps", () => {
    // The premise of the check above: a parser that read no references, or a
    // bundle walk that found no foreign keys, would pass every table while
    // asserting nothing. So the two columns whose rules matter most are read
    // back from both sides, and the totals are floored.
    for (const rules of [ddlRules(), schemaRules()]) {
      expect(spellRules(rules.get("media")?.get("uploaded_by"))).toBe(
        "may be empty, ON DELETE set null"
      );
      expect(spellRules(rules.get("media_folders")?.get("created_by"))).toBe(
        "may be empty, ON DELETE set null"
      );
      const keys = [...rules.values()].flatMap(columns =>
        [...columns.values()].filter(column => column.onDelete !== null)
      );
      expect(keys.length).toBeGreaterThan(20);
    }
  });

  /**
   * What a replay over an EXISTING database may run.
   *
   * The field-group registry has two spellings and readers prefer the legacy
   * one whenever it is present, so creating it beside a migrated registry
   * points every reader at an empty table. The CREATE TABLE is therefore never
   * replayed, while the indexes are — retargeted, because a migrated
   * installation still needs them reconciled.
   */
  describe("the statements for one database", () => {
    const LEGACY = "dynamic_components";
    const MIGRATED = "dynamic_field_groups";

    const forReplay = (registryTable: string) =>
      sqliteCoreStatementsFor({ registryTable, mayCreateRegistryTable: false });
    const forFresh = (registryTable: string) =>
      sqliteCoreStatementsFor({ registryTable, mayCreateRegistryTable: true });

    const creates = (statements: string[], table: string) =>
      statements.some(statement =>
        statement.includes(`CREATE TABLE IF NOT EXISTS "${table}"`)
      );
    const indexesOn = (statements: string[], table: string) =>
      statements.filter(statement => statement.includes(`ON "${table}" (`));

    it("creates the registry only on a fresh, un-migrated database", () => {
      expect(creates(forFresh(LEGACY), LEGACY)).toBe(true);
    });

    /**
     * The dangerous statement, and the reason it is unconditional rather than
     * gated on a probe: a rename landing between the probe and the replay puts
     * the empty legacy table back, and the exclusion that would prevent it
     * cannot be held here.
     */
    it("never creates the registry on a replay, migrated or not", () => {
      expect(creates(forReplay(LEGACY), LEGACY)).toBe(false);
      expect(creates(forReplay(MIGRATED), LEGACY)).toBe(false);
    });

    it("does not create the legacy registry for a migrated fresh database", () => {
      expect(creates(forFresh(MIGRATED), LEGACY)).toBe(false);
    });

    /**
     * Retargeted rather than dropped. An installation created by the older
     * fallback has none of the five, and the rename carries that gap across —
     * so dropping them would mean the migrated registry is never reconciled.
     */
    it("retargets the registry's indexes to the table in use", () => {
      const statements = forReplay(MIGRATED);
      expect(indexesOn(statements, MIGRATED).length).toBe(5);
      expect(indexesOn(statements, LEGACY).length).toBe(0);
    });

    it("keeps the declared index names, which the migration retains", () => {
      const statements = forReplay(MIGRATED);
      expect(
        statements.some(s => s.includes('"dynamic_components_source_idx"'))
      ).toBe(true);
    });

    it("leaves the legacy spelling alone when that is what is in use", () => {
      expect(indexesOn(forReplay(LEGACY), LEGACY).length).toBe(5);
    });

    /** Nothing outside the registry is touched by either option. */
    it("narrows nothing else", () => {
      const full = generateSqliteCoreTableStatements();
      const replay = forReplay(LEGACY);
      const removed = full.filter(s => !replay.includes(s));
      expect(removed.length).toBe(1);
      expect(removed[0]).toContain(`CREATE TABLE IF NOT EXISTS "${LEGACY}"`);
    });
  });
});
