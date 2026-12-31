/**
 * The texts of an input, read into the fields to save.
 *
 * - text becomes rich text wherever a rich text stands: a field of the entry, of a group, of a row
 *   and of an item of a field group; a row is read over the stored row of its ID, not its place;
 * - a text is changed under its path as well, whole or in parts, all or none, and put among the
 *   fields: among the rows that are given, or with every stored row by its ID;
 * - what a change doesn't touch stays the stored node, and what Markdown can't say is told;
 * - a block goes only by its number;
 * - a text has one way: given twice, whole and in part, or in no way is a problem;
 * - every problem is told at the place in the input it comes from, and so is one that a later check
 *   finds in what was put among the fields here;
 * - a field the person isn't told of is left as it was given, with no word about its text.
 */
import { describe, expect, it } from "vitest";

import { convertRichTextToMarkdown } from "../../../../shared/lib/rich-text-markdown";
import type { Level } from "../describe-source";
import { readTexts, type GivenTexts } from "../given-texts";
import type { Item } from "../input-places";

const text = (value: string, more: object = {}) => ({
  type: "text",
  version: 1,
  text: value,
  format: 0,
  style: "",
  mode: "normal",
  detail: 0,
  ...more,
});
const paragraph = (...children: object[]) => ({
  type: "paragraph",
  version: 1,
  direction: "ltr",
  format: "",
  indent: 0,
  textFormat: 0,
  textStyle: "",
  children,
});
const VIDEO = {
  type: "video",
  version: 1,
  provider: "vimeo",
  videoId: "1",
  caption: "Launch film",
};
const document = (...children: object[]) => ({
  root: {
    type: "root",
    version: 1,
    direction: "ltr",
    format: "",
    indent: 0,
    children,
  },
});
const words = (value: string) => document(paragraph(text(value)));

const RED = paragraph(text("See us", { style: "color: red" }));

const body = { name: "body", type: "richText" };
const quote = { name: "quote", type: "richText" };
/** A field that takes one item, of either of two field groups. */
const EITHER = {
  name: "either",
  type: "component",
  components: ["card", "pull"],
  fields: [
    { name: "#card", type: "group", fields: [body] },
    { name: "#pull", type: "group", fields: [quote] },
  ],
};
const FIELDS = [
  { name: "title", type: "text" },
  body,
  { name: "notes", type: "richText" },
  { name: "secret", type: "richText" },
  { name: "seo", type: "group", fields: [{ name: "intro", type: "richText" }] },
  {
    name: "rows",
    type: "repeater",
    fields: [body, { name: "n", type: "text" }],
  },
  { ...EITHER, name: "zone", repeatable: true },
];

const ENTRY: Item = {
  id: "1",
  title: "Spring",
  body: document(paragraph(text("On Munday.")), VIDEO, RED),
  secret: words("hush"),
  seo: { intro: words("Hot.") },
  rows: [
    { id: "r1", body: words("First."), n: "1" },
    { id: "r2", body: words("Second."), n: "2" },
  ],
  zone: [
    { id: "z1", _componentType: "card", body: words("Card.") },
    { id: "z2", _componentType: "pull", quote: words("Pull.") },
  ],
};

const top: Level = {
  fields: FIELDS,
  path: [],
  within: undefined,
  translates: { texts: [], inner: {} },
};

const read = (given: Partial<GivenTexts>) =>
  readTexts({
    fields: {},
    richText: {},
    entry: ENTRY,
    top,
    readable: path => Promise.resolve(path[0] !== "secret"),
    ...given,
  });

const markdown = (value: unknown) => convertRichTextToMarkdown(value as never);
const told = async (given: Partial<GivenTexts>) =>
  (await read(given)).problems.map(({ path, code }) => [path, code]);
const edits = (...pairs: [string, string][]) => ({
  edits: pairs.map(([find, replace]) => ({ find, replace })),
});
/** Where the change of the text at `path` stands in the input. */
const at = (path: string, part = "") => `richText["${path}"]${part}`;

