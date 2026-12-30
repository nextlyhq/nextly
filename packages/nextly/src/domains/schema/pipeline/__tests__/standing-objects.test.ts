/**
 * Which foreign keys need an index on SQLite, where dropping one a key needs is only noticed by a
 * later write. SQLite asks for a unique index on exactly the columns a key points at, so an index on
 * one column is needed by a key to that column alone, never by one to it and another.
 */
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readStandingObjects } from "../standing-objects";

let sqlite: Database.Database;

beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.exec(
    `CREATE TABLE posts (id text PRIMARY KEY, code text, tenant text);
     CREATE UNIQUE INDEX posts_code_key ON posts (code);
     CREATE UNIQUE INDEX posts_code_tenant ON posts (code, tenant);`
  );
});

afterEach(() => {
  sqlite.close();
});

/** The foreign keys `posts_code_key` is needed by. */
const neededBy = async () => {
  const [index] = await readStandingObjects(
    drizzle({ client: sqlite }),
    "sqlite",
    "posts",
    "posts_code_key"
  );
  if (index?.kind !== "index")
    throw new Error(`not an index: ${JSON.stringify(index)}`);
  return index.neededBy;
};

describe("the foreign keys an index on one column is needed by, on SQLite", () => {
  it.each([
    ["a key to that column", "FOREIGN KEY (c) REFERENCES posts (code)", true],
    [
      "a key to that column, in other letters",
      "FOREIGN KEY (c) REFERENCES Posts (CODE)",
      true,
    ],
    [
      "a key to that column and another",
      "FOREIGN KEY (c, t) REFERENCES posts (code, tenant)",
      false,
    ],
    [
      "a key to another column and that one",
      "FOREIGN KEY (t, c) REFERENCES posts (tenant, code)",
      false,
    ],
    ["a key to the table's own key", "FOREIGN KEY (c) REFERENCES posts", false],
    [
      "a key to both and one to that column alone",
      "FOREIGN KEY (c, t) REFERENCES posts (code, tenant), FOREIGN KEY (c) REFERENCES posts (code)",
      true,
    ],
  ])("%s", async (_, key, needed) => {
    sqlite.exec(`CREATE TABLE notes (c text, t text, ${key})`);
    expect(await neededBy()).toEqual(needed ? ["a foreign key of notes"] : []);
  });
});
