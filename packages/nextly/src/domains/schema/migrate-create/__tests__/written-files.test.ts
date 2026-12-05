/**
 * How `migrate:create`'s report groups a migration's changes: an entity's table changes under it
 * only when they change the entity's own table, by its exact name, as the migration's header names
 * it; an entity's settings under it, a removed entity's included; the table changes no entity's
 * own table explains under `other tables`; permissions last. The lines are the pending changes'
 * own (`pendingChangeLines`), so the report and `migrate:check` say a change alike.
 *
 * The expected lines are written out rather than built by the functions that build them, so a
 * line that moves group or changes words cannot agree with itself.
 */
import { describe, expect, it } from "vitest";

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
const entities = [
  { kind: "collection" as const, slug: "posts", tableName: "dc_posts" },
  { kind: "collection" as const, slug: "pages", tableName: "dc_pages" },
  { kind: "single" as const, slug: "home", tableName: "sg_home" },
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
    settings,
    permissions,
    entities,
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

describe("what a file beside the migration captures", () => {
  it("names its change by the kind of file, under its entity", () => {
    expect(
      besideFileCaptures({
        kind: "archive",
        entity: "fieldGroup",
        slug: "seo",
        table: "comp_seo",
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
      })[0].lines
    ).toEqual(["~ translations table dc_posts"]);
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
