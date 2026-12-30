/**
 * The refusal of a plugin whose declared table its own modules do not leave behind, judged from
 * the modules' UP statements in the order they run, before any of them runs.
 *
 * Each case names the property that separates the rule from a plausible broken one: a table
 * created and then dropped or renamed away is missing although a CREATE names it, a table created
 * under another name and renamed to the declared one is not, and a SQLite rebuild of a table
 * (dropped, then its twin renamed back) leaves it in place.
 */
import { describe, expect, it } from "vitest";

import { toCliError } from "../../../../../cli/errors/from-thrown";
import type { SupportedDialect } from "../../../../../database/schema-registry";
import type { SchemaOwner } from "../../../extension/types";
import { assertDeclaredTablesProduced } from "../declared-tables";
import type { PluginMigrationSet } from "../plugin-migration-sets";
import type { PluginMigration } from "../plugin-migration";

const A = "@acme/pa";
const B = "@acme/pb";

/** A module whose UP is `up` on every dialect: only its statements are read here. */
function moduleOf(name: string, up: readonly string[]): PluginMigration {
  const dialect = { up: [...up], down: [] };
  const empty = { tables: [] };
  return {
    name,
    schemaVersion: 1,
    checksum: "unread",
    dialects: { postgresql: dialect, mysql: dialect, sqlite: dialect },
    snapshot: { postgresql: empty, mysql: empty, sqlite: empty },
    before: { postgresql: empty, mysql: empty, sqlite: empty },
  };
}

/** One plugin's set of modules. */
const setOf = (
  pluginName: string,
  migrations: readonly PluginMigration[]
): PluginMigrationSet => ({ pluginName, pluginVersion: "1.0.0", migrations });

/** The compiled schema's owners: each table and the plugin (or the app) declaring it. */
function ownersOf(entries: ReadonlyArray<[string, string | "app"]>): {
  owners: Map<string, SchemaOwner>;
} {
  return {
    owners: new Map(
      entries.map(([table, owner]): [string, SchemaOwner] => [
        table,
        owner === "app" ? { kind: "app" } : { kind: "plugin", id: owner },
      ])
    ),
  };
}

/** What the check throws for these declarations and modules, or undefined where it lets them run. */
function refusalOf(
  declared: ReturnType<typeof ownersOf>,
  sets: readonly PluginMigrationSet[],
  dialect: SupportedDialect = "postgresql"
): unknown {
  try {
    assertDeclaredTablesProduced(declared, sets, dialect);
    return undefined;
  } catch (error) {
    return error;
  }
}

const createNotes = "CREATE TABLE pa__notes (id varchar(36) PRIMARY KEY)";
const createTags = "CREATE TABLE pa__tags (id varchar(36) PRIMARY KEY)";

