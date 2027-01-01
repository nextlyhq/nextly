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
import {
  assertDeclaredTablesProduced,
  missingTablesNotice,
} from "../declared-tables";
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

/** What the check does over a database holding `there`: what it throws, or undefined, and says. */
async function judged(
  declared: ReturnType<typeof ownersOf> | undefined,
  sets: readonly PluginMigrationSet[],
  dialect: SupportedDialect,
  there: readonly string[]
): Promise<{ refused: unknown; warnings: string[] }> {
  const warnings: string[] = [];
  try {
    await assertDeclaredTablesProduced(declared, sets, dialect, {
      database: {
        tableExists: table => Promise.resolve(there.includes(table)),
      },
      warn: line => warnings.push(line),
    });
    return { refused: undefined, warnings };
  } catch (error) {
    return { refused: error, warnings };
  }
}

/** What the check throws over an empty database, or undefined where it lets the modules run. */
const refusalOf = async (
  declared: ReturnType<typeof ownersOf> | undefined,
  sets: readonly PluginMigrationSet[],
  dialect: SupportedDialect = "postgresql"
): Promise<unknown> => (await judged(declared, sets, dialect, [])).refused;

const createNotes = "CREATE TABLE pa__notes (id varchar(36) PRIMARY KEY)";
const createTags = "CREATE TABLE pa__tags (id varchar(36) PRIMARY KEY)";

