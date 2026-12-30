/**
 * The changes not yet in a migration grouped by entity (`entityChangesOf`), as the development
 * server names them. What separates a correct view from a broken one: a change the view leaves
 * out, or says in other words, where `migrate:check` lists it (each case compares with
 * `unwrittenChangeLines`); a table change named under its table where an entity owns it; a field
 * moving to its per-language table shown as a plain drop.
 */
import { describe, expect, it } from "vitest";

import type { PerLanguageMove } from "../../../i18n/per-language-move-guidance";
import {
  type UnwrittenChanges,
  unwrittenChangeLines,
} from "../../migrate/unwritten-changes";
import type { Operation } from "../../pipeline/diff/types";
import { entityChangesOf, PERMISSIONS_LABEL } from "../entity-changes";

const owners = new Map([
  ["dc_posts", { kind: "collection" as const, slug: "posts" }],
  ["single_about", { kind: "single" as const, slug: "about" }],
  ["fg_seo", { kind: "fieldGroup" as const, slug: "seo" }],
]);

const addColumn = (tableName: string, name: string): Operation =>
  ({
    type: "add_column",
    tableName,
    column: { name, type: "text", nullable: true },
  }) as Operation;

const dropColumn = (tableName: string, columnName: string): Operation =>
  ({ type: "drop_column", tableName, columnName }) as Operation;

/** A comparison's result with nothing in it but what a case gives. */
function changes(part: Partial<UnwrittenChanges>): UnwrittenChanges {
  return {
    tables: [],
    beside: [],
    settings: [],
    permissions: [],
    noSnapshot: false,
    owners,
    ...part,
  };
}

/** Every line the view holds, in no particular order. */
const linesOf = (view: ReturnType<typeof entityChangesOf>): string[] =>
  view.flatMap(group => group.lines).sort();

describe("entityChangesOf", () => {
  it("lists every change migrate:check lists, in its words, under the entity it belongs to", () => {
    const pending = changes({
      tables: [
        addColumn("dc_posts", "summary"),
        addColumn("single_about", "note"),
      ],
      beside: [{ kind: "translations table", table: "dc_posts" }],
      settings: [
        {
          kind: "collection",
          slug: "posts",
          changes: ["description", "fields.summary (added)"],
        },
        { kind: "single", slug: "about", changes: ["fields.note (added)"] },
        { kind: "fieldGroup", slug: "seo", changes: ["admin.group"] },
      ],
      permissions: [
        { kind: "owner", owner: "@acme/forms", added: ["export"], removed: [] },
      ],
    });
    const view = entityChangesOf(pending);

    // Nothing left out, nothing reworded: the same lines migrate:check prints.
    expect(linesOf(view)).toEqual([...unwrittenChangeLines(pending)].sort());
    // Each grouped under its entity, a table change and a settings change alike.
    expect(view.map(group => group.label)).toEqual([
      "posts",
      "about (single)",
      "seo (field group)",
      PERMISSIONS_LABEL,
    ]);
    const posts = view.find(group => group.label === "posts");
    expect(posts?.lines).toEqual([
      "+ add_column dc_posts.summary (text)",
      "~ translations table dc_posts",
      "~ settings posts: description, fields.summary (added)",
    ]);
  });

  it("names a table no declared entity owns by its table", () => {
    const pending = changes({
      tables: [
        { type: "drop_table", tableName: "dc_gone" } as Operation,
        addColumn("app_extension", "flag"),
      ],
      settings: [{ kind: "collection", slug: "gone", changes: ["removed"] }],
    });
    const view = entityChangesOf(pending);

    expect(linesOf(view)).toEqual([...unwrittenChangeLines(pending)].sort());
    expect(view.map(group => group.label)).toEqual([
      "table dc_gone",
      "table app_extension",
      "gone",
    ]);
  });

  it("says a field moving to its per-language table moves, as migrate:check does", () => {
    const moves: PerLanguageMove[] = [
      {
        table: "dc_posts",
        localesTable: "dc_posts_locales",
        fields: [{ name: "title", type: "text" }],
        columns: ["title"],
      },
    ];
    const pending = changes({
      tables: [dropColumn("dc_posts", "title")],
      perLanguageMoves: moves,
    });
    const view = entityChangesOf(pending);

    expect(view).toEqual([
      {
        label: "posts",
        lines: ["- drop_column dc_posts.title (moves to dc_posts_locales)"],
      },
    ]);
    expect(linesOf(view)).toEqual([...unwrittenChangeLines(pending)].sort());
  });

  it("is empty where migrate:check lists nothing", () => {
    expect(entityChangesOf(changes({}))).toEqual([]);
  });
});
