/**
 * While a hand-written migration that changes schema has no snapshot accounting for it, the
 * comparison `nextly migrate`, the production start, `migrate:fresh` and `migrate:check` make
 * names that migration and no pending change: what the configuration holds beyond the newest
 * snapshot may be exactly what the hand-written migration makes, which no snapshot can say.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../../config";
import type { appMigrationInputs } from "../../migrate-create/app-migration-inputs";
import { BLANK_FILE_LINE, blankLineHeader } from "../history-line";
import {
  differencesFromNewestSnapshot,
  nothingUnwritten,
  unwrittenChangesOf,
  unwrittenChangeLines,
} from "../unwritten-changes";

let dir: string;
let migrationsDir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-unverifiable-"));
  migrationsDir = join(dir, "migrations");
  mkdirSync(join(migrationsDir, "meta"), { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A hand-written migration of the folder, as `migrate:create --blank` lays it out. */
function handWritten(base: string, up: string): void {
  writeFileSync(
    join(migrationsDir, `${base}.sql`),
    [
      `-- Migration: ${base}`,
      "-- Generated at: 2026-11-30T10:15:00.000Z",
      blankLineHeader({ parent: null, merges: [] }).trimEnd(),
      "--",
      BLANK_FILE_LINE,
      "",
      "-- UP",
      up,
      "",
      "-- DOWN",
      "",
    ].join("\n")
  );
}

const posts = defineCollection({
  slug: "uv_posts",
  fields: [text({ name: "title" }), text({ name: "slug" })],
});

const asked = () => ({
  config: {
    collections: [posts],
    singles: [],
    fieldGroups: [],
    plugins: [],
    localization: undefined,
    db: { uiSchemaFile: "./ui-schema.json", migrationsDir },
  } as unknown as Parameters<typeof appMigrationInputs>[0]["config"],
  projectRoot: dir,
  migrationsDir,
  dialect: "postgresql" as const,
  logger: { warn: () => undefined, error: () => undefined },
});

describe("unwrittenChangesOf while the history is unverifiable", () => {
  it("names the hand-written migration and lists no pending change", async () => {
    // Without it, the declared collection is a pending change: the folder records no table.
    const before = await unwrittenChangesOf(asked());
    expect(before.tables.length).toBeGreaterThan(0);
    expect(before.unverifiable).toBeUndefined();

    handWritten(
      "20261130_101500_000_add_posts",
      `CREATE TABLE "dc_uv_posts" ("id" text PRIMARY KEY, "title" text, "slug" text);`
    );
    const changes = await unwrittenChangesOf(asked());

    expect(changes.unverifiable).toEqual(["20261130_101500_000_add_posts.sql"]);
    expect(changes.tables).toEqual([]);
    expect(changes.beside).toEqual([]);
    expect(changes.settings).toEqual([]);
    expect(changes.permissions).toEqual([]);
    expect(nothingUnwritten(changes)).toBe(true);
  });

  it("still lists the pending changes beside a hand-written backfill", async () => {
    handWritten(
      "20261130_101500_000_backfill",
      `UPDATE "dc_uv_posts" SET "slug" = "id";`
    );
    const changes = await unwrittenChangesOf(asked());

    expect(changes.unverifiable).toBeUndefined();
    expect(changes.tables.length).toBeGreaterThan(0);
    expect(nothingUnwritten(changes)).toBe(false);
  });
});

describe("differencesFromNewestSnapshot while the history is unverifiable", () => {
  it("lists what the configuration holds beyond the newest snapshot, as the comparison would", async () => {
    // The control: before the hand-written migration, both read the same changes.
    const verifiable = await unwrittenChangesOf(asked());
    expect(
      unwrittenChangeLines(await differencesFromNewestSnapshot(asked()))
    ).toEqual(unwrittenChangeLines(verifiable));

    handWritten(
      "20261130_101500_000_add_posts",
      `CREATE TABLE "dc_uv_posts" ("id" text PRIMARY KEY, "title" text, "slug" text);`
    );
    const differences = await differencesFromNewestSnapshot(asked());

    // The table the hand-written migration may make, which the judgement withholds.
    expect(differences.unverifiable).toBeUndefined();
    expect(unwrittenChangeLines(differences)).toEqual(
      unwrittenChangeLines(verifiable)
    );
    expect(differences.tables.length).toBeGreaterThan(0);
    expect((await unwrittenChangesOf(asked())).tables).toEqual([]);
  });
});