describe("a whole text among the fields", () => {
  it("is read wherever a rich text stands, over what is stored there", async () => {
    const { fields, problems } = await read({
      fields: {
        title: "# no rich text",
        body: `On Monday.\n\n${String(markdown(ENTRY.body)).split("\n\n")[1]}\n\nSee us`,
        seo: { intro: "**Warm.**" },
        // The second row first: each is read over the stored row of its ID.
        rows: [{ id: "r2", body: "Second!" }, { body: "New." }],
        zone: [
          { id: "z2", quote: "Pulled." },
          { _componentType: "card", body: "Fresh." },
        ],
      },
    });
    expect(problems).toEqual([]);
    expect(fields.title).toBe("# no rich text");
    const { root } = fields.body as { root: { children: object[] } };
    expect(root.children[0]).toMatchObject({
      children: [{ text: "On Monday." }],
    });
    // The stored nodes themselves, the colour Markdown can't say among them.
    expect(root.children.slice(1)).toEqual([VIDEO, RED]);
    expect(markdown((fields.seo as Item).intro)).toBe("**Warm.**");
    const rows = fields.rows as Item[];
    expect(rows.map(row => markdown(row.body))).toEqual(["Second!", "New."]);
    expect(rows[0].id).toBe("r2");
    const [pull, card] = fields.zone as Item[];
    expect(markdown(pull.quote)).toBe("Pulled.");
    expect(markdown(card.body)).toBe("Fresh.");
  });

  it("is read in the one item of a field that takes several, which a read gives as a list", async () => {
    const pull = document(paragraph(text("Pull.")), VIDEO);
    const second = String(markdown(pull)).split("\n\n")[1];
    // Of the field group it is of already, whether or not that is said again.
    for (const said of [{}, { _componentType: "pull" }]) {
      const { fields, problems } = await read({
        top: { ...top, fields: [EITHER] },
        entry: { either: [{ id: "e1", _componentType: "pull", quote: pull }] },
        fields: { either: { ...said, quote: `Push.\n\n${second}` } },
      });
      expect(problems).toEqual([]);
      const { root } = (fields.either as Item).quote as {
        root: { children: object[] };
      };
      expect(root.children[0]).toMatchObject({ children: [{ text: "Push." }] });
      expect(root.children[1]).toEqual(VIDEO);
    }
  });

  it("is told with what the change could not keep", async () => {
    const { texts } = await read({
      richText: { body: { markdown: "On Monday.", removeBlocks: [1] } },
    });
    expect(texts).toMatchObject([
      {
        field: "body",
        change: {
          lost: [{ formatting: "text colour" }],
          removed: [{ number: 1, kind: "video", words: "Launch film" }],
        },
      },
    ]);
  });

  it("may be emptied, and may be given as it is stored", async () => {
    expect((await read({ fields: { body: null } })).fields).toEqual({
      body: null,
    });
    const stored = words("As it is.");
    const { fields, problems } = await read({ fields: { body: stored } });
    expect(fields.body).toBe(stored);
    expect(problems).toEqual([]);
  });

  it("is refused at its own place, all at once, and left out of the fields", async () => {
    const { fields, problems } = await read({
      fields: {
        body: "no video",
        // No text of any kind: the check of the fields says so.
        seo: { intro: 7 },
        rows: [{ id: "r1" }, { id: "r2", n: "x", body: "a\n\n<b>" }],
      },
    });
    expect(problems.map(({ path, code }) => [path, code])).toEqual([
      ["body", "TEXT_PLACEHOLDER"],
      ["rows[1].body", "TEXT_TAG"],
    ]);
    expect(problems[0].message).toContain("Launch film");
    expect(problems[0].needs).toContain('richText: {"body"');
    expect(problems[1].message).toMatch(/^Line 3: /);
    expect(fields).toEqual({
      seo: { intro: 7 },
      rows: [{ id: "r1" }, { id: "r2", n: "x" }],
    });
  });

  it("shares one bound with the other texts of the input", async () => {
    const long = "word ".repeat(39_000);
    expect(
      await told({
        fields: {
          body: null,
          notes: long,
          seo: { intro: long },
          rows: [{ body: long }],
        },
      })
    ).toEqual([["rows[0].body", "TEXT_LIMIT"]]);
  });

  it("is left as it was given where the person isn't told of the field", async () => {
    const change = edits(["hush", "x"]);
    const { fields, problems, texts } = await read({
      fields: { secret: "<b>", nosuch: "<b>", extra: 1 },
    });
    expect(fields).toEqual({ secret: "<b>", nosuch: "<b>", extra: 1 });
    expect([problems, texts]).toEqual([[], []]);
    // By its path it is answered as one that isn't there, whatever stands there.
    const alone = await read({ richText: { secret: change, nosuch: change } });
    const [kept, none] = alone.problems;
    expect(kept.code).toBe("UNKNOWN_FIELD");
    expect({ ...kept, path: "" }).toEqual({ ...none, path: "" });
  });
});

