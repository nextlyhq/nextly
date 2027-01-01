/**
 * The schema migrations make together where branches wrote some of them without each other: what
 * the next migration is written from (`loadHistoryEnd`), and what each file of a run finds and
 * leaves (`sidesOfFiles`). On a history with no branches both are the snapshots as filed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { PermissionRecord } from "../../migrate-create/declared-permissions";
import {
  computeMigrationHash,
  type SnapshotFile,
} from "../../migrate-create/snapshot-io";
import {
  appOwnedTables,
  appliedSnapshotsOf,
  databaseBehindError,
  missingFromDatabase,
} from "../database-behind-migrations";
import { asAccountedFor } from "../hand-written-history";
import { blankLineHeader } from "../history-line";
import { RECORDS_MERGE_LINE } from "../history-line-names";
import {
  loadHistoryEnd,
  sidesOfFiles,
  sidesOfRollback,
  withChange,
} from "../line-states";

let dir: string;
let files: { name: string; content: string }[];
let snapshots: Map<string, SnapshotFile>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nextly-line-states-"));
  mkdirSync(join(dir, "meta"));
  files = [];
  snapshots = new Map();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A migration whose snapshot records `tables`, each with its columns. */
function migration(
  name: string,
  tables: Record<string, string[]>,
  place: { parent?: string | null; merges?: string[]; marked?: true } = {},
  parts: Partial<SnapshotFile> = {}
): void {
  const content = `-- Migration: ${name}\n${place.marked === true ? `${RECORDS_MERGE_LINE}\n` : ""}\n-- UP\n\n-- DOWN\n`;
  const snapshot = {
    version: 1,
    migrationHash: computeMigrationHash(content),
    snapshot: {
      tables: Object.entries(tables).map(([table, columns]) => ({
        name: table,
        columns: columns.map(column => ({
          name: column,
          type: "text",
          nullable: true,
        })),
      })),
    },
    ...(place.parent === undefined
      ? {}
      : { parent: place.parent, migration: name }),
    ...(place.merges === undefined ? {} : { merges: place.merges }),
    ...parts,
  } as SnapshotFile;
  writeFileSync(join(dir, `${name}.sql`), content);
  writeFileSync(
    join(dir, "meta", `${name}.snapshot.json`),
    JSON.stringify(snapshot)
  );
  files.push({ name, content });
  snapshots.set(name, snapshot);
}

/** Each table a snapshot records, with its columns. */
const schemaOf = (file: SnapshotFile | null) =>
  file === null
    ? null
    : Object.fromEntries(
        file.snapshot.tables.map(table => [
          table.name,
          table.columns.map(column => column.name),
        ])
      );

const sides = (applied: string[] = []) =>
  sidesOfFiles({
    files,
    applied: new Set(applied),
    metaDir: join(dir, "meta"),
    snapshotOf: name => Promise.resolve(snapshots.get(name) ?? null),
  });

/** What file `name` finds and leaves, as tables and columns. */
async function schemaBeside(name: string, applied: string[] = []) {
  const { before, target } = await (await sides(applied))(name);
  return { before: schemaOf(before), target: schemaOf(target) };
}

const end = () => loadHistoryEnd(join(dir, "meta"));

describe("a history with no branches", () => {
  it("gives each file the newest snapshot before it and its own, as filed", async () => {
    migration("0001_a", { posts: ["title"] }, { parent: null });
    files.push({ name: "0002_blank", content: "" });
    migration("0003_c", { posts: ["title", "size"] }, { parent: "0001_a" });

    const of = await sides();

    expect(await of("0001_a")).toEqual({
      before: null,
      target: snapshots.get("0001_a"),
    });
    expect((await of("0002_blank")).target).toBeNull();
    const third = await of("0003_c");
    expect(third.before).toBe(snapshots.get("0001_a"));
    expect(third.target).toBe(snapshots.get("0003_c"));
    expect(await end()).toEqual({
      filename: "0003_c.snapshot.json",
      data: snapshots.get("0003_c"),
    });
  });

  // Written before parents were recorded, or copied by hand: each is trusted in its file order.
  it("reads snapshots that name no parent in their file order", async () => {
    migration("0001_a", { posts: ["title"] });
    migration("0002_b", { posts: ["title", "size"] });
    migration("0003_c", { posts: ["title"] });

    expect(await schemaBeside("0003_c")).toEqual({
      before: { posts: ["title", "size"] },
      target: { posts: ["title"] },
    });
    expect((await end())?.merged).toBeUndefined();
  });
});

