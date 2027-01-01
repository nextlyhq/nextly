/**
 * The hand-written migrations that make a history unverifiable: each one that changes schema and
 * that no snapshot accounts for, whatever order the files' names sort in. A snapshot accounts for
 * a hand-written migration only by naming it with its files as they read then (`accountsFor`); one
 * recorded before snapshots named them accounts for none, and filename order plays no part.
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

import type { AccountedMigration } from "../../migrate-create/snapshot-io";
import { BLANK_FILE_LINE, blankLineHeader } from "../history-line";
import {
  asAccountedFor,
  unverifiableHandWritten,
} from "../hand-written-history";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-hand-written-"));
  mkdirSync(join(dir, "meta"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const ADD_SLUG = `ALTER TABLE "dc_posts" ADD COLUMN "slug" text;`;
const BACKFILL = `UPDATE "dc_posts" SET "slug" = "id" WHERE "slug" IS NULL;`;

/** A generated migration: its file and its snapshot, naming what it accounts for where given. */
function generated(
  base: string,
  parent: string | null,
  accountsFor?: AccountedMigration[]
): void {
  writeFileSync(join(dir, `${base}.sql`), "-- UP\nSELECT 1;\n-- DOWN\n");
  writeFileSync(
    join(dir, "meta", `${base}.snapshot.json`),
    JSON.stringify({
      version: 1,
      migrationHash: "a".repeat(64),
      snapshot: { tables: [] },
      parent,
      migration: base,
      ...(accountsFor === undefined ? {} : { accountsFor }),
    })
  );
}