describe("a text by its path", () => {
  it("is changed in parts alone, one after another, and the rest stays the stored nodes", async () => {
    const { fields, problems } = await read({
      richText: {
        body: edits(["Munday", "Monday"], ["On Monday", "Come on Monday"]),
      },
    });
    expect(problems).toEqual([]);
    expect(Object.keys(fields)).toEqual(["body"]);
    const { root } = fields.body as { root: { children: object[] } };
    expect(root.children[0]).toMatchObject({
      children: [{ text: "Come on Monday." }],
    });
    expect(root.children.slice(1)).toEqual([VIDEO, RED]);
  });

  it("is put where it stands, with every other row by its ID", async () => {
    const { fields, problems } = await read({
      richText: {
        "seo.intro": edits(["Hot", "Cold"]),
        "rows[1].body": { markdown: "2nd." },
        "rows[0].body": edits(["First", "1st"]),
        "zone[1].quote": edits(["Pull", "Push"]),
      },
    });
    expect(problems).toEqual([]);
    expect(markdown((fields.seo as Item).intro)).toBe("Cold.");
    const rows = fields.rows as Item[];
    expect(rows.map(({ id }) => id)).toEqual(["r1", "r2"]);
    expect(rows.map(row => markdown(row.body))).toEqual(["1st.", "2nd."]);
    expect(rows[0]).not.toHaveProperty("n");
    const zone = fields.zone as Item[];
    expect(zone[0]).toEqual({ id: "z1" });
    expect(markdown(zone[1].quote)).toBe("Push.");
  });

  it("is of the rows that are given, where they are, a new one among them", async () => {
    const given = { rows: [{ id: "r2", n: "x" }, { n: "new" }] };
    const { fields, problems } = await read({
      fields: given,
      richText: {
        "rows[0].body": edits(["Second", "2nd"]),
        "rows[1].body": { markdown: "Fresh." },
      },
    });
    expect(problems).toEqual([]);
    expect(
      (fields.rows as Item[]).map(({ body: made, ...row }) => [
        row,
        markdown(made),
      ])
    ).toEqual([
      [{ id: "r2", n: "x" }, "2nd."],
      [{ n: "new" }, "Fresh."],
    ]);
    // What was given is left as it was.
    expect(given).toEqual({ rows: [{ id: "r2", n: "x" }, { n: "new" }] });
  });

  it("is of the one item of a field that takes several, which a read gives as a list", async () => {
    const { fields, problems } = await read({
      top: { ...top, fields: [EITHER] },
      entry: {
        either: [{ id: "e1", _componentType: "pull", quote: words("Pull.") }],
      },
      richText: { "either[0].quote": edits(["Pull", "Push"]) },
    });
    expect(problems).toEqual([]);
    expect(markdown((fields.either as Item).quote)).toBe("Push.");
  });

  it("is left undone where one part of it can't be made, told at that part", async () => {
    const { fields, problems } = await read({
      richText: {
        "seo.intro": edits(["Hot", "Cold"]),
        body: edits(["Munday", "Monday"], ["nowhere", "x"]),
        "rows[0].body": edits(["First.", "<b>"]),
        "rows[1].body": { markdown: "<b>" },
      },
    });
    expect(problems.map(({ path, code }) => [path, code])).toEqual([
      [at("body", ".edits[1].find"), "TEXT_FIND"],
      [at("rows[0].body"), "TEXT_TAG"],
      [at("rows[1].body", ".markdown"), "TEXT_TAG"],
    ]);
    expect(fields).not.toHaveProperty("body");
  });

  it.each([
    ["title", "a field that is no rich text"],
    ["rows[7].body", "a row that isn't there"],
    ["rows.body", "a list without the row"],
    ["seo[1].intro", "a row of what is no list"],
    ["body.x", "something in a text"],
    ["body[", "no path"],
    ["", "nothing"],
  ])("is refused for %j, %s", async path => {
    expect(await told({ richText: { [path]: edits(["a", "b"]) } })).toEqual([
      [at(path), "UNKNOWN_FIELD"],
    ]);
  });

  it("has one way: not among the fields too, nor in what they clear", async () => {
    const body = edits(["Munday", "Monday"]);
    const row = edits(["First", "1st"]);
    const cases: [Item, string, object, [string, string][]][] = [
      [{ body: words("New.") }, "body", body, []],
      [{ body: null }, "body", body, []],
      // Refused there, it is given all the same.
      [{ body: "<b>" }, "body", body, [["body", "TEXT_TAG"]]],
      [{ rows: [{ id: "r1", body: "x" }] }, "rows[0].body", row, []],
      [{ seo: null }, "seo.intro", edits(["Hot", "x"]), []],
    ];
    for (const [fields, path, change, also] of cases) {
      const answers = await told({
        fields,
        richText: { [path]: change } as never,
      });
      expect(answers).toEqual([...also, [at(path), "FIELD_GIVEN_TWICE"]]);
    }
  });

  it("has one way: whole or in part, whatever comes from outside", async () => {
    for (const change of [
      { markdown: "x", edits: [] },
      {},
      null,
      "x",
      { markdown: 7 },
      { edits: "x" },
      { edits: [{ find: "x" }] },
      { removeBlocks: ["1"] },
    ]) {
      expect(await told({ richText: { body: change } as never })).toEqual([
        [at("body"), "INVALID_TYPE"],
      ]);
    }
  });

  it("can't be changed in part where there is none yet, nor in a list whose rows have no IDs", async () => {
    expect(await told({ richText: { notes: edits(["a", "b"]) } })).toEqual([
      [at("notes"), "TEXT_EMPTY"],
    ]);
    expect(
      await told({
        entry: { ...ENTRY, rows: [{ body: words("First.") }] },
        richText: { "rows[0].body": edits(["First", "1st"]) },
      })
    ).toEqual([[at("rows[0].body"), "FIELD_NOT_SET_HERE"]]);
  });
});

