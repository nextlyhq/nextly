import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SQL } from "drizzle-orm";
import { SQLiteDialect } from "drizzle-orm/sqlite-core";
import { describe, expect, it, vi } from "vitest";

import {
  consentCovers,
  describeDeletion,
  resolveDataLossConsent,
  type Deletion,
} from "../data-loss-consent";
import { identifierCaseRules } from "../../utils/resolve-catalog-name";
import {
  coveredEntity,
  entityOwners,
  readCoveredEntities,
  withOwners,
  type CoveredEntity,
} from "../entity-coverage";
import {
  countEntityRows,
  coverRunDeletions,
  entityRowsOf,
  FIELD_GROUP_TABLES,
  retiredByRun,
  withEntityCoverage,
} from "../entity-shared-rows";
import { coveredEntitiesOf } from "../../migrate-create/generate";

const manyToMany = (name: string, target: string, junctionTable?: string) => ({
  name,
  type: "relationship",
  options: {
    relationType: "manyToMany",
    target,
    ...(junctionTable === undefined ? {} : { junctionTable }),
  },
});

const posts = coveredEntity({
  kind: "collection",
  slug: "posts",
  tableName: "dc_posts",
  source: "code",
  fields: [
    { name: "title", type: "text" },
    manyToMany("tags", "tags"),
    manyToMany("related", "pages", "posts_related_pages"),
  ],
}) as CoveredEntity;
const home = coveredEntity({
  kind: "single",
  slug: "home",
  tableName: "single_home",
  source: "ui",
  fields: "[]",
}) as CoveredEntity;
const pages = coveredEntity({
  kind: "collection",
  slug: "pages",
  tableName: "dc_pages",
  source: "code",
  fields: [manyToMany("links", "posts")],
}) as CoveredEntity;

const table = (name: string): Deletion => ({ kind: "table", table: name });
const consent = (targets: string) =>
  resolveDataLossConsent({ flag: targets, env: {} });

describe("what an entity owns", () => {
  it("owns its main table, its translation table and its junction tables", () => {
    expect(posts.tables).toEqual([
      "dc_posts",
      "dc_posts_locales",
      "dc_posts_dc_tags_tags",
      "posts_related_pages",
    ]);
    expect(home.tables).toEqual(["single_home", "single_home_locales"]);
  });

  it("reads a registry row's fields stored as text", () => {
    const stored = coveredEntity({
      kind: "collection",
      slug: "posts",
      tableName: "dc_posts",
      source: "code",
      fields: JSON.stringify([manyToMany("tags", "tags")]),
    });
    expect(stored?.tables).toContain("dc_posts_dc_tags_tags");
  });

  it("owns no junction when its fields cannot be read, never a guessed one", () => {
    const unreadable = coveredEntity({
      kind: "collection",
      slug: "posts",
      tableName: "dc_posts",
      source: "code",
      fields: "{not json",
    });
    expect(unreadable?.tables).toEqual(["dc_posts", "dc_posts_locales"]);
  });

  it("keeps a plugin's entities and Nextly's own only as a main table, owning nothing", () => {
    for (const source of ["plugin:seo", "built-in"]) {
      const excluded = coveredEntity({
        kind: "collection",
        slug: "x",
        tableName: "dc_x",
        source,
        fields: [manyToMany("tags", "tags")],
      });
      expect(excluded).toEqual({
        kind: "collection",
        slug: "x",
        table: "dc_x",
        tables: ["dc_x"],
        excluded: true,
      });
      // No consent reaches it through an owner: its main table is no entity's.
      expect(entityOwners([excluded as CoveredEntity]).mainOf("dc_x")).toBe(
        undefined
      );
    }
  });

  it.each(["single", "fieldGroup"] as const)(
    "keeps a plugin's %s only as a main table too, so its translations table is named on its own",
    kind => {
      const entity = (source: string) =>
        coveredEntity({
          kind,
          slug: "x",
          tableName: "t_x",
          source,
          fields: [],
        });
      expect(entity("code")).toMatchObject({ tables: ["t_x", "t_x_locales"] });
      expect(entity("plugin:seo")).toMatchObject({
        tables: ["t_x"],
        excluded: true,
      });
      expect(
        entityOwners([entity("plugin:seo") as CoveredEntity]).ownerOf(
          "t_x_locales"
        )
      ).toBeUndefined();
    }
  );

  it("gives no entity a table that a plugin's entity has as its main table", () => {
    // The plugin's main table is spelled as `posts`' explicit junction table.
    const plugin = coveredEntity({
      kind: "collection",
      slug: "seo",
      tableName: "posts_related_pages",
      source: "plugin:seo",
      fields: [],
    }) as CoveredEntity;
    expect(entityOwners([posts]).ownerOf("posts_related_pages")).toBe(posts);
    const owners = entityOwners([posts, plugin]);
    expect(owners.ownerOf("posts_related_pages")).toBeUndefined();
    expect(owners.mainOf("posts_related_pages")).toBeUndefined();
    // A main table an app entity and a plugin's entity both name is neither's.
    const twin = { ...plugin, table: "dc_posts", tables: ["dc_posts"] };
    expect(entityOwners([posts, twin]).mainOf("dc_posts")).toBeUndefined();
  });
});

