/**
 * A move of text kept for each language, its statements run on an in-memory SQLite database laid
 * out as an entity keeps such text: its structure on the entity's own table, each language's text
 * in the translations table. What a read needs is checked row by row:
 * - into a group, each language's text arrives at its key, a blank one stays NULL where the group
 *   held nothing, and the structure is an object exactly where some language has text;
 * - out of a group, each language's text arrives in the field's own column, and a value left in
 *   the structure goes to the default language's blank row;
 * - between groups, each language's text arrives in the other group's column.
 *
 * Broken in the plausible ways, these read differently: a copy with no structure leaves the text
 * unread; one that writes `{}` for a language with nothing changes what that language stores; one
 * that clears before checking arrival loses a text it could not read.
 */
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { translatedMoveStatements } from "../translated-moves";

let db: Database.Database | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
});

const TEXT_TARGET = {
  table: "t_locales",
  dialect: "sqlite" as const,
  kind: "text" as const,
  columnType: "text",
};

/** An entity's two tables, with `main` and `locales` columns as given. */
function tables(main: string[], locales: string[]): Database.Database {
  const opened = new Database(":memory:");
  opened.exec(
    `CREATE TABLE "t" ("id" TEXT PRIMARY KEY${main.map(c => `, "${c}" TEXT`).join("")});`
  );
  opened.exec(
    `CREATE TABLE "t_locales" ("id" INTEGER PRIMARY KEY, "_parent" TEXT NOT NULL, "_locale" TEXT NOT NULL${locales.map(c => `, "${c}" TEXT`).join("")});`
  );
  db = opened;
  return opened;
}

function run(database: Database.Database, statements: readonly string[]): void {
  for (const statement of statements) database.exec(statement);
}

/** Every translations row's `column`, by entry and language. */
function inLocales(
  database: Database.Database,
  column: string
): Record<string, unknown> {
  const rows = database
    .prepare(
      `SELECT "_parent" AS p, "_locale" AS l, "${column}" AS v FROM "t_locales"`
    )
    .all() as { p: string; l: string; v: unknown }[];
  return Object.fromEntries(rows.map(row => [`${row.p}/${row.l}`, row.v]));
}

/** Every entry's `column` on the entity's own table. */
function onMain(
  database: Database.Database,
  column: string
): Record<string, unknown> {
  const rows = database
    .prepare(`SELECT "id" AS id, "${column}" AS v FROM "t"`)
    .all() as { id: string; v: unknown }[];
  return Object.fromEntries(rows.map(row => [row.id, row.v]));
}

describe("a move of text kept for each language, on SQLite", () => {
  it("carries each language's text into a group, making its structure only where a language has text", () => {
    const d = tables(["meta"], ["subtitle"]);
    run(d, [
      `INSERT INTO "t" ("id", "meta") VALUES ('a', NULL), ('b', NULL), ('c', '{"rank":1}');`,
      `INSERT INTO "t_locales" ("_parent", "_locale", "subtitle") VALUES ('a', 'en', 'A'), ('a', 'es', 'a'), ('b', 'en', ''), ('b', 'es', NULL), ('c', 'en', 'C');`,
      `ALTER TABLE "t_locales" ADD COLUMN "meta" TEXT;`,
    ]);
    const moved = translatedMoveStatements(
      {
        from: { kind: "column", column: "subtitle" },
        to: { kind: "json", column: "meta", keys: ["subtitle"] },
      },
      {
        dialect: "sqlite",
        main: "t",
        locales: "t_locales",
        defaultLocale: "en",
      },
      TEXT_TARGET
    );
    run(d, [
      ...moved.stops,
      ...moved.copies,
      ...moved.arrivals,
      ...moved.clears,
    ]);

    expect(inLocales(d, "meta")).toEqual({
      "a/en": '{"subtitle":"A"}',
      "a/es": '{"subtitle":"a"}',
      // Blank, or nothing, where the group held nothing: still nothing.
      "b/en": null,
      "b/es": null,
      "c/en": '{"subtitle":"C"}',
    });
    // An object where a language has text; a structure holding other values keeps them.
    expect(onMain(d, "meta")).toEqual({ a: "{}", b: null, c: '{"rank":1}' });
  });

  it("carries each language's text out of a group, and a value left in the structure to the default language's blank row", () => {
    const d = tables(["meta"], ["meta"]);
    run(d, [
      `INSERT INTO "t" ("id", "meta") VALUES ('a', '{"rank":1}'), ('b', '{"subtitle":"left"}');`,
      `INSERT INTO "t_locales" ("_parent", "_locale", "meta") VALUES ('a', 'en', '{"subtitle":"A","tag":"x"}'), ('a', 'es', '{"subtitle":"a"}'), ('b', 'en', NULL), ('b', 'es', '{"subtitle":"b"}');`,
      `ALTER TABLE "t_locales" ADD COLUMN "subtitle" TEXT;`,
    ]);
    const moved = translatedMoveStatements(
      {
        from: { kind: "json", column: "meta", keys: ["subtitle"] },
        to: { kind: "column", column: "subtitle" },
      },
      {
        dialect: "sqlite",
        main: "t",
        locales: "t_locales",
        defaultLocale: "en",
      },
      TEXT_TARGET
    );
    run(d, [
      ...moved.stops,
      ...moved.copies,
      ...moved.arrivals,
      ...moved.clears,
    ]);

    expect(inLocales(d, "subtitle")).toEqual({
      "a/en": "A",
      "a/es": "a",
      // The structure's leftover, in the default language, which held nothing.
      "b/en": "left",
      "b/es": "b",
    });
    // The key is gone everywhere; a language left with no text holds NULL again.
    expect(inLocales(d, "meta")).toEqual({
      "a/en": '{"tag":"x"}',
      "a/es": null,
      "b/en": null,
      "b/es": null,
    });
    expect(onMain(d, "meta")).toEqual({ a: '{"rank":1}', b: "{}" });
  });

  it("carries each language's text between two groups", () => {
    const d = tables(["meta", "seo"], ["meta", "seo"]);
    run(d, [
      `INSERT INTO "t" ("id", "meta", "seo") VALUES ('a', '{}', NULL);`,
      `INSERT INTO "t_locales" ("_parent", "_locale", "meta", "seo") VALUES ('a', 'en', '{"subtitle":"A"}', NULL), ('a', 'es', '{"subtitle":"a"}', NULL);`,
    ]);
    const moved = translatedMoveStatements(
      {
        from: { kind: "json", column: "meta", keys: ["subtitle"] },
        to: { kind: "json", column: "seo", keys: ["subtitle"] },
      },
      {
        dialect: "sqlite",
        main: "t",
        locales: "t_locales",
        defaultLocale: "en",
      },
      TEXT_TARGET
    );
    run(d, [
      ...moved.stops,
      ...moved.copies,
      ...moved.arrivals,
      ...moved.clears,
    ]);

    expect(inLocales(d, "seo")).toEqual({
      "a/en": '{"subtitle":"A"}',
      "a/es": '{"subtitle":"a"}',
    });
    expect(inLocales(d, "meta")).toEqual({ "a/en": null, "a/es": null });
    expect(onMain(d, "seo")).toEqual({ a: "{}" });
  });
});