describe("a block to remove", () => {
  const removeBlocks = [1];
  const kinds = (fields: Item) =>
    (
      fields.body as { root: { children: { type: string }[] } }
    ).root.children.map(({ type }) => type);

  it("goes by its number alone, its line with it", async () => {
    const { fields, problems, texts } = await read({
      richText: { body: { removeBlocks } },
    });
    expect(problems).toEqual([]);
    expect(kinds(fields)).toEqual(["paragraph", "paragraph"]);
    expect(texts[0].change.removed).toMatchObject([{ kind: "video" }]);
  });

  it("goes beside other changes, whether or not one of them takes its line out", async () => {
    const line = String(markdown(ENTRY.body)).split("\n\n")[1];
    for (const change of [
      edits(["Munday", "Monday"]),
      edits([`${line}\n\n`, ""]),
    ]) {
      const { fields, problems } = await read({
        richText: { body: { ...change, removeBlocks } },
      });
      expect(problems).toEqual([]);
      expect(kinds(fields)).toEqual(["paragraph", "paragraph"]);
    }
    // Taken out and not named, it is refused.
    expect(await told({ richText: { body: edits([line, ""]) } })).toEqual([
      [at("body"), "TEXT_PLACEHOLDER"],
    ]);
  });

  it("is refused where there is none", async () => {
    expect(
      await told({ richText: { body: { removeBlocks: [1, 9] } } })
    ).toEqual([[at("body"), "TEXT_PLACEHOLDER"]]);
  });
});

describe("a problem a later check finds", () => {
  it("is told at the place in the input it comes from", async () => {
    const { placesGiven } = await read({
      fields: { title: "x", seo: { intro: "y" } },
      richText: {
        body: edits(["Munday", "Monday"]),
        "rows[1].body": edits(["Second", "2nd"]),
      },
    });
    const placed = (path: string) =>
      placesGiven([{ path, code: "X", message: "m", needs: "n" }])[0];
    expect(placed("title")).toEqual({
      path: "title",
      code: "X",
      message: "m",
      needs: "n",
    });
    for (const path of ["seo.intro", "removeRows[0]", ""]) {
      expect(placed(path).path).toBe(path);
    }
    for (const path of ["body", "rows[1].body"]) {
      expect(placed(path).path).toBe(at(path));
    }
    // A list that is only there to hold a text.
    expect(placed("rows").path).toBe(at("rows[1].body"));
  });
});
