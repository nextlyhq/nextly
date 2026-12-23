/**
 * Which fields a save that removes fields compares with the counts confirmed (`deletionHoldOf`),
 * and where it counts them: the fields whose columns go, and the table their values are in.
 *
 * Counted through a stand-in for SQLite's handle that answers every count with the same number, so
 * what is asserted is which fields are compared and which table each is read from, not the count.
 *
 * What separates the right set from plausible wrong ones:
 * - one read off the top-level fields alone misses a field inside a group with no name, whose
 *   column is the row's own and goes with it;
 * - one that ignores the save's renames compares a renamed field, whose values the save keeps, and
 *   refuses the save when it holds any; one that takes every rename answer as a rename skips a
 *   field whose answer names no field after the save, and whose column goes;
 * - one that ignores the save's moves compares a field moved into a group, whose column goes but
 *   whose values the save copies first, and refuses the save on a count of values it keeps;
 * - one that keeps every field whose name stays misses a field changed to a shape with no column
 *   (a relationship made many-to-many, a field made virtual), whose column goes;
 * - one that places a translatable field by the entity's own setting alone reads the main table
 *   under per-language storage, where the values are in the translations table;
 * - one that quotes names by a narrower grammar than the naming rules refuses to count a table
 *   named with a hyphen, and so refuses every such save.
 */
import { afterEach, describe, expect, it } from "vitest";

import type { FieldDefinition } from "../../../../schemas/dynamic-collections";
import {
  _resetPerLanguageStorage,
  setPerLanguageStorage,
} from "../../../i18n/per-language-storage";
import { junctionTableNameFor } from "../../services/field-column-descriptor";
import { deletionHoldOf } from "../deletion-counts";

afterEach(() => {
  _resetPerLanguageStorage();
});

/** SQLite's handle, answering every count with `count`. */
const countingSqlite = (count: number) => ({
  all: () => [{ count }],
});

const text = (name: string): FieldDefinition =>
  ({ name, type: "text" }) as FieldDefinition;

/** A group with no name: it only lays its fields out, which are stored on the row. */
const layout = (fields: FieldDefinition[]): FieldDefinition =>
  ({ type: "group", fields }) as unknown as FieldDefinition;

/** The fields a refusal names, as `fields.<name>`. */
async function refusedFields(compare: Promise<void>): Promise<string[]> {
  try {
    await compare;
    return [];
  } catch (error) {
    const errors = (
      error as { publicData?: { errors?: Array<{ path: string }> } }
    ).publicData?.errors;
    return (errors ?? []).map(entry => entry.path);
  }
}

