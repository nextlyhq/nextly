/**
 * How `migrate:create`'s report groups a migration's changes: a change under the entity that owns
 * the table it changes, by the table's exact name; an entity's settings under it, a removed
 * entity's included; what else a file deletes beside the table changes, once each; the changes to
 * tables no entity owns under `other tables`; permissions last. The lines are the pending changes'
 * own (`pendingChangeLines`), so the report and `migrate:check` say a change alike.
 *
 * The expected lines are written out rather than built by the functions that build them, so a
 * line that moves group or changes words cannot agree with itself.
 */
import { describe, expect, it } from "vitest";

import type { Deletion } from "../../migrate/data-loss-consent";
import { pendingChangeLines } from "../../pending/pending-changes";
import type { Operation } from "../../pipeline/diff/types";
import type { PermissionChange } from "../declared-permissions";
import type { EntitySettingsChange } from "../entity-settings";
import {
  besideFileCaptures,
  formatWrittenFiles,
  mainMigrationCaptures,
} from "../written-files";

const addColumn = (tableName: string, name: string): Operation => ({
  type: "add_column",
  tableName,
  column: { name, type: "text", nullable: true },
});
const dropTable = (tableName: string): Operation => ({
  type: "drop_table",
  tableName,
});
const tableOf = (op: Operation): string =>
  op.type === "add_table"
    ? op.table.name
    : "tableName" in op
      ? op.tableName
      : "";

const operations = [
  addColumn("dc_posts_archive", "note"),
  addColumn("dc_posts", "summary"),
  dropTable("dc_posts_tags"),
  addColumn("sg_home", "hero"),
];
const settings: EntitySettingsChange[] = [
  { kind: "single", slug: "home", changes: ["admin.group"] },
  { kind: "collection", slug: "posts", changes: ["description"] },
  { kind: "collection", slug: "old", changes: ["removed"] },
];
const permissions: PermissionChange[] = [
  { kind: "owner", owner: "app", added: ["export-posts"], removed: [] },
];
const owning = (
  kind: "collection" | "single",
  slug: string,
  table: string,
  ...more: string[]
) => ({ kind, slug, table, tables: [table, `${table}_locales`, ...more] });
const entities = [
  owning("collection", "posts", "dc_posts"),
  owning("collection", "pages", "dc_pages"),
  owning("single", "home", "sg_home"),
];

describe("what a migration captures", () => {
  const captures = mainMigrationCaptures({
    operations,
    tableOf,
    moves: [],
    valueMoves: [
      {
        table: "dc_posts",
        column: "views",
        reason: "moved into the group stats; its values are copied there first",
      },
    ],
    deletions: [],
    settings,
    permissions,
    entities,
    dialect: "postgresql",
  });

  it("groups each change under its entity by the exact table name, then other tables, then permissions", () => {
    expect(captures).toEqual([
      {
        heading: "posts (collection)",
        // Its table changes, then the values a move copies, then its settings.
        lines: [
          "+ add_column dc_posts.summary (text)",
          "~ values of dc_posts.views: moved into the group stats; its values are copied there first",
          "~ settings posts: description",
        ],
      },
      // `pages` changed nothing, so it has no group.
      {
        heading: "home (single)",
        lines: [
          "+ add_column sg_home.hero (text)",
          "~ settings home (single): admin.group",
        ],
      },
      // A removed entity is named by its settings, after the declared ones.
      { heading: "old (collection)", lines: ["~ settings old: removed"] },
      // `dc_posts_archive` shares the `dc_posts` prefix and is not `posts`'s table.
      {
        heading: "other tables",
        lines: [
          "+ add_column dc_posts_archive.note (text)",
          "- drop_table dc_posts_tags",
        ],
      },
      { heading: "permissions", lines: ["~ permissions app: + export-posts"] },
    ]);
  });

  it("says each change in the pending changes' words, the values a move copies besides, and leaves none out", () => {
    const listed = captures.flatMap(group => group.lines).sort();
    const pending = [
      ...pendingChangeLines({
        tables: operations,
        beside: [],
        settings,
        permissions,
      }),
      // A move is decided by the run, so the pending changes, read before it, have no line for it.
      "~ values of dc_posts.views: moved into the group stats; its values are copied there first",
    ].sort();
    expect(listed).toEqual(pending);
  });
});

