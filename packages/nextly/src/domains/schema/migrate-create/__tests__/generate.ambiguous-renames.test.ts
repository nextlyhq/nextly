/**
 * `migrate:create --accept-renames` applies a rename only where it is the one pairing for both of its
 * fields, and refuses, writing nothing, where a field could be renamed to more than one other.
 *
 * Every field removed from a table is offered as a rename of every field added to it. With two
 * removed and two added, which old field a new one continues cannot be told from their names, and
 * accepting every pair once gave the alphabetical pairing: `author`/`editor` → `writer`/`reviewer`
 * became `author` → `reviewer` and `editor` → `writer`, each field's values under the other's name,
 * with no word said. Main-table columns and the columns of an entity's translations table follow one
 * rule. On every dialect, and once applied to a SQLite database to read where the values went.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { parseSqlSections } from "../../migrate/sql-sections";
import { generateMigration, type MinimalConfigEntity } from "../generate";

const posts = (
  fields: MinimalConfigEntity["fields"],
  localized = false
): MinimalConfigEntity => ({
  slug: "posts",
  tableName: "dc_posts",
  ...(localized ? { localized: true } : {}),
  fields,
});

const text = (name: string, localized?: boolean) => ({
  name,
  type: "text",
  ...(localized === undefined ? {} : { localized }),
});

/** The refusal of an ambiguous rename, as a caller reads it. */
const AMBIGUOUS = {
  code: "VALIDATION_ERROR",
  publicData: {
    errors: [expect.objectContaining({ code: "FIELD_RENAME_AMBIGUOUS" })],
  },
};

describe.each(["postgresql", "mysql", "sqlite"] as const)(
  "renames --accept-renames applies (%s)",
  (dialect: SupportedDialect) => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "nextly-ambiguous-renames-"));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    const run = (entity: MinimalConfigEntity, name: string, minute: number) =>
      generateMigration({
        name,
        dialect,
        migrationsDir: dir,
        defaultLocale: "en",
        collections: [entity],
        singles: [],
        components: [],
        nonInteractive: true,
        autoAcceptRenames: name !== "one",
        now: new Date(Date.UTC(2026, 11, 24, 12, minute)),
      });

    /** The UP of every file the second run writes, after a first for `before`. */
    async function secondRun(
      before: MinimalConfigEntity,
      after: MinimalConfigEntity
    ): Promise<string> {
      await run(before, "one", 0);
      const first = new Set(await readdir(dir));
      await run(after, "two", 1);
      const written = (await readdir(dir))
        .filter(name => name.endsWith(".sql") && !first.has(name))
        .sort();
      const texts = await Promise.all(
        written.map(name => readFile(resolve(dir, name), "utf-8"))
      );
      return texts.map(t => parseSqlSections(t).upSql).join("\n");
    }

    const renames = (up: string) =>
      [...up.matchAll(/RENAME COLUMN [`"](\w+)[`"] TO [`"](\w+)[`"]/g)].map(
        m => `${m[1]}->${m[2]}`
      );

    async function refusedWritingNothing(
      before: MinimalConfigEntity,
      after: MinimalConfigEntity
    ): Promise<void> {
      await run(before, "one", 0);
      const written = (await readdir(dir, { recursive: true })).sort();
      await expect(run(after, "two", 1)).rejects.toMatchObject(AMBIGUOUS);
      expect((await readdir(dir, { recursive: true })).sort()).toEqual(
        written
      );
    }

    it("refuses two text fields removed and two added, writing nothing", async () => {
      await refusedWritingNothing(
        posts([text("author"), text("editor")]),
        posts([text("writer"), text("reviewer")])
      );
    });

    it("refuses a checkbox and a text field removed and two text fields added, writing nothing", async () => {
      await refusedWritingNothing(
        posts([{ name: "handled", type: "checkbox" }, text("platform")]),
        posts([text("company"), text("channel")])
      );
    });

    it("refuses one text field removed and two added, since either could be its new name", async () => {
      await refusedWritingNothing(
        posts([text("author")]),
        posts([text("writer"), text("reviewer")])
      );
    });

    it("refuses two translated fields removed and two added, in the translations table too", async () => {
      await refusedWritingNothing(
        posts([text("author", true), text("editor", true)], true),
        posts([text("writer", true), text("reviewer", true)], true)
      );
    });

    it("renames one field removed and one added", async () => {
      const up = await secondRun(
        posts([text("author")]),
        posts([text("writer")])
      );
      expect(renames(up)).toEqual(["author->writer"]);
    });

    it("renames one translated field removed and one added, in the translations table", async () => {
      const up = await secondRun(
        posts([text("author", true)], true),
        posts([text("writer", true)], true)
      );
      expect(renames(up)).toEqual(["author->writer"]);
    });
  }
);

describe("renames applied to a SQLite database", () => {
  let dir: string;
  let db: Database.Database;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "nextly-ambiguous-renames-applied-"));
    db = new Database(":memory:");
  });
  afterEach(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  /** Writes a migration for `fields` and applies its UP; null where none was written. */
  async function migrateTo(
    fields: MinimalConfigEntity["fields"],
    minute: number,
    renames:
      | { acceptAll: true }
      | { answers: ReadonlyArray<readonly [string, string]> }
  ) {
    const result = await generateMigration({
      name: `step_${minute}`,
      dialect: "sqlite",
      migrationsDir: dir,
      collections: [posts(fields)],
      singles: [],
      components: [],
      nonInteractive: true,
      ...("acceptAll" in renames
        ? { autoAcceptRenames: true }
        : {
            // The answers a person gives at a terminal, one pair at a time.
            decideRenames: candidates =>
              Promise.resolve(
                candidates.map(candidate => ({
                  candidate,
                  accepted: renames.answers.some(
                    ([from, to]) =>
                      candidate.fromColumn === from &&
                      candidate.toColumn === to
                  ),
                }))
              ),
          }),
      now: new Date(Date.UTC(2026, 11, 24, 13, minute)),
    });
    if (result === null) return null;
    db.exec(
      parseSqlSections(await readFile(resolve(result.sqlPath), "utf-8")).upSql
    );
    return result;
  }

  const row = () =>
    db.prepare("SELECT * FROM dc_posts WHERE id = 'p1'").get() as Record<
      string,
      unknown
    >;

  it("keeps each value under the field it belongs to", async () => {
    await migrateTo([text("author"), text("editor")], 0, { answers: [] });
    db.prepare(
      "INSERT INTO dc_posts (id, title, slug, author, editor) VALUES ('p1', 'One', 'one', 'Ann', 'Ed')"
    ).run();

    // Accepting every pair is refused, and the database is as it was.
    await expect(
      migrateTo([text("writer"), text("reviewer")], 1, { acceptAll: true })
    ).rejects.toMatchObject(AMBIGUOUS);
    expect(row()).toMatchObject({ author: "Ann", editor: "Ed" });

    // Each pair answered on its own: the author writes, the editor reviews.
    await migrateTo([text("writer"), text("reviewer")], 2, {
      answers: [
        ["author", "writer"],
        ["editor", "reviewer"],
      ],
    });
    expect(row()).toMatchObject({ writer: "Ann", reviewer: "Ed" });
    expect(row()).not.toHaveProperty("author");
  });
});