describe("two branches written from one migration", () => {
  beforeEach(() => {
    migration("0001_a", { posts: ["title"] }, { parent: null });
    migration("0002_b", { posts: ["title", "color"] }, { parent: "0001_a" });
    migration(
      "0003_c",
      { posts: ["title", "size"], tags: ["label"] },
      { parent: "0001_a" }
    );
  });

  const both = { posts: ["title", "color", "size"], tags: ["label"] };

  it("the next migration is written from both, after the newest", async () => {
    const latest = await end();

    expect(latest).toMatchObject({
      filename: "0003_c.snapshot.json",
      merged: true,
    });
    expect(schemaOf(latest?.data ?? null)).toEqual(both);
  });

  it("each file finds what every file before it made, whichever branch wrote it", async () => {
    expect(await schemaBeside("0002_b")).toEqual({
      before: { posts: ["title"] },
      target: { posts: ["title", "color"] },
    });
    expect(await schemaBeside("0003_c")).toEqual({
      before: { posts: ["title", "color"] },
      target: both,
    });
    // A file says of itself what its own snapshot says.
    const { target } = await (await sides())("0003_c");
    expect(target?.migrationHash).toBe(snapshots.get("0003_c")?.migrationHash);
  });

  it("a file named before one the database already has finds that one's change too", async () => {
    expect(await schemaBeside("0002_b", ["0001_a", "0003_c"])).toEqual({
      before: { posts: ["title", "size"], tags: ["label"] },
      // Merged in file order, whichever was applied first.
      target: { posts: ["title", "color", "size"], tags: ["label"] },
    });
  });

  it("a record that says so is judged from both, and the migration after it from the record", async () => {
    const place = { parent: "0003_c", merges: ["0002_b"] };
    migration("0004_record", both, { ...place, marked: true });
    migration(
      "0005_d",
      { ...both, notes: ["body"] },
      { parent: "0004_record" }
    );

    expect(await schemaBeside("0004_record")).toEqual({
      before: both,
      target: both,
    });
    expect((await schemaBeside("0005_d")).before).toEqual(both);
    expect((await end())?.merged).toBeUndefined();
  });

  it("a record an earlier release wrote is judged from the newest snapshot, as it was written", async () => {
    migration("0004_record", both, { parent: "0003_c", merges: ["0002_b"] });

    expect((await schemaBeside("0004_record")).before).toEqual({
      posts: ["title", "size"],
      tags: ["label"],
    });
  });
});

it("three branches are taken together, and what one drops is gone", async () => {
  migration("0001_a", { posts: ["title"], tags: ["label"] }, { parent: null });
  for (const [name, tables] of [
    ["0002_b", { posts: ["title", "color"], tags: ["label"] }],
    ["0003_c", { posts: ["title"] }],
    ["0004_d", { posts: ["title", "weight"], tags: ["label"] }],
  ] as const) {
    migration(name, tables as unknown as Record<string, string[]>, {
      parent: "0001_a",
    });
  }

  expect(schemaOf((await end())?.data ?? null)).toEqual({
    posts: ["title", "color", "weight"],
  });
});

