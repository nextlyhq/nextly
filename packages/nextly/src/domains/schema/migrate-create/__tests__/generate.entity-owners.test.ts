/**
 * Which snapshots say they record each entity's owner (`SnapshotFile.entityOwnersRecorded`).
 *
 * The word is a promise about every entry in the file: a code-first entity without a plugin is the
 * app's own. A full run makes it for the entities it was given with their plugins marked. A run that
 * copies entries from the newest snapshot (a Schema Builder save's, which writes one entity and
 * keeps every other as recorded, and the move to the current field-group names beside other changes)
 * can say no more of them than that snapshot does. A file with no word is read as before.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { generateMigration, type MinimalConfigEntity } from "../generate";
import {
  parseSnapshotFile,
  recordsEntityOwners,
  writeSnapshot,
  type SnapshotFile,
} from "../snapshot-io";

/** A code-first collection, `plugin`'s where one is named. */
function collection(
  slug: string,
  plugin?: string,
  ...fields: string[]
): MinimalConfigEntity {
  return {
    slug,
    tableName: `dc_${slug}`,
    fields: ["title", ...fields].map(name => ({ name, type: "text" as const })),
    settings: {
      source: "code",
      settings: { slug },
      ...(plugin === undefined ? {} : { plugin }),
    },
  };
}

const NOTES = collection("notes");
const FORMS = collection("forms", "@acme/forms");
const POSTS_SCOPE = {
  kind: "collection",
  slug: "posts",
  tables: new Set(["dc_posts"]),
} as const;

describe("a snapshot that says it records each entity's owner", () => {
  let dir: string;
  let step = 0;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "nextly-entity-owners-"));
    step = 0;
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function generate(
    collections: MinimalConfigEntity[],
    args: Partial<Parameters<typeof generateMigration>[0]> = {
      entityOwnersMarked: true,
    }
  ): Promise<SnapshotFile> {
    step += 1;
    const result = await generateMigration({
      name: `step_${step}`,
      dialect: "postgresql",
      migrationsDir: dir,
      collections,
      singles: [],
      components: [],
      nonInteractive: true,
      now: new Date(Date.UTC(2026, 11, 31, 12, step)),
      ...args,
    });
    expect(result).not.toBeNull();
    return parseSnapshotFile(
      await readFile(result!.snapshotPath, "utf-8"),
      "written"
    );
  }

  /** A Schema Builder save of `posts`: its file changes that collection and keeps every other entry. */
  const save = () =>
    generate([NOTES, FORMS, collection("posts", undefined, "subtitle")], {
      entityOwnersMarked: true,
      scope: POSTS_SCOPE,
    });

  /** Takes `parts` out of the newest snapshot, as an older release left them out. */
  async function without(...parts: (keyof SnapshotFile)[]): Promise<void> {
    const newest = (await readdir(join(dir, "meta"))).sort().at(-1)!;
    const path = join(dir, "meta", newest);
    const file = JSON.parse(await readFile(path, "utf-8")) as SnapshotFile;
    for (const part of parts) delete file[part];
    await writeFile(path, JSON.stringify(file));
  }

  it("is what a full run writes for entities given with their plugins marked", async () => {
    const file = await generate([NOTES, FORMS]);

    expect(file.entityOwnersRecorded).toBe(true);
    expect(file.entities?.collections.forms.plugin).toBe("@acme/forms");
    expect(file.entities?.collections.notes).not.toHaveProperty("plugin");
  });

  it("is not what a run writes for entities its caller did not mark", async () => {
    expect(await generate([NOTES, FORMS], {})).not.toHaveProperty(
      "entityOwnersRecorded"
    );
  });

  it("is what a save writes over a snapshot that says so", async () => {
    await generate([NOTES, FORMS]);

    const file = await save();

    expect(file.entityOwnersRecorded).toBe(true);
    expect(file.entities?.collections.forms.plugin).toBe("@acme/forms");
  });

  it("is what a project's first save writes, which copies no entry", async () => {
    expect((await save()).entityOwnersRecorded).toBe(true);
  });

  it("is what a save writes over a snapshot that records no entity", async () => {
    await generate([NOTES, FORMS]);
    await without("entities", "entityOwnersRecorded");

    expect((await save()).entityOwnersRecorded).toBe(true);
  });

  it("is not what a save writes over a snapshot that does not say so, until a full run writes one", async () => {
    await generate([NOTES, FORMS]);
    await without("entityOwnersRecorded");

    expect(await save()).not.toHaveProperty("entityOwnersRecorded");
    // A second save starts from the first one's file, which does not say so either.
    expect(
      await generate(
        [NOTES, FORMS, collection("posts", undefined, "subtitle", "summary")],
        { entityOwnersMarked: true, scope: POSTS_SCOPE }
      )
    ).not.toHaveProperty("entityOwnersRecorded");

    const full = await generate([
      collection("notes", undefined, "body"),
      FORMS,
      collection("posts", undefined, "subtitle", "summary"),
    ]);
    expect(full.entityOwnersRecorded).toBe(true);
  });

  describe("through the move to the current field-group names beside other changes, which copies the newest snapshot", () => {
    const move = () =>
      generate([NOTES, FORMS, collection("posts")], {
        entityOwnersMarked: true,
        fieldGroupTransition: true,
      });

    it("is kept where that snapshot says so", async () => {
      await generate([NOTES, FORMS]);

      const file = await move();

      expect(file.fieldGroupStorage).toBe("current");
      expect(file.entities?.collections).not.toHaveProperty("posts");
      expect(file.entityOwnersRecorded).toBe(true);
    });

    it("is not added where it does not", async () => {
      await generate([NOTES, FORMS]);
      await without("entityOwnersRecorded");

      const file = await move();

      expect(file.fieldGroupStorage).toBe("current");
      expect(file).not.toHaveProperty("entityOwnersRecorded");
    });
  });

  it("is not what a file that records no entity says, as a baseline's", async () => {
    const path = await writeSnapshot(
      join(dir, "meta"),
      "20261231_120000_000_baseline",
      { tables: [] },
      "SELECT 1;"
    );
    expect(await readFile(path, "utf-8")).not.toContain("entityOwnersRecorded");
  });

  it.each([["yes"], [1], [false], [null], [{}]])(
    "is read as saying nothing where its word is %j, and the file is not refused",
    async word => {
      const file = await generate([NOTES, FORMS]);
      const read = parseSnapshotFile(
        JSON.stringify({ ...file, entityOwnersRecorded: word }),
        "edited"
      );
      expect(recordsEntityOwners(file)).toBe(true);
      expect(recordsEntityOwners(read)).toBe(false);
    }
  );
});
