/**
 * The run `nextly migrations snapshot` makes once the developer confirms what hand-written
 * migrations make (`GenerateArgs.accountFor`): a migration that changes nothing, whose snapshot is
 * the configuration as it is and accounts for them.
 *
 * What separates a correct run from a broken one: a file with a statement in it (the hand-written
 * migration already makes the change, so a second file would make it again); a snapshot that
 * names none of them (the history stays unverifiable); a snapshot of the schema before the change
 * (the next run plans the change again); and nothing written where nothing differs, though a
 * legacy migration still needs accounting for.
 */
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import { generateMigration, type MinimalConfigEntity } from "../generate";

const NOW = new Date("2026-04-29T15:45:00.123Z");
const LATER = new Date("2026-04-29T16:00:00.000Z");
const LATEST = new Date("2026-04-29T16:15:00.000Z");

const POSTS: MinimalConfigEntity = {
  slug: "posts",
  tableName: "dc_posts",
  fields: [{ name: "description", type: "text", required: true }],
};

/** `POSTS` with the column a hand-written migration adds. */
const POSTS_WITH_EXCERPT: MinimalConfigEntity = {
  ...POSTS,
  fields: [...POSTS.fields, { name: "excerpt", type: "text" }],
};

const NAME = "20260429_155000_000_add_excerpt";
const HAND_WRITTEN = { migration: NAME, files: { [`${NAME}.sql`]: "a1" } };

describe("generateMigration accounting for hand-written migrations", () => {
  let migrationsDir: string;

  const run = (
    entity: MinimalConfigEntity,
    now: Date,
    accountFor?: readonly (typeof HAND_WRITTEN)[]
  ) =>
    generateMigration({
      name: accountFor === undefined ? "change" : "record_snapshot",
      dialect: "postgresql",
      migrationsDir,
      collections: [entity],
      singles: [],
      components: [],
      nonInteractive: true,
      now,
      ...(accountFor === undefined ? {} : { accountFor }),
    });

  beforeEach(async () => {
    migrationsDir = await mkdtemp(join(tmpdir(), "nextly-accounting-test-"));
    expect(await run(POSTS, NOW)).not.toBeNull();
  });

  it("writes a migration that changes nothing, whose snapshot is the configuration and accounts for them", async () => {
    const result = await run(POSTS_WITH_EXCERPT, LATER, [HAND_WRITTEN]);

    expect(result).not.toBeNull();
    const sql = await readFile(result!.sqlPath, "utf-8");
    expect(sql).not.toMatch(/ALTER TABLE|CREATE TABLE|ADD COLUMN/i);
    expect(sql).toContain("Written by `nextly migrations snapshot`");
    expect(sql).toContain(`--   ${NAME}`);
    expect(result!.operationCount).toBe(0);

    const snapshot = JSON.parse(await readFile(result!.snapshotPath, "utf-8"));
    expect(snapshot.accountsFor).toEqual([HAND_WRITTEN]);
    const posts = snapshot.snapshot.tables.find(
      (table: { name: string }) => table.name === "dc_posts"
    );
    expect(
      posts.columns.map((column: { name: string }) => column.name)
    ).toContain("excerpt");

    // From it, nothing is pending: the next run compares with the configuration as it is.
    expect(await run(POSTS_WITH_EXCERPT, LATEST)).toBeNull();
  });

  it("writes it where nothing differs, for a migration whose effects are already recorded", async () => {
    const result = await run(POSTS, LATER, [HAND_WRITTEN]);

    expect(result).not.toBeNull();
    const snapshot = JSON.parse(await readFile(result!.snapshotPath, "utf-8"));
    expect(snapshot.accountsFor).toEqual([HAND_WRITTEN]);
  });

  it("plans the change as ever when it accounts for none", async () => {
    const result = await run(POSTS_WITH_EXCERPT, LATER);

    expect(result).not.toBeNull();
    expect(await readFile(result!.sqlPath, "utf-8")).toMatch(/ADD COLUMN/i);
    const snapshot = JSON.parse(await readFile(result!.snapshotPath, "utf-8"));
    expect(snapshot).not.toHaveProperty("accountsFor");
  });
});