it("settings, permissions and contributions are taken from every branch", async () => {
  // Typed as a snapshot file holds them, so a shape no snapshot has does not compile.
  const permissionsOf = (actions: string[]): PermissionRecord => ({
    app: Object.fromEntries(
      actions.map(action => [
        `${action}-posts`,
        {
          action,
          resource: "posts",
          name: action,
          description: null,
          group: null,
          danger: false,
        },
      ])
    ),
    plugins: {},
    collections: {},
    singles: {},
  });
  const parts = (label: string, actions: string[], columns: string[]) =>
    ({
      entities: {
        collections: {
          posts: {
            source: "code",
            settings: {
              label,
              fields: columns.map(name => ({ name, type: "text" })),
            },
          },
        },
        singles: {},
        fieldGroups: {},
      },
      permissions: permissionsOf(actions),
      contributions: {
        orders: { columns, indexes: [], foreignKeys: [], checks: [] },
      },
    }) satisfies Partial<SnapshotFile>;
  migration("0001_a", {}, { parent: null }, parts("Posts", ["export"], ["x"]));
  migration(
    "0002_b",
    {},
    { parent: "0001_a" },
    parts("Articles", ["export", "import"], ["x", "y"])
  );
  migration(
    "0003_c",
    {},
    { parent: "0001_a" },
    parts("Posts", ["export", "archive"], ["x", "z"])
  );

  expect((await end())?.data).toMatchObject(
    parts("Articles", ["export", "import", "archive"], ["x", "y", "z"])
  );
});

describe("a word a snapshot says of all it records", () => {
  it.each([
    { says: "the later branch alone", first: {}, later: true, both: undefined },
    { says: "the earlier alone", first: true, later: {}, both: undefined },
    { says: "both", first: true, later: true, both: true },
  ])(
    "holds of both branches together only where both say it: $says",
    async ({ first, later, both }) => {
      const word = (said: unknown): Partial<SnapshotFile> =>
        said === true ? { translatedFieldsRecorded: true } : {};
      migration("0001_p", { posts: ["title"] }, { parent: null }, word(true));
      migration(
        "0002_a",
        { posts: ["title", "color"] },
        { parent: "0001_p" },
        word(first)
      );
      migration(
        "0003_b",
        { posts: ["title", "size"] },
        { parent: "0001_p" },
        word(later)
      );

      expect((await end())?.data.translatedFieldsRecorded).toBe(both);
      const { target } = await (await sides())("0003_b");
      expect(target?.translatedFieldsRecorded).toBe(both);
    }
  );
});

/**
 * The columns a translations table keeps for the groups with text in them, which a snapshot leaves
 * out where there are none (`overlayColumns`).
 */