describe("assertDeclaredTablesProduced", () => {
  it("refuses a declared table no module creates, naming the plugin, the table and the module to generate", async () => {
    const refused = await refusalOf(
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
      `Plugin "${A}" declares the table pa__tags, which none of its migration modules creates. Nothing was run: a later module, the plugin's own or a dependent plugin's, would fail on the missing table. Generate a module for it with \`nextly migrate:create --plugin <entry>\`, then run again. If the plugin is not yours, use a release of it that ships a module for it, or the release before.`
    );
  });

  it("reads in a terminal as what is wrong, why nothing ran, and the module to generate", async () => {
    const told = toCliError(
      await refusalOf(ownersOf([["pa__tags", A]]), [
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
      next: "Generate a module for it with `nextly migrate:create --plugin <entry>`, then run again. If the plugin is not yours, use a release of it that ships a module for it, or the release before.",
    });
  });

  it("lets a plugin run whose modules together create every table it declares", async () => {
    expect(
      await refusalOf(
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

  it("counts a table created under another name and renamed to the declared one", async () => {
    expect(
      await refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_labels", [
            "CREATE TABLE pa__labels (id varchar(36) PRIMARY KEY)",
          ]),
          moduleOf("002_rename", ["ALTER TABLE pa__labels RENAME TO pa__tags"]),
        ]),
      ])
    ).toBeUndefined();
  });

  it("refuses a declared table a later module drops", async () => {
    expect(
      await refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_tags", [createTags]),
          moduleOf("002_gone", ["DROP TABLE pa__tags"]),
        ]),
      ])
    ).toMatchObject({ logContext: { plugin: A, tables: ["pa__tags"] } });
  });

  it("refuses a declared table a later module renames away", async () => {
    expect(
      await refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_tags", [createTags]),
          moduleOf("002_away", ["ALTER TABLE pa__tags RENAME TO pa__labels"]),
        ]),
      ])
    ).toMatchObject({ logContext: { plugin: A, tables: ["pa__tags"] } });
  });

  it("keeps a table a later module rebuilds on SQLite, dropped and its twin renamed back", async () => {
    expect(
      await refusalOf(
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

  it("judges each plugin by its own modules, and leaves the app's tables and other plugins' alone", async () => {
    const refused = await refusalOf(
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

  it("names every missing table of the first plugin it refuses", async () => {
    const refused = await refusalOf(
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

  it("leaves a plugin with no modules to the refusal it has today, and a run with no compiled schema alone", async () => {
    expect(await refusalOf(ownersOf([["pa__tags", A]]), [])).toBeUndefined();
    expect(
      await refusalOf(undefined, [setOf(A, [])], "sqlite")
    ).toBeUndefined();
  });

  it("counts a table created with IF NOT EXISTS, one renamed later, and one its entry creates second", async () => {
    for (const up of [
      ["CREATE TABLE IF NOT EXISTS pa__tags (id varchar(36) PRIMARY KEY)"],
      [
        "CREATE TABLE IF NOT EXISTS pa__labels (id varchar(36) PRIMARY KEY)",
        "ALTER TABLE pa__labels RENAME TO pa__tags",
      ],
      [
        "CREATE TABLE IF NOT EXISTS pa__labels (id varchar(36) PRIMARY KEY)",
        "ALTER TABLE IF EXISTS pa__labels RENAME TO pa__tags",
      ],
      // Two statements in one entry, which a module's list is split into.
      [`${createNotes}; ${createTags};`],
    ]) {
      expect(
        await refusalOf(ownersOf([["pa__tags", A]]), [
          setOf(A, [moduleOf("001_tags", up)]),
        ])
      ).toBeUndefined();
    }
  });

  it("refuses a table only a rename with IF EXISTS would leave, of a table no module makes", async () => {
    expect(
      await refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_rename", [
            createNotes,
            "ALTER TABLE IF EXISTS pa__labels RENAME TO pa__tags",
          ]),
        ]),
      ])
    ).toMatchObject({ logContext: { plugin: A, tables: ["pa__tags"] } });
  });

  it("refuses a table created with IF NOT EXISTS that a later module drops", async () => {
    expect(
      await refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_tags", [
            "CREATE TABLE IF NOT EXISTS pa__tags (id varchar(36) PRIMARY KEY)",
          ]),
          moduleOf("002_gone", ["DROP TABLE pa__tags"]),
        ]),
      ])
    ).toMatchObject({ logContext: { plugin: A, tables: ["pa__tags"] } });
  });

  it("keeps a table a later module rebuilds by hand, its rows changed as they are copied", async () => {
    expect(
      await refusalOf(
        ownersOf([["pa__tags", A]]),
        [
          setOf(A, [
            moduleOf("001_tags", [createTags]),
            moduleOf("002_rebuild", [
              "CREATE TABLE __new_pa__tags (id varchar(36) PRIMARY KEY, label text NOT NULL)",
              "INSERT INTO __new_pa__tags (id, label) SELECT id, 'none' FROM pa__tags",
              "DROP TABLE pa__tags",
              "ALTER TABLE __new_pa__tags RENAME TO pa__tags",
            ]),
          ]),
        ],
        "sqlite"
      )
    ).toBeUndefined();
  });

  const dialects: readonly SupportedDialect[] = [
    "postgresql",
    "mysql",
    "sqlite",
  ];
  it.each<{
    what: string;
    up: string;
    on: readonly SupportedDialect[];
  }>([
    {
      what: "a name with its schema",
      up: "CREATE TABLE public.pa__tags (id varchar(36) PRIMARY KEY)",
      on: dialects,
    },
    {
      what: "a name with its schema, IF NOT EXISTS",
      up: "CREATE TABLE IF NOT EXISTS public.pa__tags (id varchar(36) PRIMARY KEY)",
      on: dialects,
    },
    {
      what: "a DO block",
      up: "DO $$ BEGIN CREATE TABLE pa__tags (id varchar(36) PRIMARY KEY); END $$",
      on: ["postgresql"],
    },
    {
      what: "a procedure it calls",
      up: "CALL make_tags()",
      on: ["postgresql", "mysql"],
    },
    {
      what: "a function a query calls",
      up: "SELECT make_tags()",
      on: ["postgresql"],
    },
    {
      what: "a function a query with a WITH calls",
      up: "WITH made AS (SELECT make_tags()) SELECT * FROM made",
      on: ["postgresql"],
    },
    {
      what: "a virtual table",
      up: "CREATE VIRTUAL TABLE pa__tags USING fts5(label)",
      on: ["sqlite"],
    },
  ])(
    "refuses nothing where a module may make the table by $what",
    async ({ up, on }) => {
      for (const dialect of on) {
        expect(
          await refusalOf(
            ownersOf([["pa__tags", A]]),
            [setOf(A, [moduleOf("001_tags", [up])])],
            dialect
          ),
          dialect
        ).toBeUndefined();
      }
    }
  );

  it.each<{ on: SupportedDialect; beside: readonly string[] }>([
    {
      on: "postgresql",
      beside: [
        "CREATE FUNCTION pa__touch() RETURNS trigger AS $$ BEGIN NEW.id := OLD.id; RETURN NEW; END; $$ LANGUAGE plpgsql",
        "COMMENT ON TABLE pa__notes IS 'notes; and more'",
        "SELECT setval('pa__notes_seq', (SELECT max(n) FROM pa__notes))",
      ],
    },
    {
      on: "mysql",
      beside: [
        "CREATE TRIGGER pa__touch AFTER INSERT ON pa__notes FOR EACH ROW BEGIN UPDATE pa__a SET n = 1; UPDATE pa__b SET n = 1; END",
        "WITH latest AS (SELECT 1 AS n) UPDATE pa__notes SET n = (SELECT n FROM latest)",
      ],
    },
    {
      on: "sqlite",
      beside: [
        "CREATE TRIGGER pa__touch AFTER INSERT ON pa__notes BEGIN UPDATE pa__a SET n = 1; UPDATE pa__b SET n = 1; END",
        "WITH latest AS (SELECT 1 AS n) UPDATE pa__notes SET n = (SELECT n FROM latest)",
      ],
    },
  ])(
    "still refuses beside statements that make no table: a routine's or trigger's definition, a comment, a query ($on)",
    async ({ on, beside }) => {
      expect(
        await refusalOf(
          ownersOf([["pa__tags", A]]),
          [
            setOf(A, [
              moduleOf("001_notes", [
                `${createNotes};`,
                "CREATE INDEX pa__notes_id ON pa__notes (id)",
                ...beside,
              ]),
            ]),
          ],
          on
        )
      ).toMatchObject({ logContext: { plugin: A, tables: ["pa__tags"] } });
    }
  );

  it("lets a run go on where the database has the table already, and warns that the next one would lack it", async () => {
    const declared = ownersOf([
      ["pa__notes", A],
      ["pa__tags", A],
    ]);
    const sets = [setOf(A, [moduleOf("001_notes", [createNotes])])];

    expect(await judged(declared, sets, "sqlite", ["pa__tags"])).toEqual({
      refused: undefined,
      warnings: [
        `Plugin "${A}" declares the table pa__tags, which none of its migration modules creates. This database has it already, so the run goes on, but the next database built from these modules would lack it. Generate a module for it with \`nextly migrate:create --plugin <entry>\`. If the plugin is not yours, use a release of it that ships a module for it, or the release before.`,
      ],
    });
  });

  it("still refuses for a table the database lacks beside one it has, naming that one alone", async () => {
    const { refused } = await judged(
      ownersOf([
        ["pa__marks", A],
        ["pa__tags", A],
      ]),
      [setOf(A, [moduleOf("001_notes", [createNotes])])],
      "sqlite",
      ["pa__tags"]
    );

    expect(refused).toMatchObject({
      logContext: { plugin: A, tables: ["pa__marks"] },
    });
  });

  it("tells a start what is missing and whose move it is", () => {
    expect(
      missingTablesNotice({ plugin: A, tables: ["pa__marks", "pa__tags"] })
    ).toBe(
      `Plugin "${A}" declares the tables pa__marks and pa__tags, which none of its migration modules creates. This start goes on without them, and whatever uses them fails. If the plugin is not yours, use a release of it that ships a module for them, or the release before. Its author generates the module with \`nextly migrate:create --plugin <entry>\`.`
    );
  });

  it("refuses nothing where the modules hold a statement that may change which table a name reaches", async () => {
    expect(
      await refusalOf(ownersOf([["pa__tags", A]]), [
        setOf(A, [
          moduleOf("001_tags", ["SET search_path TO elsewhere", createTags]),
        ]),
      ])
    ).toBeUndefined();
  });
});
