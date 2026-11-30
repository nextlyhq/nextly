/**
 * What a hand-written migration does, read from the statements of its UP section: rows only, the
 * schema, or nothing. Only `INSERT`, `UPDATE` and `DELETE` change rows alone; any other statement,
 * one this cannot classify included, counts as changing the schema.
 */
import { describe, expect, it } from "vitest";

import { handWrittenEffect } from "../classify-hand-written";

/** A hand-written migration's file, as `migrate:create --blank` lays one out. */
const file = (up: string, down = "") =>
  [
    "-- Migration: 20261130_101500_000_hand_written",
    "-- Generated at: 2026-11-30T10:15:00.000Z",
    "-- Dialect: PostgreSQL",
    "-- Parent: none",
    "--",
    "-- This is a blank migration file for custom SQL.",
    "",
    "-- UP",
    up,
    "",
    "-- DOWN",
    down,
    "",
  ].join("\n");

describe("handWrittenEffect", () => {
  it("a row update is data only", () => {
    expect(
      handWrittenEffect(
        file(
          `UPDATE "dc_posts" SET "slug" = lower("title") WHERE "slug" IS NULL;`
        ),
        "postgresql"
      )
    ).toBe("data");
  });

  it("an insert and a delete are data only", () => {
    expect(
      handWrittenEffect(
        file(
          `INSERT INTO "dc_tags" ("id", "name") VALUES ('a', 'news');\nDELETE FROM "dc_tags" WHERE "name" = '';`
        ),
        "sqlite"
      )
    ).toBe("data");
  });

  it("an unknown statement changes schema", () => {
    expect(handWrittenEffect(file("FROBNICATE dc_posts;"), "postgresql")).toBe(
      "schema"
    );
  });

  it("a column added changes schema, beside a backfill", () => {
    expect(
      handWrittenEffect(
        file(
          `ALTER TABLE "dc_posts" ADD COLUMN "slug" text;\nUPDATE "dc_posts" SET "slug" = "id";`
        ),
        "postgresql"
      )
    ).toBe("schema");
  });

  it("an index created changes schema", () => {
    expect(
      handWrittenEffect(
        file("CREATE INDEX `posts_slug_idx` ON `dc_posts` (`slug`);"),
        "mysql"
      )
    ).toBe("schema");
  });

  // A data-modifying CTE or a PL/pgSQL block may change anything: this reads the leading keyword
  // only, so it cannot tell, and counts it as changing schema.
  it("a statement led by WITH or DO changes schema", () => {
    expect(
      handWrittenEffect(
        file(
          `WITH stale AS (SELECT "id" FROM "dc_posts") UPDATE "dc_posts" SET "slug" = NULL WHERE "id" IN (SELECT "id" FROM stale);`
        ),
        "postgresql"
      )
    ).toBe("schema");
    expect(
      handWrittenEffect(
        file(`DO $$ BEGIN UPDATE "dc_posts" SET "slug" = NULL; END $$;`),
        "postgresql"
      )
    ).toBe("schema");
  });

  it("reads the UP section only: a DOWN that drops a column leaves a backfill data only", () => {
    expect(
      handWrittenEffect(
        file(
          `UPDATE "dc_posts" SET "slug" = "id";`,
          `ALTER TABLE "dc_posts" DROP COLUMN "slug";`
        ),
        "postgresql"
      )
    ).toBe("data");
  });

  it("a file of comments only does nothing", () => {
    expect(handWrittenEffect(file("-- nothing yet"), "postgresql")).toBe(
      "nothing"
    );
  });

  // A file that runs outside a transaction may bracket its own: the brackets change neither the
  // rows nor the schema.
  it("transaction brackets around a backfill leave it data only", () => {
    expect(
      handWrittenEffect(
        `-- nextly:no-transaction\n${file(`BEGIN;\nUPDATE "dc_posts" SET "slug" = "id";\nCOMMIT;`)}`,
        "postgresql"
      )
    ).toBe("data");
  });

  it("a statement in a string or a comment is not read as one", () => {
    expect(
      handWrittenEffect(
        file(
          `UPDATE "dc_posts" SET "note" = 'ALTER TABLE x; DROP TABLE y;'; /* CREATE INDEX z ON w (v); */`
        ),
        "postgresql"
      )
    ).toBe("data");
  });

  it("a file with no UP marker is read whole, as the runner reads it", () => {
    expect(
      handWrittenEffect(
        `ALTER TABLE "dc_posts" ADD COLUMN "slug" text;`,
        "sqlite"
      )
    ).toBe("schema");
    expect(
      handWrittenEffect(`UPDATE "dc_posts" SET "slug" = "id";`, "sqlite")
    ).toBe("data");
  });
});