describe("the group columns two branches' translations make together", () => {
  const number = { name: "rank", type: "number" };
  const group = (name: string, ...texts: string[]) => ({
    name,
    type: "group",
    fields: [number, ...texts.map(each => ({ name: each, type: "text" }))],
  });

  /** A migration leaving the posts with `groups`, its snapshot listing those with a text. */
  function posts(
    name: string,
    parent: string | null,
    groups: ReturnType<typeof group>[]
  ): void {
    const overlays = groups.filter(each =>
      each.fields.some(field => field.type === "text")
    );
    migration(name, {}, { parent }, {
      snapshot: {
        tables: [
          {
            name: "dc_posts",
            columns: [],
            localized: true,
            localizedColumns: [],
            ...(overlays.length === 0
              ? {}
              : { overlayColumns: overlays.map(each => each.name) }),
          },
        ],
      },
      entities: {
        collections: {
          posts: {
            source: "code",
            settings: { slug: "posts", fields: groups },
          },
        },
        singles: {},
        fieldGroups: {},
      },
    } as unknown as Partial<SnapshotFile>);
  }

  const together = async () =>
    (await end())?.data.snapshot.tables[0].overlayColumns;

  const lastTextLeaves = [group("meta")];
  const anotherGroup = [group("meta", "subtitle"), group("seo", "label")];
  it.each([
    { first: "the group left with no text", names: ["0002_a", "0003_b"] },
    { first: "the new group", names: ["0003_b", "0002_a"] },
  ])(
    "are the new group's alone where the other's last text goes, $first named first",
    async ({ names: [leaves, adds] }) => {
      posts("0001_p", null, [group("meta", "subtitle")]);
      posts(leaves, "0001_p", lastTextLeaves);
      posts(adds, "0001_p", anotherGroup);

      expect(await together()).toEqual(["seo"]);
    }
  );

  it.each([
    { first: "the one that deletes", names: ["0002_a", "0003_b"] },
    { first: "the one that adds", names: ["0003_b", "0002_a"] },
  ])(
    "keep a group's where one branch deletes its only text and the other adds one, $first named first",
    async ({ names: [leaves, adds] }) => {
      posts("0001_p", null, [group("meta", "subtitle")]);
      posts(leaves, "0001_p", lastTextLeaves);
      posts(adds, "0001_p", [group("meta", "subtitle", "note")]);

      expect(await together()).toEqual(["meta"]);
    }
  );

  /** The groups both branches make together, each with its fields, and the columns listed. */
  const joined = async () => {
    const data = (await end())?.data;
    const fields = data?.entities?.collections.posts.settings
      .fields as unknown as ReturnType<typeof group>[];
    return {
      fields: Object.fromEntries(
        fields.map(each => [
          each.name,
          each.fields.map(field => field.name).sort(),
        ])
      ),
      listed: [...(data?.snapshot.tables[0].overlayColumns ?? [])].sort(),
    };
  };

  const text = (name: string, more = {}) => ({ name, type: "text", ...more });
  const holding = (name: string, ...fields: object[]) =>
    ({ name, type: "group", fields }) as ReturnType<typeof group>;

  // Broken by taking the other branch's change of an entry as the entry itself: what one branch
  // had taken away came back whole, and with it a column no migration leaves.
  it.each([
    {
      what: "a group one branch gives another name and the other a label",
      start: [group("meta", "subtitle"), group("seo", "label")],
      one: [group("info", "subtitle"), group("seo", "label")],
      other: [
        { ...group("meta", "subtitle"), label: "Meta" },
        group("seo", "label"),
      ],
      expected: {
        fields: { info: ["rank", "subtitle"], seo: ["label", "rank"] },
        listed: ["info", "seo"],
      },
    },
    {
      what: "a group one branch removes and the other labels a field of",
      start: [group("meta", "subtitle"), group("seo", "label")],
      one: [group("seo", "label")],
      other: [
        holding("meta", { ...number, label: "Rank" }, text("subtitle")),
        group("seo", "label"),
      ],
      expected: { fields: { seo: ["label", "rank"] }, listed: ["seo"] },
    },
    {
      what: "a field one branch moves out of a group and the other makes required there",
      start: [group("meta", "subtitle"), group("seo")],
      one: [group("meta"), group("seo", "subtitle")],
      other: [
        holding("meta", number, text("subtitle", { required: true })),
        group("seo"),
      ],
      expected: {
        fields: { meta: ["rank"], seo: ["rank", "subtitle"] },
        listed: ["seo"],
      },
    },
  ])(
    "leave out $what, in either order",
    async ({ start, one, other, expected }) => {
      for (const [first, second] of [
        [one, other],
        [other, one],
      ]) {
        files = [];
        posts("0001_p", null, start);
        posts("0002_a", "0001_p", first);
        posts("0003_b", "0001_p", second);

        expect(await joined()).toEqual(expected);
      }
    }
  );

  it("are none where neither branch leaves a group a text", async () => {
    posts("0001_p", null, [group("meta", "subtitle"), group("seo")]);
    posts("0002_a", "0001_p", [group("meta"), group("seo")]);
    posts("0003_b", "0001_p", [group("meta", "subtitle")]);

    expect(await together()).toBeUndefined();
  });
});

/**
 * What the check of a database behind its migrations finds: a table or column the applied
 * migrations made and the database lacks is named and refused, whether or not branches among them
 * have their merge recorded, and one a branch dropped is not.
 */