describe("what a migration deletes", () => {
  const capturesOf = (
    deletions: Deletion[],
    more: Partial<Parameters<typeof mainMigrationCaptures>[0]> = {}
  ) =>
    mainMigrationCaptures({
      operations: [],
      tableOf,
      moves: [],
      valueMoves: [],
      deletions,
      settings: [],
      permissions: [],
      entities: [
        ...entities,
        owning("collection", "old", "dc_old", "dc_old_tags"),
      ],
      dialect: "postgresql",
      ...more,
    });

  it("is listed under the entity that owns the table, under other tables where none does, and apart where no table is named", () => {
    expect(
      capturesOf([
        { kind: "table", table: "dc_old_locales" },
        { kind: "table", table: "dc_old_tags" },
        { kind: "table", table: "dc_old_notes" },
        {
          kind: "rows",
          table: "dc_posts",
          reason: "rows with no slug removed, so the column can be required",
        },
        { kind: "unnamed", description: "what a called function deletes" },
      ])
    ).toEqual([
      {
        heading: "posts (collection)",
        lines: [
          "- rows of dc_posts (rows with no slug removed, so the column can be required)",
        ],
      },
      {
        heading: "old (collection)",
        lines: ["- drop_table dc_old_locales", "- drop_table dc_old_tags"],
      },
      {
        heading: "other tables",
        lines: ["- drop_table dc_old_notes"],
      },
      {
        heading: "other statements",
        lines: ["- what a called function deletes"],
      },
    ]);
  });

  it("is said once where a table change names it, and only where it names that very one", () => {
    expect(
      capturesOf(
        [
          { kind: "table", table: "dc_old" },
          { kind: "column", table: "dc_posts", column: "views" },
          { kind: "column", table: "dc_posts", column: "price" },
          { kind: "column", table: "dc_pages", column: "views" },
        ],
        {
          operations: [
            dropTable("dc_old"),
            {
              type: "drop_column",
              tableName: "dc_posts",
              columnName: "views",
            } as Operation,
            {
              type: "change_column_type",
              tableName: "dc_posts",
              columnName: "price",
              fromType: "text",
              toType: "int4",
            },
          ],
        }
      ).map(({ heading, lines }) => [heading, lines])
    ).toEqual([
      [
        "posts (collection)",
        [
          "- drop_column dc_posts.views",
          "~ change_column_type dc_posts.price (text -> int4)",
        ],
      ],
      ["pages (collection)", ["- drop_column dc_pages.views"]],
      ["old (collection)", ["- drop_table dc_old"]],
    ]);
  });
});

describe("what a file beside the migration captures", () => {
  it("names its change by the kind of file, under its entity", () => {
    expect(
      besideFileCaptures({
        kind: "archive",
        entity: "fieldGroup",
        slug: "seo",
        table: "comp_seo",
        deletions: [],
      })
    ).toEqual([
      {
        heading: "seo (field group)",
        lines: ["~ fields leaving translation comp_seo"],
      },
    ]);
    expect(
      besideFileCaptures({
        kind: "create-only",
        entity: "collection",
        slug: "posts",
        table: "dc_posts",
        deletions: [],
      })[0].lines
    ).toEqual(["~ translations table dc_posts"]);
  });

  it("names what it drops after its change, but not the old column a type change replaces", () => {
    const linesOf = (kind: "disable" | "retypes", deletions: Deletion[]) =>
      besideFileCaptures({
        kind,
        entity: "collection",
        slug: "posts",
        table: "dc_posts",
        deletions,
      })[0].lines;

    expect(
      linesOf("disable", [
        {
          kind: "table",
          table: "dc_posts_locales",
          reason: "translation turned off for posts",
        },
      ])
    ).toEqual([
      "~ translations table dc_posts",
      "- drop_table dc_posts_locales (translation turned off for posts)",
    ]);
    expect(
      linesOf("retypes", [
        { kind: "column", table: "dc_posts_locales", column: "price" },
        { kind: "table", table: "dc_posts_old" },
      ])
    ).toEqual([
      "~ translations column types dc_posts",
      "- drop_table dc_posts_old",
    ]);
  });
});

describe("the report", () => {
  it("counts the files, names each by its path, and indents what each captures", () => {
    expect(
      formatWrittenFiles(
        [
          {
            path: "/site/migrations/a.sql",
            captures: [{ heading: "posts (collection)", lines: ["+ x"] }],
          },
          { path: "/site/migrations/meta/a.snapshot.json", captures: [] },
        ],
        path => path.replace("/site/", "")
      )
    ).toBe(
      [
        "Wrote 2 files:",
        "  migrations/a.sql",
        "    posts (collection)",
        "      + x",
        "  migrations/meta/a.snapshot.json",
      ].join("\n")
    );
    expect(
      formatWrittenFiles([{ path: "/site/a.sql", captures: [] }], path => path)
    ).toBe("Wrote 1 file:\n  /site/a.sql");
  });
});