describe("the fields a save that removes fields compares", () => {
  it("compares a field removed from a group with no name", async () => {
    const hold = deletionHoldOf({
      dialect: "sqlite",
      tableName: "dc_notes",
      localized: false,
      previous: [text("label"), layout([text("note")])],
      next: [text("label"), layout([])],
      confirmed: [],
    });

    expect(hold).toBeDefined();
    expect(await refusedFields(hold!.compare(countingSqlite(2)))).toEqual([
      "fields.note",
    ]);
  });

  it("compares a field that keeps its name but loses its column", async () => {
    // A single relationship made many-to-many: its links move to a table of their own, and its
    // column goes. So does a field made virtual, which stores nothing.
    const single = {
      name: "author",
      type: "relationship",
      options: { target: "people" },
    } as unknown as FieldDefinition;
    const many = {
      ...single,
      options: { target: "people", relationType: "manyToMany" },
    } as unknown as FieldDefinition;
    const hold = deletionHoldOf({
      dialect: "sqlite",
      tableName: "dc_notes",
      localized: false,
      previous: [text("label"), single, text("note")],
      next: [
        text("label"),
        many,
        { ...text("note"), virtual: true } as FieldDefinition,
      ],
      confirmed: [],
    });

    expect(hold).toBeDefined();
    expect(
      (await refusedFields(hold!.compare(countingSqlite(2)))).sort()
    ).toEqual(["fields.author", "fields.note"]);
  });

  it("leaves out a field the save renames, whose values it keeps", () => {
    const hold = deletionHoldOf({
      dialect: "sqlite",
      tableName: "dc_notes",
      localized: false,
      previous: [text("label"), text("note")],
      next: [text("label"), text("memo")],
      renamed: [{ from: "note", to: "memo" }],
      confirmed: [],
    });

    expect(hold).toBeUndefined();
  });

  it("leaves out a field the save moves, and still compares one it deletes beside it", async () => {
    const meta = {
      name: "meta",
      type: "group",
      fields: [text("views")],
    } as unknown as FieldDefinition;
    const hold = deletionHoldOf({
      dialect: "sqlite",
      tableName: "dc_notes",
      localized: false,
      previous: [text("label"), text("views"), text("old")],
      next: [text("label"), meta],
      moved: ["views"],
      confirmed: [],
    });

    expect(hold).toBeDefined();
    expect(await refusedFields(hold!.compare(countingSqlite(2)))).toEqual([
      "fields.old",
    ]);
  });

  // A many-to-many keeps its links in a link table, which a save drops where it removes the field,
  // makes it a single relationship, or points it at another collection: the links are counted, in
  // that table, and compared as a column's values are.
  const manyTo = (target: string, name = "tags"): FieldDefinition =>
    ({
      name,
      type: "relationship",
      relationTo: target,
      hasMany: true,
      options: { target, relationType: "manyToMany" },
    }) as unknown as FieldDefinition;
  const oneTo = (target: string): FieldDefinition =>
    ({
      name: "tags",
      type: "relationship",
      relationTo: target,
      options: { target, relationType: "manyToOne" },
    }) as unknown as FieldDefinition;
  for (const [change, next] of [
    ["removes", []],
    ["makes a single relationship", [oneTo("tags")]],
    ["points at another collection", [manyTo("labels")]],
  ] as const) {
    it(`counts the links of a many-to-many a save ${change}, in its link table`, async () => {
      const hold = deletionHoldOf({
        dialect: "sqlite",
        tableName: "dc_posts",
        localized: false,
        previous: [text("title"), manyTo("tags")],
        next: [text("title"), ...next],
        confirmed: [{ field: "tags", count: 2 }],
      });

      expect(hold?.tables).toEqual([
        junctionTableNameFor("dc_posts", manyTo("tags")),
      ]);
      expect(await refusedFields(hold!.compare(countingSqlite(3)))).toEqual([
        "fields.tags",
      ]);
      await expect(hold!.compare(countingSqlite(2))).resolves.toBeUndefined();
    });
  }

  it("leaves out a many-to-many the save keeps, or renames, with its links", () => {
    for (const [next, renamed] of [
      [[text("title"), manyTo("tags")], []],
      [
        [text("title"), manyTo("tags", "labels")],
        [{ from: "tags", to: "labels" }],
      ],
    ] as const) {
      expect(
        deletionHoldOf({
          dialect: "sqlite",
          tableName: "dc_posts",
          localized: false,
          previous: [text("title"), manyTo("tags")],
          next: [...next],
          renamed: [...renamed],
          confirmed: [],
        })
      ).toBeUndefined();
    }
  });

  // A rename answer carries a many-to-many's links only where the save pairs the two fields itself
  // (`relationshipsDroppingLinks`): the same target under the same relation kind. An answer naming
  // a field that points elsewhere renames nothing, and the old field's link table goes with every
  // link in it, so they are counted.
  it("counts the links of a many-to-many a rename answer names, where the save pairs it with nothing", async () => {
    for (const next of [[manyTo("labels", "labels")], []]) {
      const hold = deletionHoldOf({
        dialect: "sqlite",
        tableName: "dc_posts",
        localized: false,
        previous: [text("title"), manyTo("tags")],
        next: [text("title"), ...next],
        renamed: [{ from: "tags", to: "labels" }],
        confirmed: [{ field: "tags", count: 2 }],
      });

      expect(hold?.tables).toEqual([
        junctionTableNameFor("dc_posts", manyTo("tags")),
      ]);
      expect(await refusedFields(hold!.compare(countingSqlite(3)))).toEqual([
        "fields.tags",
      ]);
    }
  });

  it("compares a removed field that a rename answer names, where the save renames nothing", async () => {
    // A rename answer whose new field is not in the save pairs no drop with an add: the pipeline
    // renames nothing, and the column goes with its values.
    const hold = deletionHoldOf({
      dialect: "sqlite",
      tableName: "dc_notes",
      localized: false,
      previous: [text("label"), text("note")],
      next: [text("label")],
      renamed: [{ from: "note", to: "memo" }],
      confirmed: [],
    });

    expect(hold).toBeDefined();
    expect(await refusedFields(hold!.compare(countingSqlite(4)))).toEqual([
      "fields.note",
    ]);
  });

  it("counts a translatable field in the translations table under per-language storage", () => {
    setPerLanguageStorage(true);
    const hold = deletionHoldOf({
      dialect: "sqlite",
      tableName: "dc_notes",
      // The entity is not translated: under per-language storage its translatable values are
      // in the translations table all the same.
      localized: false,
      previous: [text("label"), text("note")],
      next: [text("label")],
      confirmed: [],
    });

    expect(hold?.tables).toEqual(["dc_notes_locales"]);
  });

  // A save of several files counts each table's removed values in the file that deletes them, so a
  // file counts only the fields stored in the tables its own statements change.
  it("counts, for one file, only the removed fields stored in the tables it changes", async () => {
    const hold = deletionHoldOf({
      dialect: "sqlite",
      tableName: "dc_notes",
      // Translated: a text field's values are in the translations table, a number's on the row.
      localized: true,
      previous: [
        text("label"),
        text("note"),
        { name: "rank", type: "number" } as FieldDefinition,
      ],
      next: [text("label")],
      confirmed: [],
    });

    const onTheRow = hold!.checkIn(["dc_notes"]);
    const translated = hold!.checkIn(["dc_notes_locales"]);
    expect(await refusedFields(onTheRow!(countingSqlite(1)))).toEqual([
      "fields.rank",
    ]);
    expect(await refusedFields(translated!(countingSqlite(1)))).toEqual([
      "fields.note",
    ]);
    expect(hold!.checkIn(["dc_other"])).toBeUndefined();
  });

  it("counts a field of a table named with a hyphen, and deletes when the count matches", async () => {
    const hold = deletionHoldOf({
      dialect: "sqlite",
      tableName: "dc_my-notes",
      localized: false,
      previous: [text("label"), text("note")],
      next: [text("label")],
      confirmed: [{ field: "note", count: 5 }],
    });

    await expect(hold!.compare(countingSqlite(5))).resolves.toBeUndefined();
  });
});