describe("a database behind its migrations", () => {
  const behind = async (live: Record<string, string[]>, waiting?: string) => {
    const missing = missingFromDatabase(
      await appliedSnapshotsOf(dir, file =>
        Promise.resolve(waiting === undefined || !file.startsWith(waiting))
      ),
      new Map(
        Object.entries(live).map(([table, columns]) => [
          table,
          new Set(columns),
        ])
      )
    );
    return { missing, refused: databaseBehindError(missing) !== undefined };
  };
  const base = { posts: ["title"], notes: ["body"], tags: ["label"] };

  // Rolled back, the record has dropped the column it repeats, which the other branch, still
  // applied, made; and applying it again makes that column.
  it("misses nothing an earlier release's record undid while that record is not applied", async () => {
    migration("0001_p", base, { parent: null });
    migration(
      "0002_a",
      { ...base, posts: ["title", "color"] },
      { parent: "0001_p" }
    );
    const ofB = { ...base, posts: ["title", "size"] };
    migration("0003_b", ofB, { parent: "0001_p" });
    const both = { ...base, posts: ["title", "color", "size"] };
    const place = { parent: "0003_b", merges: ["0002_a"] };
    migration("0004_r", both, place);

    expect((await behind(ofB, "0004_r")).missing).toEqual([]);
    // CONTROL: what both comparisons hold is still missed, and so is the column once it is applied.
    expect(
      (await behind({ ...ofB, posts: ["title"] }, "0004_r")).missing
    ).toEqual([{ table: "posts", column: "size", createdBy: "0003_b" }]);
    expect((await behind(ofB)).missing).toMatchObject([{ column: "color" }]);
    // This release's record repeats nothing, so its rollback undoes nothing of a branch.
    migration("0004_r", both, { ...place, marked: true });
    expect((await behind(ofB, "0004_r")).missing).toMatchObject([
      { column: "color" },
    ]);
  });

  // Each applied snapshot as its own file holds it, the app's part of another owner's table alone:
  // what the check read of every history before branches were read together.
  it("reads a history with no branches as its snapshots are filed", async () => {
    migration("0001_old", { posts: ["title"] });
    migration(
      "0002_a",
      { ...base, orders: ["id", "note"] },
      { parent: null },
      {
        contributions: {
          orders: {
            columns: ["note"],
            indexes: [],
            foreignKeys: [],
            checks: [],
          },
        },
      }
    );
    migration(
      "0003_drop_tags",
      { posts: ["title"], notes: ["body"] },
      {
        parent: "0002_a",
      }
    );
    migration(
      "0004_color",
      { posts: ["title", "color"], notes: ["body"] },
      {
        parent: "0003_drop_tags",
      }
    );

    expect(await appliedSnapshotsOf(dir, () => Promise.resolve(true))).toEqual(
      [...snapshots].map(([name, file]) => ({
        migration: name,
        fieldGroupNaming: "legacy",
        ...appOwnedTables(file),
      }))
    );
    // One the database has not applied is no part of it.
    const applied = await appliedSnapshotsOf(dir, sql =>
      Promise.resolve(!sql.startsWith("0004"))
    );
    expect(applied.map(each => each.migration)).toEqual([
      "0001_old",
      "0002_a",
      "0003_drop_tags",
    ]);
  });

  it("names a missing table and a missing column on a history with no branches", async () => {
    migration("0001_a", base, { parent: null });
    migration(
      "0002_b",
      { ...base, posts: ["title", "color"] },
      { parent: "0001_a" }
    );

    expect(await behind({ posts: ["title"], tags: ["label"] })).toEqual({
      missing: [
        { table: "posts", column: "color", createdBy: "0002_b" },
        { table: "notes", createdBy: "0001_a" },
      ],
      refused: true,
    });
    expect((await behind({ ...base, posts: ["title", "color"] })).refused).toBe(
      false
    );
  });

  it("names them where a merge of branches is not recorded, and not what one of them dropped", async () => {
    migration("0001_a", base, { parent: null });
    // One branch drops the tags, one adds a color, and the newest knows of neither.
    migration(
      "0002_drop_tags",
      { posts: ["title"], notes: ["body"] },
      { parent: "0001_a" }
    );
    migration(
      "0003_color",
      { ...base, posts: ["title", "color"] },
      { parent: "0001_a" }
    );
    migration(
      "0004_size",
      { ...base, posts: ["title", "size"] },
      { parent: "0001_a" }
    );

    expect(await behind({ posts: ["title", "size"] })).toEqual({
      missing: [
        { table: "posts", column: "color", createdBy: "0003_color" },
        { table: "notes", createdBy: "0001_a" },
      ],
      refused: true,
    });
    expect(
      await behind({ posts: ["title", "color", "size"], notes: ["body"] })
    ).toEqual({ missing: [], refused: false });
  });

  it("still reads an applied snapshot whose migration file is gone, beside a branch", async () => {
    migration("0001_a", base, { parent: null });
    migration("0002_b", base, { parent: "0001_a" });
    migration("0003_c", base, { parent: "0001_a" });
    migration("0004_d", { ...base, later: ["x"] }, { parent: "0003_c" });
    rmSync(join(dir, "0004_d.sql"));

    expect((await behind(base)).missing).toEqual([
      { table: "later", createdBy: "0004_d" },
    ]);
  });
});