/** A hand-written migration, as `migrate:create --blank` lays it out, written from `parent`. */
function handWritten(
  base: string,
  parent: string | null,
  up: string,
  file = `${base}.sql`
): void {
  writeFileSync(
    join(dir, file),
    [
      `-- Migration: ${base}`,
      "-- Generated at: 2026-11-30T10:15:00.000Z",
      blankLineHeader({ parent, merges: [] }).trimEnd(),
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

const SLUG = "20261102_000000_000_add_slug";

/** A hand-written `SLUG` from a first migration, and a later snapshot that accounts for it. */
async function accountedSlug(): Promise<void> {
  generated("20261101_000000_000_first", null);
  handWritten(SLUG, "20261101_000000_000_first", ADD_SLUG);
  generated(
    "20261103_000000_000_later",
    SLUG,
    await asAccountedFor(dir, [SLUG])
  );
}

/** `SLUG` as it is named once it changed since `accountedSlug`'s snapshot. */
const changed = (
  how: "edited" | "deleted" | "added",
  file = `${SLUG}.sql`
) => ({ file, changed: { record: "20261103_000000_000_later", how } });

/** The files `unverifiableHandWritten` names. */
const filesNamed = async (
  ...args: Parameters<typeof unverifiableHandWritten>
): Promise<string[]> =>
  (await unverifiableHandWritten(...args)).map(each => each.file);

describe("unverifiableHandWritten", () => {
  it("names a hand-written migration that changes schema where no snapshot accounts for it", async () => {
    generated("20261101_000000_000_first", null);
    handWritten(
      "20261102_000000_000_add_slug",
      "20261101_000000_000_first",
      ADD_SLUG
    );

    expect(await filesNamed(dir, "postgresql")).toEqual([
      "20261102_000000_000_add_slug.sql",
    ]);
  });

  it("names one in a folder with no snapshot at all", async () => {
    handWritten("20261102_000000_000_add_slug", null, ADD_SLUG);

    expect(await filesNamed(dir, "sqlite")).toEqual([
      "20261102_000000_000_add_slug.sql",
    ]);
  });

  it("names none for a hand-written backfill, which changes rows alone", async () => {
    generated("20261101_000000_000_first", null);
    handWritten(
      "20261102_000000_000_backfill",
      "20261101_000000_000_first",
      BACKFILL
    );

    expect(await filesNamed(dir, "postgresql")).toEqual([]);
  });

  it("names none for a hand-written migration of comments only, as a recorded merge is", async () => {
    generated("20261101_000000_000_first", null);
    handWritten(
      "20261102_000000_000_record_merge",
      "20261101_000000_000_first",
      "-- nothing to run"
    );

    expect(await filesNamed(dir, "postgresql")).toEqual([]);
  });

  // Filename order plays no part: a generated snapshot recorded after the hand-written migration
  // sorts later, and still accounts for it only by naming it.
  it("names it whether it sorts before or after the newest generated migration", async () => {
    generated("20261101_000000_000_first", null);
    handWritten(
      "20261102_000000_000_add_slug",
      "20261101_000000_000_first",
      ADD_SLUG
    );
    generated("20261103_000000_000_later", "20261102_000000_000_add_slug");

    expect(await filesNamed(dir, "postgresql")).toEqual([
      "20261102_000000_000_add_slug.sql",
    ]);
  });

  it("names none once a snapshot names it as accounted for", async () => {
    await accountedSlug();

    expect(await filesNamed(dir, "postgresql")).toEqual([]);
  });

  // The snapshot was confirmed to hold what the migration made then. Edited, it makes something no
  // snapshot was compared with, and only a deploy would tell.
  it("names it again once it is edited after a snapshot accounted for it", async () => {
    await accountedSlug();
    handWritten(
      SLUG,
      "20261101_000000_000_first",
      `${ADD_SLUG}\nALTER TABLE "dc_posts" ADD COLUMN "size" integer;`
    );

    expect(await filesNamed(dir, "postgresql")).toEqual([`${SLUG}.sql`]);
    // And by which snapshot it was accounted for; one no snapshot ever named has none.
    handWritten("20261104_000000_000_index", null, ADD_SLUG);
    expect(await unverifiableHandWritten(dir, "postgresql")).toEqual([
      changed("edited"),
      { file: "20261104_000000_000_index.sql" },
    ]);

    // Put back as it was, it is accounted for again.
    handWritten(SLUG, "20261101_000000_000_first", ADD_SLUG);
    expect(await filesNamed(dir, "postgresql")).toEqual([
      "20261104_000000_000_index.sql",
    ]);
  });

  // The snapshot holds what it made, which no migration of the folder makes any more.
  it("names one edited to change rows alone after a snapshot accounted for it, and one deleted", async () => {
    await accountedSlug();
    handWritten(SLUG, "20261101_000000_000_first", BACKFILL);
    expect(await unverifiableHandWritten(dir, "postgresql")).toEqual([
      changed("edited"),
    ]);

    rmSync(join(dir, `${SLUG}.sql`));
    expect(await unverifiableHandWritten(dir, "postgresql")).toEqual([
      changed("deleted"),
    ]);
  });

  it("names none for one a checkout gave other line endings", async () => {
    await accountedSlug();
    const path = join(dir, `${SLUG}.sql`);
    const text = readFileSync(path, "utf-8");
    expect(text).not.toContain("\r\n");
    writeFileSync(path, text.replaceAll("\n", "\r\n"));

    expect(await filesNamed(dir, "postgresql")).toEqual([]);
  });

  // Each dialect is told by the file it runs.
  it("names an edited dialect variant, and one added since, on that dialect alone", async () => {
    const variant = (dialect: string, up: string) =>
      handWritten(SLUG, null, up, `${SLUG}.${dialect}.sql`);
    variant("postgresql", ADD_SLUG);
    await accountedSlug();
    for (const dialect of ["sqlite", "postgresql", "mysql"] as const) {
      expect(await unverifiableHandWritten(dir, dialect), dialect).toEqual([]);
    }

    variant("postgresql", `${ADD_SLUG}\n${ADD_SLUG}`);
    variant("mysql", ADD_SLUG);

    expect(await unverifiableHandWritten(dir, "sqlite")).toEqual([]);
    expect(await unverifiableHandWritten(dir, "postgresql")).toEqual([
      changed("edited", `${SLUG}.postgresql.sql`),
    ]);
    // Nothing was edited here: a file the snapshot never read now runs in the base file's place.
    expect(await unverifiableHandWritten(dir, "mysql")).toEqual([
      changed("added", `${SLUG}.mysql.sql`),
    ]);
  });

  it("names it while the snapshot naming it describes a migration never written", async () => {
    generated("20261101_000000_000_first", null);
    handWritten(
      "20261102_000000_000_add_slug",
      "20261101_000000_000_first",
      ADD_SLUG
    );
    // A writer that stopped between its two files leaves a snapshot with no migration beside it.
    writeFileSync(
      join(dir, "meta", "20261103_000000_000_stopped.snapshot.json"),
      JSON.stringify({
        version: 1,
        migrationHash: "a".repeat(64),
        snapshot: { tables: [] },
        accountsFor: await asAccountedFor(dir, [SLUG]),
      })
    );

    expect(await filesNamed(dir, "postgresql")).toEqual([
      "20261102_000000_000_add_slug.sql",
    ]);
  });

  it("names it where the only snapshot naming it cannot be read", async () => {
    handWritten("20261102_000000_000_add_slug", null, ADD_SLUG);
    writeFileSync(join(dir, "20261103_000000_000_later.sql"), "-- UP\n");
    writeFileSync(
      join(dir, "meta", "20261103_000000_000_later.snapshot.json"),
      `{"accountsFor": ${JSON.stringify(await asAccountedFor(dir, [SLUG]))}`
    );

    expect(await filesNamed(dir, "postgresql")).toEqual([
      "20261102_000000_000_add_slug.sql",
    ]);
  });

  // Two branches from one snapshot: one adds a hand-written migration, the other a generated one
  // whose name sorts after it. The generated snapshot was recorded without the hand-written one.
  it("names the hand-written migration of a merge with a later-sorting generated one from one snapshot", async () => {
    generated("20261101_000000_000_first", null);
    handWritten(
      "20261102_000000_000_add_slug",
      "20261101_000000_000_first",
      ADD_SLUG
    );
    generated("20261103_000000_000_other_branch", "20261101_000000_000_first");

    expect(await filesNamed(dir, "mysql")).toEqual([
      "20261102_000000_000_add_slug.sql",
    ]);
  });

  it("names every such migration, in the history's order", async () => {
    handWritten(
      "20261104_000000_000_index",
      null,
      `CREATE INDEX "i" ON "dc_posts" ("slug");`
    );
    handWritten("20261102_000000_000_add_slug", null, ADD_SLUG);
    handWritten("20261103_000000_000_backfill", null, BACKFILL);

    expect(await filesNamed(dir, "postgresql")).toEqual([
      "20261102_000000_000_add_slug.sql",
      "20261104_000000_000_index.sql",
    ]);
  });

  // The runner runs a dialect's variant in place of the base file, so what runs is what counts.
  it("reads the file that runs on the dialect: a variant in place of the base file", async () => {
    handWritten("20261102_000000_000_slug", null, BACKFILL);
    handWritten(
      "20261102_000000_000_slug",
      null,
      ADD_SLUG,
      "20261102_000000_000_slug.postgresql.sql"
    );

    expect(await filesNamed(dir, "postgresql")).toEqual([
      "20261102_000000_000_slug.postgresql.sql",
    ]);
    expect(await filesNamed(dir, "sqlite")).toEqual([]);
  });

  it("names no file without the blank mark, whose missing snapshot is a check of its own", async () => {
    writeFileSync(
      join(dir, "20261102_000000_000_by_hand.sql"),
      `-- UP\n${ADD_SLUG}\n`
    );

    expect(await filesNamed(dir, "postgresql")).toEqual([]);
  });

  it("names none in a missing folder", async () => {
    expect(await filesNamed(join(dir, "absent"), "postgresql")).toEqual([]);
  });
});