describe("whose a dropped table is", () => {
  it("gives a table the entity owns its main table as owner, and the main table none", () => {
    // On a server that folds the case of table names, as SQLite does.
    const owners = entityOwners([posts, home], {
      identifierCase: identifierCaseRules({ dialect: "sqlite" }).tables,
    });
    expect(
      withOwners(
        [
          table("dc_posts"),
          table("dc_posts_locales"),
          table("DC_POSTS_DC_TAGS_TAGS"),
          { kind: "column", table: "dc_posts_locales", column: "title" },
          { kind: "rows", table: "posts_related_pages" },
          table("single_home_locales"),
          table("dc_other"),
        ],
        owners
      )
    ).toEqual([
      table("dc_posts"),
      { kind: "table", table: "dc_posts_locales", owner: "dc_posts" },
      { kind: "table", table: "DC_POSTS_DC_TAGS_TAGS", owner: "dc_posts" },
      {
        kind: "column",
        table: "dc_posts_locales",
        column: "title",
        owner: "dc_posts",
      },
      { kind: "rows", table: "posts_related_pages", owner: "dc_posts" },
      { kind: "table", table: "single_home_locales", owner: "single_home" },
      table("dc_other"),
    ]);
  });

  it("owns no table that differs from its own only in case, where the server keeps case", () => {
    // A quoted `DC_POSTS_LOCALES` is a table of its own on PostgreSQL: naming `dc_posts` covers none of it.
    const owners = entityOwners([posts]);
    expect(
      withOwners([table("DC_POSTS_LOCALES"), table("dc_posts_locales")], owners)
    ).toEqual([
      table("DC_POSTS_LOCALES"),
      { kind: "table", table: "dc_posts_locales", owner: "dc_posts" },
    ]);
    expect(owners.mainOf("DC_POSTS")).toBeUndefined();
    expect(
      consentCovers(
        consent("dc_posts"),
        withOwners([table("DC_POSTS_LOCALES")], owners)[0]
      )
    ).toBe(false);
  });

  it("gives a table two entities claim no owner, so each must be named", () => {
    const twin = coveredEntity({
      kind: "collection",
      slug: "pages",
      tableName: "dc_pages",
      source: "code",
      fields: [manyToMany("x", "posts", "posts_related_pages")],
    }) as CoveredEntity;
    const owners = entityOwners([posts, twin]);
    expect(withOwners([table("posts_related_pages")], owners)).toEqual([
      table("posts_related_pages"),
    ]);
  });

  it("keeps one entity the owner of a junction its fields name twice", () => {
    // The recorded and the declared fields together can name one field twice.
    const twice = coveredEntity({
      kind: "collection",
      slug: "posts",
      tableName: "dc_posts",
      source: "code",
      fields: [manyToMany("tags", "tags"), manyToMany("tags", "tags")],
    }) as CoveredEntity;
    expect(
      withOwners([table("dc_posts_dc_tags_tags")], entityOwners([twice]))
    ).toEqual([
      { kind: "table", table: "dc_posts_dc_tags_tags", owner: "dc_posts" },
    ]);
  });

  it("never makes one entity's main table another's", () => {
    const greedy = coveredEntity({
      kind: "collection",
      slug: "greedy",
      tableName: "dc_greedy",
      source: "code",
      fields: [manyToMany("x", "posts", "dc_posts")],
    }) as CoveredEntity;
    const owners = entityOwners([posts, greedy]);
    expect(withOwners([table("dc_posts")], owners)).toEqual([
      table("dc_posts"),
    ]);
  });
});