describe("a rollback", () => {
  const back = (rolledBack: string[], applied = [...snapshots.keys()]) =>
    sidesOfRollback({
      applied: new Set(applied),
      rolledBack,
      metaDir: join(dir, "meta"),
      snapshotOf: name => Promise.resolve(snapshots.get(name) ?? null),
    });
  const entities = (...slugs: string[]) =>
    ({
      entities: {
        collections: Object.fromEntries(slugs.map(slug => [slug, {}])),
        singles: {},
        fieldGroups: {},
      },
    }) as unknown as Partial<SnapshotFile>;

  /** Two branches of two migrations each, taking turns, and the record of their merge. */
  function branchesTakingTurns(record: { marked?: true } = { marked: true }) {
    const base = { posts: ["title"] };
    migration("0001_p", base, { parent: null }, entities("posts"));
    const tags = { ...base, tags: ["label"] };
    migration("0002_a", tags, { parent: "0001_p" }, entities("posts", "tags"));
    migration(
      "0003_b",
      { posts: ["title", "size"] },
      { parent: "0001_p" },
      entities("posts")
    );
    migration(
      "0004_a",
      { ...tags, posts: ["title", "color"] },
      { parent: "0002_a" },
      entities("posts", "tags")
    );
    migration(
      "0005_b",
      { posts: ["title", "size", "width"] },
      { parent: "0003_b" },
      entities("posts")
    );
    migration(
      "0006_r",
      // In the configuration's order, which is neither branch's.
      { ...tags, posts: ["title", "width", "color", "size"] },
      { parent: "0005_b", merges: ["0004_a"], ...record },
      entities("posts", "tags")
    );
  }

  it("goes back to the newest snapshot left, as filed, where there are no branches", async () => {
    migration("0001_a", { posts: ["title"] }, { parent: null });
    migration("0002_b", { posts: ["title", "size"] }, { parent: "0001_a" });
    migration("0003_c", { posts: ["title"] }, { parent: "0002_b" });

    const { sidesOf, left } = await back(["0003_c", "0002_b"]);

    expect((await sidesOf("0003_c")).target).toBe(snapshots.get("0003_c"));
    expect((await sidesOf("0003_c")).before).toBe(snapshots.get("0002_b"));
    expect((await sidesOf("0002_b")).before).toBe(snapshots.get("0001_a"));
    // Nothing beside the newest snapshot to read.
    expect(await left()).toBeUndefined();
    expect(
      (await (await back(["0001_a"], ["0001_a"])).sidesOf("0001_a")).before
    ).toBeNull();
  });

  it("goes back to what the migrations left make together, one file at a time", async () => {
    branchesTakingTurns();

    const { sidesOf, left } = await back(["0006_r", "0005_b", "0004_a"]);

    const record = await sidesOf("0006_r");
    const whole = {
      posts: ["title", "width", "color", "size"],
      tags: ["label"],
    };
    expect(schemaOf(record.target)).toEqual(whole);
    expect(schemaOf(record.before)?.posts.sort()).toEqual(whole.posts.sort());
    expect(schemaOf(record.before)?.tags).toEqual(["label"]);
    const second = await sidesOf("0005_b");
    expect(schemaOf(second.target)?.posts).toContain("width");
    expect(schemaOf(second.before)?.posts.sort()).toEqual([
      "color",
      "size",
      "title",
    ]);
    const point = await left();
    expect(schemaOf(point ?? null)).toEqual({
      posts: ["title", "size"],
      tags: ["label"],
    });
    expect(Object.keys(point?.entities?.collections ?? {}).sort()).toEqual([
      "posts",
      "tags",
    ]);
  });

  it("is the one branch's own snapshot once the other is rolled back whole", async () => {
    branchesTakingTurns();

    const { left } = await back(["0006_r", "0005_b", "0003_b"]);

    // Its newest snapshot says it whole.
    expect(await left()).toBeUndefined();
  });

  it("says nothing of the entities where a branch's snapshot records none", async () => {
    branchesTakingTurns();
    const without = { ...(snapshots.get("0004_a") as SnapshotFile) };
    delete without.entities;
    snapshots.set("0004_a", without);

    const point = await (await back(["0006_r"])).left();

    expect(point?.entities).toBeUndefined();
    expect(schemaOf(point ?? null)?.tags).toEqual(["label"]);
  });

  // The record's DOWN undid the other branch's change, so nothing of that branch is left to go back to.
  it("goes on from a record an earlier release wrote to what its own branch leaves", async () => {
    branchesTakingTurns({});
    // The record was written from the newest migration, so its DOWN undid the first branch's.
    const { sidesOf, left } = await back(["0006_r", "0005_b"]);

    expect(schemaOf((await sidesOf("0005_b")).before)).toEqual({
      posts: ["title", "size"],
    });
    const point = await left();
    expect(schemaOf(point ?? null)).toEqual({ posts: ["title", "size"] });
    expect(Object.keys(point?.entities?.collections ?? {})).toEqual(["posts"]);
  });

  it("lists what the migrations left make in the order the last one rolled back had", async () => {
    branchesTakingTurns();

    const { sidesOf, left } = await back(["0006_r"]);

    const order = ["title", "width", "color", "size"];
    expect(schemaOf((await left()) ?? null)?.posts).toEqual(order);
    expect(schemaOf((await sidesOf("0006_r")).before)?.posts).toEqual(order);
  });

  // Its DOWN undoes the change it repeats.
  it("reads a record an earlier release wrote as filed", async () => {
    branchesTakingTurns({});

    const { sidesOf, left } = await back(["0006_r"]);

    expect((await sidesOf("0006_r")).before).toBe(snapshots.get("0005_b"));
    expect(await left()).toBeUndefined();
  });
});

