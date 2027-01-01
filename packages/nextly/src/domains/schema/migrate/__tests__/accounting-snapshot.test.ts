/**
 * What `nextly migrations snapshot` finds, asks and records (`accounting-snapshot.ts`), over a
 * project folder as `migrate:create --blank` and `migrate:create` lay it out.
 *
 * What separates a correct record from a broken one: a record offered where every migration is
 * generated or a hand-written one only changes rows; differences other than `migrate:check`'s, or
 * none, while the configuration holds a change; a question that names other migrations; and,
 * once recorded, a history still unverifiable, a change still pending, or a hand-written file
 * touched.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../../config";
import type { appMigrationInputs } from "../../migrate-create/app-migration-inputs";
import { computeMigrationHash } from "../../migrate-create/snapshot-io";
import {
  accountingFindings,
  accountingFacts,
  accountingQuestion,
  recordAccountingSnapshot,
} from "../accounting-snapshot";
import { BLANK_FILE_LINE, blankLineHeader } from "../history-line";
import {
  nothingUnwritten,
  unwrittenChangeLines,
  unwrittenChangesOf,
} from "../unwritten-changes";

let dir: string;
let migrationsDir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-accounting-"));
  migrationsDir = join(dir, "migrations");
  mkdirSync(join(migrationsDir, "meta"), { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A hand-written migration of the folder, as `migrate:create --blank` lays it out. */
function handWritten(base: string, up: string): string {
  const file = join(migrationsDir, `${base}.sql`);
  writeFileSync(
    file,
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
  return file;
}

const posts = defineCollection({
  slug: "ac_posts",
  fields: [text({ name: "title" }), text({ name: "slug" })],
});

/** The project over a configuration declaring `collections`. */
const asked = (collections: unknown[] = [posts]) => ({
  config: {
    collections,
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

const CREATE_POSTS = `CREATE TABLE "dc_ac_posts" ("id" text PRIMARY KEY, "title" text, "slug" text);`;

describe("accountingFindings", () => {
  it("finds nothing to record where no hand-written migration changes the schema", async () => {
    expect(await accountingFindings(asked())).toBeNull();
    handWritten(
      "20261130_101500_000_backfill",
      `UPDATE "dc_ac_posts" SET "slug" = "id";`
    );
    expect(await accountingFindings(asked())).toBeNull();
  });

  it("names the hand-written migration and lists migrate:check's differences", async () => {
    // The control: what migrate:check lists for the configuration before the migration is there.
    const listed = unwrittenChangeLines(await unwrittenChangesOf(asked()));
    expect(listed.length).toBeGreaterThan(0);

    handWritten("20261130_101500_000_add_posts", CREATE_POSTS);
    const findings = await accountingFindings(asked());

    expect(findings).toEqual({
      migrations: ["20261130_101500_000_add_posts.sql"],
      differences: listed,
    });
  });
});

describe("accountingFacts and accountingQuestion", () => {
  it("states each migration and each change, and asks whether the migrations make them", () => {
    const findings = {
      migrations: ["20261130_101500_000_add_posts.sql"],
      differences: ["+ add_table dc_ac_posts"],
    };
    expect(accountingFacts(findings)).toEqual([
      "20261130_101500_000_add_posts.sql is hand-written and changes the schema, and no snapshot accounts for it",
      "The configuration differs from the newest snapshot: + add_table dc_ac_posts",
    ]);
    expect(accountingQuestion(findings)).toBe(
      "Do 20261130_101500_000_add_posts.sql make exactly these changes?"
    );
  });

  it("with no difference, says so and asks whether their effects are already captured", () => {
    const findings = {
      migrations: ["20261130_101500_000_index.sql"],
      differences: [],
    };
    expect(accountingFacts(findings)).toEqual([
      "20261130_101500_000_index.sql is hand-written and changes the schema, and no snapshot accounts for it",
      "The newest snapshot and the configuration do not differ",
    ]);
    expect(accountingQuestion(findings)).toBe(
      "Are their effects already in the newest snapshot and the configuration?"
    );
  });
});

describe("recordAccountingSnapshot", () => {
  it("accounts for the migration, leaves its file byte for byte, and leaves nothing pending", async () => {
    const file = handWritten("20261130_101500_000_add_posts", CREATE_POSTS);
    const before = readFileSync(file);
    const findings = await accountingFindings(asked());
    expect(findings).not.toBeNull();

    const written = await recordAccountingSnapshot({
      ...asked(),
      migrations: findings!.migrations,
      now: new Date("2026-11-30T10:30:00.000Z"),
    });

    expect(
      JSON.parse(readFileSync(written.snapshot, "utf-8")).accountsFor
    ).toEqual([
      {
        migration: "20261130_101500_000_add_posts",
        files: {
          "20261130_101500_000_add_posts.sql": computeMigrationHash(
            before.toString("utf-8")
          ),
        },
      },
    ]);
    expect(readFileSync(file).equals(before)).toBe(true);
    // The history is verifiable again, and nothing is pending: the snapshot holds what it makes.
    expect(await accountingFindings(asked())).toBeNull();
    const changes = await unwrittenChangesOf(asked());
    expect(changes.unverifiable).toBeUndefined();
    expect(nothingUnwritten(changes)).toBe(true);
  });
});