describe("a run's deletions with the entities they remove", () => {
  it("lists the entity's rows in shared tables under the file that drops its main table", () => {
    const owners = entityOwners([posts, home, pages]);
    const [first, second] = coverRunDeletions(
      [
        [table("dc_posts_dc_tags_tags")],
        [table("dc_posts"), table("dc_posts_locales")],
      ],
      owners
    );
    expect(first).toEqual([
      { kind: "table", table: "dc_posts_dc_tags_tags", owner: "dc_posts" },
    ]);
    expect(second).toEqual([
      table("dc_posts"),
      { kind: "table", table: "dc_posts_locales", owner: "dc_posts" },
      ...entityRowsOf(posts),
    ]);
  });

  it("lists every kind of row a removal of the entity takes, each belonging to it", () => {
    const listed = entityRowsOf(home);
    expect(listed.map(d => d.kind === "rows" && d.table)).toEqual([
      "the field groups' tables",
      "nextly_i18n_archive",
      "nextly_translation_provenance",
      "nextly_translation_sources",
      "nextly_translation_suggestions",
      "nextly_versions",
      "nextly_version_pins",
      "nextly_version_views",
      "nextly_dashboard_pins",
      "nextly_recent_items",
      "nextly_media_usage",
      "nextly_review_states",
    ]);
    for (const d of listed) {
      expect(d).toMatchObject({
        kind: "rows",
        owner: "single_home",
        of: { kind: "single", slug: "home" },
      });
    }
  });

  it("is covered whole by naming the main table, and by nothing narrower", () => {
    const owners = entityOwners([posts, pages]);
    const run = coverRunDeletions(
      [
        [
          table("dc_posts"),
          table("dc_posts_locales"),
          table("dc_posts_dc_tags_tags"),
        ],
      ],
      owners
    ).flat();
    expect(run.every(d => consentCovers(consent("dc_posts"), d))).toBe(true);
    // Naming another collection's main table covers none of the removed one's.
    expect(run.some(d => consentCovers(consent("dc_pages"), d))).toBe(false);
  });

  it("adds nothing for a table no registry row names as an entity's main table", () => {
    const owners = entityOwners([posts]);
    expect(coverRunDeletions([[table("dc_other")]], owners)).toEqual([
      [table("dc_other")],
    ]);
  });
});

describe("reading the entities from the registries", () => {
  const sqlite = new SQLiteDialect();
  /** A SQLite connection holding both registries, one row each, failing to read `failing`. */
  const registries = (failing?: string) => ({
    all: (query: SQL) => {
      const { sql: text } = sqlite.sqlToQuery(query);
      if (text.includes("sqlite_master"))
        return [{ name: "dynamic_collections" }, { name: "dynamic_singles" }];
      const registry = /FROM "([^"]+)"/.exec(text)?.[1];
      if (registry === failing) throw new Error("registry unreadable");
      return registry === "dynamic_collections"
        ? [
            {
              slug: "posts",
              table_name: "dc_posts",
              fields: [],
              source: "code",
            },
          ]
        : [
            {
              slug: "home",
              table_name: "single_home",
              fields: [],
              source: "code",
            },
          ];
    },
  });

  it("reads every entity both registries record", async () => {
    const entities = await readCoveredEntities(registries(), "sqlite");
    expect(entities.map(entity => entity.table)).toEqual([
      "dc_posts",
      "single_home",
    ]);
  });

  it("covers no entity when a registry it holds cannot be read", async () => {
    // A partial set would let one entity claim a table only the unread
    // registry's entity could have disputed: every table is then named itself.
    for (const failing of ["dynamic_collections", "dynamic_singles"]) {
      expect(await readCoveredEntities(registries(failing), "sqlite")).toEqual(
        []
      );
    }
  });
});

describe("a main table two registry rows name", () => {
  it("belongs to neither, so neither entity's tables or rows are covered through it", () => {
    const twin = coveredEntity({
      kind: "collection",
      slug: "articles",
      tableName: "dc_posts",
      source: "code",
      fields: [],
    }) as CoveredEntity;
    const owners = entityOwners([posts, twin]);
    expect(owners.mainOf("dc_posts")).toBeUndefined();
    expect(
      coverRunDeletions(
        [[table("dc_posts"), table("dc_posts_locales")]],
        owners
      )
    ).toEqual([[table("dc_posts"), table("dc_posts_locales")]]);
  });
});

