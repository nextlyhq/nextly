/**
 * The files `migrate:create` writes for changes that move no text kept for each language, whole and
 * byte for byte: the migration, each translations-table file beside it and the snapshot, with both
 * directions in each. A shared field moved into, out of and between groups; a translated field
 * added; a group that starts keeping text; a rename, of a shared field, a translated one and a
 * group; and a shared field that joins translation. Each on a collection, a Single and a field
 * group at once, on each dialect.
 *
 * A migration already committed to a project is recorded by its checksum, and one written again
 * from the same change is compared with it by its text, so a change to how these files read is a
 * change people meet. The expected files are committed (`__fixtures__/moves-unchanged`). One that
 * differs is a changed migration, not a stale fixture: rewrite it only where the new text is meant.
 */
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../../__tests__/storage-layout";
import { generateMigration, type MinimalConfigEntity } from "../generate";

perLanguageStorageSuite();

type Field = MinimalConfigEntity["fields"][number];

const text = (name: string, extra: object = {}): Field =>
  ({ name, type: "text", ...extra }) as Field;
/** A text kept once for every language. */
const shared = (name: string, extra: object = {}): Field =>
  text(name, { localized: false, ...extra });
const number = (name: string, extra: object = {}): Field =>
  ({ name, type: "number", ...extra }) as Field;
const group = (name: string, fields: Field[]): Field =>
  ({ name, type: "group", fields }) as Field;

/** A field of each way a value is written into a group and read back out of one. */
const MOVED: Field[] = [
  number("views"),
  number("price", { dbType: "decimal", precision: 12, scale: 2 }),
  { name: "featured", type: "checkbox" } as Field,
  { name: "published", type: "date" } as Field,
  { name: "extra", type: "json" } as Field,
  shared("code"),
];

interface Change {
  /** What changes, which names the fixture file. */
  name: string;
  before: Field[];
  after: Field[];
}

const CHANGES: Change[] = [
  {
    // The group keeps text of its own for each language, which the move leaves alone.
    name: "shared-fields-into-a-group-that-keeps-text",
    before: [...MOVED, group("meta", [text("note"), number("rank")])],
    after: [group("meta", [text("note"), number("rank"), ...MOVED])],
  },
  {
    name: "shared-fields-into-a-group-inside-a-group",
    before: [...MOVED, group("meta", [group("inner", [number("rank")])])],
    after: [group("meta", [group("inner", [number("rank"), ...MOVED])])],
  },
  {
    // One required and one unique on the row, each with the stop its values need.
    name: "shared-fields-out-of-a-group",
    before: [
      group("meta", [
        text("note"),
        number("rank"),
        ...MOVED,
        number("stock", { required: true }),
        shared("sku", { unique: true }),
      ]),
    ],
    after: [
      ...MOVED,
      number("stock", { required: true }),
      shared("sku", { unique: true }),
      group("meta", [text("note"), number("rank")]),
    ],
  },
  {
    name: "shared-fields-between-groups",
    before: [
      group("meta", [text("note"), number("rank"), ...MOVED]),
      group("stats", [number("total")]),
    ],
    after: [
      group("meta", [text("note"), number("rank")]),
      group("stats", [number("total"), ...MOVED]),
    ],
  },
  {
    name: "a-translated-field-added",
    before: [text("subtitle"), number("views")],
    after: [text("subtitle"), number("views"), text("summary")],
  },
  {
    name: "a-group-that-starts-keeping-text",
    before: [text("subtitle"), group("meta", [number("rank")])],
    after: [text("subtitle"), group("meta", [number("rank"), text("note")])],
  },
  {
    name: "a-shared-field-renamed",
    before: [text("subtitle"), number("views")],
    after: [text("subtitle"), number("visits")],
  },
  {
    name: "a-translated-field-renamed",
    before: [text("subtitle"), number("views")],
    after: [text("tagline"), number("views")],
  },
  {
    name: "a-group-that-keeps-text-renamed",
    before: [number("views"), group("meta", [text("note"), number("rank")])],
    after: [number("views"), group("seo", [text("note"), number("rank")])],
  },
  {
    name: "a-shared-field-joins-translation",
    before: [text("subtitle"), shared("code"), number("views")],
    after: [text("subtitle"), text("code"), number("views")],
  },
];

/** The entity as `migrate:create` reads it from a config, its declaration recorded beside it. */
function entity(
  slug: string,
  tableName: string,
  fields: Field[],
  localized: boolean
): MinimalConfigEntity {
  return {
    slug,
    tableName,
    fields,
    localized,
    settings: {
      source: "code",
      settings: { slug, fields, localized },
    } as MinimalConfigEntity["settings"],
  };
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "nextly-moves-unchanged-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Runs `migrate:create` over a collection, a Single and a field group, each with `fields`. */
async function migrateCreate(
  dialect: SupportedDialect,
  name: string,
  fields: Field[],
  now: string
): Promise<void> {
  const result = await generateMigration({
    name,
    dialect,
    migrationsDir: dir,
    defaultLocale: "en",
    // One translated and two not: each keeps its text in its translations table all the same.
    collections: [entity("posts", "dc_posts", fields, true)],
    singles: [entity("home", "single_home", fields, false)],
    components: [entity("card", "comp_card", fields, false)],
    codeMoves: { acceptAll: true },
    nonInteractive: true,
    autoAcceptRenames: true,
    now: new Date(now),
  });
  expect(result).not.toBeNull();
}

/** Every file in the migrations folder, by its path there. */
async function filesIn(): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

describe.each<SupportedDialect>(["sqlite", "postgresql", "mysql"])(
  "the files migrate:create writes where no text kept for each language moves (%s)",
  dialect => {
    it.each(CHANGES)("$name", async ({ name, before, after }) => {
      await migrateCreate(dialect, "init", before, "2026-12-01T10:00:00.000Z");
      const first = new Set(await filesIn());
      await migrateCreate(dialect, "change", after, "2026-12-01T11:00:00.000Z");

      const written = (await filesIn()).filter(path => !first.has(path));
      const whole = await Promise.all(
        written.map(
          async path =>
            `===== ${path} =====\n${await readFile(resolve(dir, path), "utf-8")}`
        )
      );
      await expect(whole.join("\n")).toMatchFileSnapshot(
        `./__fixtures__/moves-unchanged/${dialect}/${name}.txt`
      );
    });
  }
);