describe("assertDeclaredTablesProduced", () => {
  it("refuses a declared table no module creates, naming the plugin, the table and the module to generate", () => {
    const refused = refusalOf(
      ownersOf([
        ["pa__notes", A],
        ["pa__tags", A],
      ]),
      [setOf(A, [moduleOf("001_notes", [createNotes])])]
    );

    expect(refused).toMatchObject({
      code: "PLUGIN_MIGRATIONS_UNAVAILABLE",
      logContext: { plugin: A, tables: ["pa__tags"] },
    });
    expect((refused as Error).message).toBe(
      `Plugin "${A}" declares the table pa__tags, which none of its migration modules creates. Nothing was run: a later module, the plugin's own or a dependent plugin's, would fail on the missing table. Generate a module for it with \`nextly migrate:create --plugin <entry>\`, then run again.`
    );
  });

  it("reads in a terminal as what is wrong, why nothing ran, and the module to generate", () => {
    const told = toCliError(
      refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [moduleOf("001_notes", [createNotes])]),
      ])
    );

    expect({
      code: told.code,
      what: told.what,
      why: told.why,
      next: told.next,
    }).toEqual({
      code: "PLUGIN_MIGRATIONS_UNAVAILABLE",
      what: `Plugin "${A}" declares the table pa__tags, which none of its migration modules creates.`,
      why: "Nothing was run: a later module, the plugin's own or a dependent plugin's, would fail on the missing table.",
      next: "Generate a module for it with `nextly migrate:create --plugin <entry>`, then run again.",
    });
  });

  it("lets a plugin run whose modules together create every table it declares", () => {
    expect(
      refusalOf(
        ownersOf([
          ["pa__notes", A],
          ["pa__tags", A],
        ]),
        [
          setOf(A, [
            moduleOf("001_notes", [createNotes]),
            moduleOf("002_tags", [createTags]),
          ]),
        ]
      )
    ).toBeUndefined();
  });

  it("counts a table created under another name and renamed to the declared one", () => {
    expect(
      refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_labels", [
            "CREATE TABLE pa__labels (id varchar(36) PRIMARY KEY)",
          ]),
          moduleOf("002_rename", ["ALTER TABLE pa__labels RENAME TO pa__tags"]),
        ]),
      ])
    ).toBeUndefined();
  });

  it("refuses a declared table a later module drops", () => {
    expect(
      refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_tags", [createTags]),
          moduleOf("002_gone", ["DROP TABLE pa__tags"]),
        ]),
      ])
    ).toMatchObject({ logContext: { plugin: A, tables: ["pa__tags"] } });
  });

  it("refuses a declared table a later module renames away", () => {
    expect(
      refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_tags", [createTags]),
          moduleOf("002_away", ["ALTER TABLE pa__tags RENAME TO pa__labels"]),
        ]),
      ])
    ).toMatchObject({ logContext: { plugin: A, tables: ["pa__tags"] } });
  });

  it("keeps a table a later module rebuilds on SQLite, dropped and its twin renamed back", () => {
    expect(
      refusalOf(
        ownersOf([["pa__tags", A]]),
        [
          setOf(A, [
            moduleOf("001_tags", [
              'CREATE TABLE "pa__tags" ("id" text PRIMARY KEY, "label" text)',
            ]),
            // The pipeline's rebuild of a column made NOT NULL: twin, copy, drop, rename back.
            moduleOf("002_rebuild", [
              'CREATE TABLE "__new_pa__tags" ("id" text PRIMARY KEY, "label" text NOT NULL)',
              'INSERT INTO "__new_pa__tags"("id", "label") SELECT "id", "label" FROM "pa__tags"',
              'DROP TABLE "pa__tags"',
              'ALTER TABLE "__new_pa__tags" RENAME TO "pa__tags"',
            ]),
          ]),
        ],
        "sqlite"
      )
    ).toBeUndefined();
  });

  it("judges each plugin by its own modules, and leaves the app's tables and other plugins' alone", () => {
    const refused = refusalOf(
      ownersOf([
        ["pa__tags", A],
        ["pb__links", B],
        ["app_posts", "app"],
      ]),
      [
        // B creates A's table, which does not make it A's module.
        setOf(A, [moduleOf("001_notes", [createNotes])]),
        setOf(B, [
          moduleOf("001_links", [
            createTags,
            "CREATE TABLE pb__links (id varchar(36) PRIMARY KEY)",
          ]),
        ]),
      ]
    );

    expect(refused).toMatchObject({
      logContext: { plugin: A, tables: ["pa__tags"] },
    });
  });

  it("names every missing table of the first plugin it refuses", () => {
    const refused = refusalOf(
      ownersOf([
        ["pa__notes", A],
        ["pa__tags", A],
        ["pa__marks", A],
      ]),
      [setOf(A, [moduleOf("001_notes", [createNotes])])]
    );

    expect(refused).toMatchObject({
      logContext: { plugin: A, tables: ["pa__marks", "pa__tags"] },
    });
    expect((refused as Error).message).toContain(
      "declares the tables pa__marks and pa__tags, which none of its migration modules creates"
    );
  });

  it("leaves a plugin with no modules to the refusal it has today, and a run with no compiled schema alone", () => {
    expect(refusalOf(ownersOf([["pa__tags", A]]), [])).toBeUndefined();
    expect(
      (() => {
        try {
          assertDeclaredTablesProduced(undefined, [setOf(A, [])], "sqlite");
          return undefined;
        } catch (error) {
          return error;
        }
      })()
    ).toBeUndefined();
  });

  it("refuses nothing where the modules hold a statement that may change which table a name reaches", () => {
    expect(
      refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_tags", ["SET search_path TO elsewhere", createTags]),
        ]),
      ])
    ).toBeUndefined();
  });
});