describe("shared rows of an entity the run does not retire", () => {
  it("are not listed, while its own tables still belong to it", () => {
    const owners = entityOwners([posts]);
    expect(
      coverRunDeletions(
        [[table("dc_posts"), table("dc_posts_locales")]],
        owners,
        () => false
      )
    ).toEqual([
      [
        table("dc_posts"),
        { kind: "table", table: "dc_posts_locales", owner: "dc_posts" },
      ],
    ]);
  });
});

describe("which entities a run retires, from the snapshot it ends at", () => {
  const snapshot = (collections: string[]) =>
    JSON.stringify({
      version: 1,
      migrationHash: "a".repeat(64),
      snapshot: { tables: [] },
      entities: {
        collections: Object.fromEntries(
          collections.map(slug => [
            slug,
            { source: "code", settings: { slug } },
          ])
        ),
        singles: {},
        fieldGroups: {},
      },
    });

  it("retires an entity the last snapshot of the run leaves out, and keeps one it records", async () => {
    const meta = mkdtempSync(join(tmpdir(), "nextly-retired-"));
    try {
      writeFileSync(
        join(meta, "0001_a.snapshot.json"),
        snapshot(["posts", "pages"])
      );
      writeFileSync(join(meta, "0002_b.snapshot.json"), snapshot(["pages"]));
      const retires = await retiredByRun(meta, ["0001_a", "0002_b"]);
      expect(retires?.({ kind: "collection", slug: "posts" })).toBe(true);
      expect(retires?.({ kind: "collection", slug: "pages" })).toBe(false);
      // A run with no snapshot says nothing, and every drop is listed as a retirement.
      expect(await retiredByRun(meta, ["0003_none"])).toBeUndefined();
    } finally {
      rmSync(meta, { recursive: true, force: true });
    }
  });
});