/**
 * A snapshot recorded for hand-written migrations holds what they made, all of them together, and
 * its own file changes nothing: while every one of them stays applied, what it holds stays too.
 */
describe("a rollback of a snapshot that accounts for hand-written migrations", () => {
  const rollback = (rolledBack: string[], applied: string[]) =>
    sidesOfRollback({
      applied: new Set(applied),
      rolledBack,
      metaDir: join(dir, "meta"),
      snapshotOf: name => Promise.resolve(snapshots.get(name) ?? null),
    });
  /** The posts with `fields` beside their title, as a snapshot's entities record them. */
  const recording = (...fields: string[]) =>
    ({
      entities: {
        collections: {
          posts: {
            source: "code",
            settings: {
              fields: ["title", ...fields].map(name => ({
                name,
                type: "text",
              })),
            },
          },
        },
        singles: {},
        fieldGroups: {},
      },
    }) as unknown as Partial<SnapshotFile>;
  const handWritten = (name: string, parent: string) =>
    writeFileSync(
      join(dir, `${name}.sql`),
      `-- Migration: ${name}\n${blankLineHeader({ parent, merges: [] })}--\n-- UP\n`
    );

  /** The posts, hand-written migrations that add `summary` and `subtitle`, and the record of both. */
  async function recordOfTwo(): Promise<void> {
    migration("0001_p", { posts: ["title"] }, { parent: null }, recording());
    handWritten("0002_h", "0001_p");
    handWritten("0003_h", "0002_h");
    migration(
      "0004_r",
      { posts: ["title", "summary", "subtitle"] },
      { parent: "0001_p" },
      {
        ...recording("summary", "subtitle"),
        accountsFor: await asAccountedFor(dir, ["0002_h", "0003_h"]),
      }
    );
  }
  /** Another branch, written from the posts alone. */
  const branch = () =>
    migration(
      "0005_b",
      { posts: ["title", "size"] },
      { parent: "0001_p" },
      recording("size")
    );
  const all = ["0001_p", "0002_h", "0003_h", "0004_r"];
  const both = { posts: ["title", "summary", "subtitle"] };

  it("leaves what the record holds while all of them stay applied", async () => {
    await recordOfTwo();
    const { sidesOf, left, recordedWith } = await rollback(["0004_r"], all);

    const { before, target } = await sidesOf("0004_r");
    expect(schemaOf(before)).toEqual(schemaOf(target));
    expect(schemaOf((await left()) ?? null)).toEqual(both);
    expect(await recordedWith("0003_h")).toBeNull();
  });

  // Broken by a record standing while any of them was applied: what the others had made was
  // registered with no column behind it.
  it("goes with the first of them undone, in one rollback or in one of its own", async () => {
    await recordOfTwo();
    for (const [rolledBack, applied] of [
      [["0004_r", "0003_h"], all],
      [["0004_r", "0003_h", "0002_h"], all],
      [["0003_h"], all.slice(0, 3)],
    ]) {
      const { sidesOf, left, recordedWith } = await rollback(
        rolledBack,
        applied
      );

      expect(await left()).toBeUndefined();
      expect(schemaOf(await recordedWith("0003_h"))).toEqual(both);
      // Its own file has no snapshot, so nothing judges its statements by one.
      expect(await sidesOf("0003_h")).toEqual({
        before: snapshots.get("0001_p"),
        target: null,
      });
    }
    // Undone already with the other, so it takes nothing away again.
    const { left, recordedWith } = await rollback(["0002_h"], all.slice(0, 2));
    expect(await left()).toBeUndefined();
    expect(await recordedWith("0002_h")).toBeNull();
  });

  it("says nothing where only some of them were ever applied, as another branch is rolled back", async () => {
    await recordOfTwo();
    branch();

    const { left } = await rollback(["0005_b"], ["0001_p", "0002_h", "0005_b"]);

    expect(await left()).toBeUndefined();
  });

  it.each([
    { what: "was edited", file: "0003_h.sql" },
    { what: "has a file for one database", file: "0003_h.postgresql.sql" },
  ])("says nothing once one of them $what since", async ({ file }) => {
    await recordOfTwo();
    writeFileSync(join(dir, file), "-- since\n", { flag: "a" });

    const { left, recordedWith } = await rollback(["0004_r"], all);

    expect(await left()).toBeUndefined();
    expect(await recordedWith("0004_r")).toBeNull();
  });

  it("leaves it beside a branch too, with what the other branch made", async () => {
    await recordOfTwo();
    branch();

    const { left } = await rollback(["0004_r"], [...all, "0005_b"]);

    expect(schemaOf((await left()) ?? null)).toEqual({
      posts: expect.arrayContaining([...both.posts, "size"]) as unknown,
    });
  });
});

describe("withChange", () => {
  it("leaves what the change does not touch", () => {
    expect(withChange({ a: 1, b: 2 }, { a: 1 }, { a: 3 })).toEqual({
      a: 3,
      b: 2,
    });
  });

  it("takes the later value where both changed one", () => {
    expect(withChange({ a: 2 }, { a: 1 }, { a: 3 })).toEqual({ a: 3 });
    expect(withChange([1, 2], [1], [1, 3])).toEqual([1, 3]);
  });

  it("keeps a key named __proto__ as data", () => {
    const value = JSON.parse('{"__proto__":{"x":1},"a":2}') as unknown;
    const changed = withChange({ b: 1 }, {}, value) as object;
    expect(Object.keys(changed).sort()).toEqual(["__proto__", "a", "b"]);
  });
});