describe("counting within the time a run allows", () => {
  it("lists what it could not count in time without a count, rather than waiting", async () => {
    // A PostgreSQL connection whose every read hangs: the registry read and every count.
    const hanging = {
      execute: () => new Promise(() => {}),
      transaction: () => new Promise(() => {}),
    };
    const started = Date.now();
    const listed = await withEntityCoverage([[table("dc_posts")]], {
      db: hanging,
      dialect: "postgresql",
      budgetMs: 50,
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(listed).toEqual([[table("dc_posts")]]);
  });
});

describe("an entity's field-group values where the walk cannot read a table", () => {
  it("counts the entity's own level by its parent table, and lists what is nested below it", async () => {
    // A command outside a booted instance: no schema registers `comp_seo`, so the ORM cannot
    // address it and the walk refuses, while a raw count by parent table still reads it.
    const adapter = {
      dialect: "sqlite" as const,
      listTables: vi.fn().mockResolvedValue(["comp_seo"]),
      tableExists: vi.fn().mockResolvedValue(false),
      delete: vi.fn(),
      // The catalog lists `comp_seo` with a `_parent_table` column, so it holds instances.
      getDrizzle: vi.fn(() => ({
        all: () =>
          ["id", "_parent_id", "_parent_table"].map((name, cid) => ({
            tbl: "comp_seo",
            cid,
            name,
            type: "TEXT",
            notnull: 0,
            dflt_value: null,
            pk: 0,
          })),
      })),
      executeQuery: vi.fn().mockResolvedValue([{ n: 2 }]),
      select: vi.fn(async (table: string) => {
        if (table === "comp_seo") {
          throw new Error(
            'Table "comp_seo" not found in schema registry. Ensure setTableResolver() has been called during boot.'
          );
        }
        return [];
      }),
    };
    const [values] = entityRowsOf(posts);
    const listed = await countEntityRows([values], {
      db: { all: () => [] },
      dialect: "sqlite",
      adapter,
    });
    expect(listed).toEqual([
      { ...values, table: "comp_seo", count: 2 },
      {
        ...values,
        table: FIELD_GROUP_TABLES,
        reason: "the field-group values nested in them",
      },
    ]);
  });
});

describe("counting an entity's rows in each shared table", () => {
  const sqlite = new SQLiteDialect();
  /**
   * A SQLite connection answering the catalog with `present`, and each count with what `count`
   * says of the table and the values bound into its condition (kind, slug, then any narrowing).
   */
  const connection = (
    present: readonly string[],
    count: (table: string, params: readonly unknown[]) => number
  ) => ({
    all: (query: SQL) => {
      const { sql: text, params } = sqlite.sqlToQuery(query);
      if (text.includes("sqlite_master"))
        return present.map(name => ({ name }));
      const table = /FROM "([^"]+)"/.exec(text)?.[1] ?? "";
      return [{ n: count(table, params) }];
    },
  });
  const [, archive, provenance, sources, suggestions, autosaves, pins, views] =
    entityRowsOf(posts);

  it("counts the entity's own rows in each, and leaves out a table holding none or absent", async () => {
    const db = connection(
      [
        "nextly_i18n_archive",
        "nextly_translation_provenance",
        "nextly_translation_sources",
        "nextly_translation_suggestions",
        "nextly_versions",
        "nextly_version_pins",
      ],
      (table, params) => {
        // Only the entity's rows are counted: its kind and slug are what the condition binds.
        if (params[1] !== "posts") return 99;
        const translations = {
          nextly_translation_provenance: 3,
          nextly_translation_sources: 4,
          nextly_translation_suggestions: 5,
        }[table];
        if (translations !== undefined)
          return params[0] === "collection" ? translations : 99;
        if (table === "nextly_versions") return params[2] === 1 ? 2 : 99;
        if (table === "nextly_i18n_archive")
          return params[0] === "unknown" ? 0 : 1;
        return 0;
      }
    );
    expect(
      await countEntityRows(
        [archive, provenance, sources, suggestions, autosaves, pins, views],
        { db, dialect: "sqlite" }
      )
    ).toEqual([
      { ...archive, count: 1 },
      { ...provenance, count: 3 },
      { ...sources, count: 4 },
      { ...suggestions, count: 5 },
      { ...autosaves, count: 2 },
    ]);
  });

  it("counts a collection's recent items by the kind they are stored under, naming them in the consent", async () => {
    const recent = entityRowsOf(posts).find(
      d => d.kind === "rows" && d.table === "nextly_recent_items"
    );
    expect(recent).toMatchObject({
      reason: "its readers' records of having opened it",
    });
    // An entry's record is stored as kind "entry", not "collection": counted
    // under any other kind, the people's records would be missed.
    const db = connection(["nextly_recent_items"], (_table, params) =>
      params[0] === "entry" && params[1] === "posts" ? 4 : 0
    );
    expect(await countEntityRows([recent!], { db, dialect: "sqlite" })).toEqual(
      [{ ...recent, count: 4 }]
    );
  });

  it("counts a collection's pins of its entries and its own pin, and no other entity's of the slug", async () => {
    // A reader pinned one entry (kind "collection") and the collection's list
    // (kind "collection-list"); a Single of the same slug has its own pin.
    // Deleting the collection takes the first two, as `deletePinsOfTarget` does.
    const dashboardPins = entityRowsOf(posts).find(
      d => d.kind === "rows" && d.table === "nextly_dashboard_pins"
    );
    expect(dashboardPins).toMatchObject({
      reason: "its readers' dashboard pins",
    });
    const stored = [
      { type: "collection", slug: "posts" },
      { type: "collection-list", slug: "posts" },
      { type: "single", slug: "posts" },
      { type: "collection", slug: "pages" },
    ];
    // The condition binds the kinds it accepts, then the slug.
    const db = connection(["nextly_dashboard_pins"], (_table, params) => {
      const slug = params.at(-1);
      const kinds = params.slice(0, -1);
      return stored.filter(row => row.slug === slug && kinds.includes(row.type))
        .length;
    });
    expect(
      await countEntityRows([dashboardPins!], { db, dialect: "sqlite" })
    ).toEqual([{ ...dashboardPins, count: 2 }]);
  });

  it("lists the archive's entry uncounted while rows of the slug have no recorded kind", async () => {
    const db = connection(["nextly_i18n_archive"], (_table, params) =>
      params[0] === "unknown" ? 3 : 1
    );
    expect(await countEntityRows([archive], { db, dialect: "sqlite" })).toEqual(
      [archive]
    );
  });

  it("lists every entry uncounted when the catalog cannot be read", async () => {
    const db = {
      all: () => {
        throw new Error("no database");
      },
    };
    expect(
      await countEntityRows([archive, autosaves], { db, dialect: "sqlite" })
    ).toEqual([archive, autosaves]);
  });
});

describe("the server's rule for comparing table names", () => {
  it.each([
    ["PostgreSQL", identifierCaseRules({ dialect: "postgresql" }), false],
    ["SQLite", identifierCaseRules({ dialect: "sqlite" }), true],
    [
      "MySQL with lower_case_table_names=0",
      identifierCaseRules({ dialect: "mysql", lowerCaseTableNames: 0 }),
      false,
    ],
    [
      "MySQL with lower_case_table_names=1",
      identifierCaseRules({ dialect: "mysql", lowerCaseTableNames: 1 }),
      true,
    ],
    [
      "MySQL with lower_case_table_names=2",
      identifierCaseRules({ dialect: "mysql", lowerCaseTableNames: 2 }),
      true,
    ],
  ])(
    "on %s, a table differing only in case is the entity's only where the server folds case",
    (_server, rules, folds) => {
      const owners = entityOwners([posts], { identifierCase: rules.tables });
      expect(owners.ownerOf("DC_POSTS_LOCALES")?.table).toBe(
        folds ? "dc_posts" : undefined
      );
      expect(owners.mainOf("DC_POSTS")?.slug).toBe(folds ? "posts" : undefined);
    }
  );

  it("gives a main table two rows spell in different case to neither, where the server folds case", () => {
    const shouting = coveredEntity({
      kind: "collection",
      slug: "shouting",
      tableName: "DC_POSTS",
      source: "code",
      fields: [],
    }) as CoveredEntity;
    const owners = entityOwners([posts, shouting], {
      identifierCase: identifierCaseRules({
        dialect: "mysql",
        lowerCaseTableNames: 1,
      }).tables,
    });
    expect(owners.mainOf("dc_posts")).toBeUndefined();
    expect(owners.mainOf("DC_POSTS")).toBeUndefined();
  });

  it("lists the shared rows of each entity a run retires once, by the server's rule", () => {
    const shouting = coveredEntity({
      kind: "collection",
      slug: "shouting",
      tableName: "DC_POSTS",
      source: "code",
      fields: [],
    }) as CoveredEntity;
    /** The entities whose shared rows a run dropping `tables` lists, once each listing. */
    const listedFor = (
      entities: CoveredEntity[],
      rules: ReturnType<typeof identifierCaseRules>,
      tables: string[]
    ) =>
      coverRunDeletions(
        [tables.map(name => table(name))],
        entityOwners(entities, { identifierCase: rules.tables })
      )
        .flat()
        .flatMap(d => (d.kind === "rows" && d.of ? [d.of.slug] : []));
    // Where the server keeps case, two entities' tables differing only in case
    // are two tables, and each entity's rows are listed.
    const kept = listedFor(
      [posts, shouting],
      identifierCaseRules({ dialect: "mysql", lowerCaseTableNames: 0 }),
      ["dc_posts", "DC_POSTS"]
    );
    expect(new Set(kept)).toEqual(new Set(["posts", "shouting"]));
    expect(kept.filter(slug => slug === "shouting")).toHaveLength(
      kept.filter(slug => slug === "posts").length
    );
    // Where it folds, one entity's table dropped under two spellings lists its rows once.
    const folded = listedFor(
      [posts],
      identifierCaseRules({ dialect: "sqlite" }),
      ["dc_posts", "DC_POSTS"]
    );
    expect(folded).toEqual(
      listedFor([posts], identifierCaseRules({ dialect: "sqlite" }), [
        "dc_posts",
      ])
    );
  });
});

describe("a field group the run drops", () => {
  const seo = coveredEntity({
    kind: "fieldGroup",
    slug: "seo",
    tableName: "comp_seo",
    source: "code",
    fields: [manyToMany("links", "pages")],
  });

  it("owns its table and its translations table, and no junction table", () => {
    // A field group keeps a many-to-many list on its own row.
    expect(seo.tables).toEqual(["comp_seo", "comp_seo_locales"]);
  });

  it("takes the values nested in it and its archived translations, and nothing a document keeps", () => {
    const listed = entityRowsOf(seo);
    expect(listed.map(d => d.kind === "rows" && d.table)).toEqual([
      FIELD_GROUP_TABLES,
      "nextly_i18n_archive",
    ]);
    for (const d of listed) {
      expect(d).toMatchObject({
        kind: "rows",
        owner: "comp_seo",
        of: { kind: "fieldGroup", slug: "seo" },
      });
    }
    expect(describeDeletion(listed[1] as Deletion)).toContain(
      'rows of field group "seo" in nextly_i18n_archive'
    );
  });

  it("is retired by a run whose last snapshot no longer records it among the field groups", async () => {
    const meta = mkdtempSync(join(tmpdir(), "nextly-retired-fg-"));
    try {
      // A collection keeps the slug the field group had: each kind is asked about its own.
      writeFileSync(
        join(meta, "0001_a.snapshot.json"),
        JSON.stringify({
          version: 1,
          migrationHash: "a".repeat(64),
          snapshot: { tables: [] },
          entities: {
            collections: { seo: { source: "code", settings: { slug: "seo" } } },
            singles: {},
            fieldGroups: {},
          },
        })
      );
      const retires = await retiredByRun(meta, ["0001_a"]);
      expect(retires?.({ kind: "fieldGroup", slug: "seo" })).toBe(true);
      expect(retires?.({ kind: "collection", slug: "seo" })).toBe(false);
    } finally {
      rmSync(meta, { recursive: true, force: true });
    }
  });
});

describe("a field group's registry and table, under either storage naming", () => {
  const sqlite = new SQLiteDialect();

  it("reads the field groups from the one registry every reader uses, where both names stand", async () => {
    // A stopped storage migration leaves both: the same field group in each.
    const db = {
      all: (query: SQL) => {
        const { sql: text } = sqlite.sqlToQuery(query);
        if (text.includes("sqlite_master")) {
          return [
            { name: "dynamic_collections" },
            { name: "dynamic_singles" },
            { name: "dynamic_components" },
            { name: "dynamic_field_groups" },
          ];
        }
        const registry = /FROM "([^"]+)"/.exec(text)?.[1];
        return registry === "dynamic_components" ||
          registry === "dynamic_field_groups"
          ? [
              {
                slug: "seo",
                table_name: "comp_seo",
                fields: [],
                source: "code",
              },
            ]
          : [];
      },
    };
    const entities = await readCoveredEntities(db, "sqlite");
    expect(
      entities.filter(entity => entity.kind === "fieldGroup")
    ).toHaveLength(1);
    // So the field group, alone in naming its table, owns it.
    expect(entityOwners(entities).mainOf("comp_seo")?.slug).toBe("seo");
  });

  it("names a recorded field group's table as the last snapshot records it", () => {
    const record = {
      collections: {},
      singles: {},
      fieldGroups: { seo: { source: "code", settings: { slug: "seo" } } },
    };
    const args = {
      collections: [],
      singles: [],
      components: [],
    } as unknown as Parameters<typeof coveredEntitiesOf>[0];
    // After the storage migration the snapshot holds `fg_seo`; before it, `comp_seo`.
    expect(
      coveredEntitiesOf(args, record as never, new Set(["fg_seo"])).map(
        e => e.table
      )
    ).toEqual(["fg_seo"]);
    expect(
      coveredEntitiesOf(args, record as never, new Set(["comp_seo"])).map(
        e => e.table
      )
    ).toEqual(["comp_seo"]);
    // A table the field group named itself keeps that name, even where another group, made after
    // the storage migration, owns the `fg_` spelling of it.
    const custom = {
      ...record,
      fieldGroups: {
        special: {
          source: "code",
          settings: { slug: "special", dbName: "comp_custom" },
        },
      },
    };
    expect(
      coveredEntitiesOf(
        args,
        custom as never,
        new Set(["comp_custom", "fg_custom"])
      ).map(e => e.table)
    ).toEqual(["comp_custom"]);
    // And where the snapshot holds both spellings of a name the slug gives, the one the storage
    // migration left under the old naming is this group's.
    expect(
      coveredEntitiesOf(
        args,
        record as never,
        new Set(["comp_seo", "fg_seo"])
      ).map(e => e.table)
    ).toEqual(["comp_seo"]);
  });
});
