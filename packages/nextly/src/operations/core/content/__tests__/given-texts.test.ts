/**
 * The texts of an input, read into the fields to save.
 *
 * - Markdown becomes rich text wherever a rich text stands: a field of the entry, of a group, of a
 *   row and of an item of a field group; a row is read over the stored row of its ID, not its place;
 * - what a change doesn't touch stays the stored node, and what Markdown can't say is told;
 * - parts of a text are changed all or none, and put among the fields with every other row of the
 *   list by its ID;
 * - a block goes where it is named, by the field and its number;
 * - every problem is told at the place in the input it comes from, the row or the edit included,
 *   and so is one that a later check finds in what was put among the fields here;
 * - a field the person isn't told of is left as it was given, with no word about its text.
 */
import { describe, expect, it } from "vitest";

import type { Level } from "../../../../domains/schema/describe/describe-source";
import { convertRichTextToMarkdown } from "../../../../shared/lib/rich-text-markdown";
import { readTexts, type GivenTexts } from "../given-texts";
import type { ContentItem } from "../input";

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
  {
    name: "zone",
    type: "component",
    components: ["card", "pull"],
    repeatable: true,
    fields: [
      { name: "#card", type: "group", fields: [body] },
      { name: "#pull", type: "group", fields: [quote] },
    ],
  },
];

const ENTRY: ContentItem = {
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
    edits: [],
    removeBlocks: [],
    asStored: false,
    entry: ENTRY,
    top,
    readable: path => Promise.resolve(path[0] !== "secret"),
    ...given,
  });

const markdown = (value: unknown) => convertRichTextToMarkdown(value as never);
const told = async (given: Partial<GivenTexts>) =>
  (await read(given)).problems.map(({ path, code }) => [path, code]);
const edit = (field: string, find: string, replace: string) => ({
  field,
  find,
  replace,
});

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
    expect(markdown((fields.seo as ContentItem).intro)).toBe("**Warm.**");
    const rows = fields.rows as ContentItem[];
    expect(rows.map(row => markdown(row.body))).toEqual(["Second!", "New."]);
    expect(rows[0].id).toBe("r2");
    const [pull, card] = fields.zone as ContentItem[];
    expect(markdown(pull.quote)).toBe("Pulled.");
    expect(markdown(card.body)).toBe("Fresh.");
  });

  it("is told with what the change could not keep", async () => {
    const { texts } = await read({
      fields: { body: "On Monday." },
      removeBlocks: [{ field: "body", number: 1 }],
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
    const { fields, problems } = await read({
      fields: { body: stored },
      asStored: true,
    });
    expect(fields.body).toBe(stored);
    expect(problems).toEqual([]);
  });

  it("is refused at its own place, all at once, and left out of the fields", async () => {
    const { fields, problems } = await read({
      fields: {
        body: "no video",
        seo: { intro: 7 },
        rows: [{ id: "r1" }, { id: "r2", n: "x", body: "a\n\n<b>" }],
      },
    });
    expect(problems.map(({ path, code }) => [path, code])).toEqual([
      ["fields.body", "TEXT_PLACEHOLDER"],
      ["fields.seo.intro", "INVALID_TYPE"],
      ["fields.rows[1].body", "TEXT_TAG"],
    ]);
    expect(problems[0].message).toContain("Launch film");
    expect(problems[0].needs).toContain('"field": "body"');
    expect(problems[2].message).toMatch(/^Line 3: /);
    expect(fields).toEqual({
      seo: {},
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
    ).toEqual([["fields.rows[0].body", "TEXT_LIMIT"]]);
  });

  it("is left as it was given where the person isn't told of the field", async () => {
    const { fields, problems, texts } = await read({
      fields: { secret: "<b>", nosuch: "<b>", extra: 1 },
      edits: [edit("secret", "hush", "x"), edit("nosuch", "hush", "x")],
    });
    expect(fields).toEqual({ secret: "<b>", nosuch: "<b>", extra: 1 });
    expect(texts).toEqual([]);
    // Both alike: given twice, whatever stands there.
    expect(new Set(problems.map(({ code }) => code)).size).toBe(1);
    const alone = await read({
      edits: [edit("secret", "hush", "x"), edit("nosuch", "hush", "x")],
    });
    const [kept, none] = alone.problems;
    expect({ ...kept, path: "" }).toEqual({ ...none, path: "" });
  });
});

describe("parts of a text", () => {
  it("change it alone, one after another, and leave the rest the stored nodes", async () => {
    const { fields, problems } = await read({
      edits: [
        edit("body", "Munday", "Monday"),
        edit("body", "On Monday", "Come on Monday"),
      ],
    });
    expect(problems).toEqual([]);
    expect(Object.keys(fields)).toEqual(["body"]);
    const { root } = fields.body as { root: { children: object[] } };
    expect(root.children[0]).toMatchObject({
      children: [{ text: "Come on Monday." }],
    });
    expect(root.children.slice(1)).toEqual([VIDEO, RED]);
  });

  it("are put where the text stands, with every other row by its ID", async () => {
    const { fields, problems } = await read({
      edits: [
        edit("seo.intro", "Hot", "Cold"),
        edit("rows[1].body", "Second", "2nd"),
        edit("rows[0].body", "First", "1st"),
        edit("zone[1].quote", "Pull", "Push"),
      ],
    });
    expect(problems).toEqual([]);
    expect(markdown((fields.seo as ContentItem).intro)).toBe("Cold.");
    const rows = fields.rows as ContentItem[];
    expect(rows.map(({ id }) => id)).toEqual(["r1", "r2"]);
    expect(rows.map(row => markdown(row.body))).toEqual(["1st.", "2nd."]);
    expect(rows[0]).not.toHaveProperty("n");
    const zone = fields.zone as ContentItem[];
    expect(zone[0]).toEqual({ id: "z1" });
    expect(markdown(zone[1].quote)).toBe("Push.");
  });

  it("are all left undone where one can't be, each problem at its own edit", async () => {
    const { fields, problems } = await read({
      edits: [
        edit("seo.intro", "Hot", "Cold"),
        edit("body", "Munday", "Monday"),
        edit("body", "nowhere", "x"),
        edit("rows[0].body", "First.", "<b>"),
      ],
    });
    expect(problems.map(({ path, code }) => [path, code])).toEqual([
      ["text_edits[2].find", "TEXT_FIND"],
      ["text_edits[3]", "TEXT_TAG"],
    ]);
    expect(Object.keys(fields)).toEqual(["seo"]);
  });

  it.each([
    ["title", "a field that is no rich text"],
    ["rows[7].body", "a row that isn't there"],
    ["rows.body", "a list without the row"],
    ["body.x", "something in a text"],
    ["body[", "no path"],
    ["", "nothing"],
  ])("are refused for %j, %s", async field => {
    expect(await told({ edits: [edit(field, "a", "b")] })).toEqual([
      ["text_edits[0].field", "UNKNOWN_FIELD"],
    ]);
  });

  it("are refused where there is no text yet, and beside the same field given whole", async () => {
    expect(await told({ edits: [edit("notes", "a", "b")] })).toEqual([
      ["text_edits[0]", "TEXT_EMPTY"],
    ]);
    expect(
      await told({
        fields: { rows: [{ id: "r1" }, { id: "r2" }] },
        edits: [edit("rows[0].body", "First", "1st")],
      })
    ).toEqual([["text_edits[0].field", "FIELD_GIVEN_TWICE"]]);
  });

  it("are refused in a list whose rows have no IDs", async () => {
    expect(
      await told({
        entry: { ...ENTRY, rows: [{ body: words("First.") }] },
        edits: [edit("rows[0].body", "First", "1st")],
      })
    ).toEqual([["text_edits[0].field", "FIELD_NOT_SET_HERE"]]);
  });
});

describe("a block to remove", () => {
  const removeBlocks = [{ field: "body", number: 1 }];
  const kinds = (fields: ContentItem) =>
    (
      fields.body as { root: { children: { type: string }[] } }
    ).root.children.map(({ type }) => type);

  it("goes by its number alone, its line with it", async () => {
    const { fields, problems, texts } = await read({ removeBlocks });
    expect(problems).toEqual([]);
    expect(kinds(fields)).toEqual(["paragraph", "paragraph"]);
    expect(texts[0].change.removed).toMatchObject([{ kind: "video" }]);
  });

  it("goes beside other changes, whether or not one of them takes its line out", async () => {
    const line = String(markdown(ENTRY.body)).split("\n\n")[1];
    for (const edits of [
      [edit("body", "Munday", "Monday")],
      [edit("body", `${line}\n\n`, "")],
    ]) {
      const { fields, problems } = await read({ edits, removeBlocks });
      expect(problems).toEqual([]);
      expect(kinds(fields)).toEqual(["paragraph", "paragraph"]);
    }
    // Taken out and not named, it is refused.
    expect(await told({ edits: [edit("body", line, "")] })).toEqual([
      ["text_edits[0]", "TEXT_PLACEHOLDER"],
    ]);
  });

  it("is refused at its own place where there is none", async () => {
    expect(
      await told({
        removeBlocks: [
          { field: "body", number: 1 },
          { field: "body", number: 9 },
          { field: "title", number: 1 },
        ],
      })
    ).toEqual([
      ["remove_blocks[2].field", "UNKNOWN_FIELD"],
      ["remove_blocks[1].number", "TEXT_PLACEHOLDER"],
    ]);
    // Of a field that is given, and whose text isn't.
    expect(
      await told({
        fields: { seo: {} },
        removeBlocks: [{ field: "seo.intro", number: 1 }],
      })
    ).toEqual([["remove_blocks[0].field", "FIELD_GIVEN_TWICE"]]);
  });
});

describe("a problem a later check finds", () => {
  it("is told at the place in the input it comes from", async () => {
    const { placesGiven } = await read({
      fields: { title: "x", seo: { intro: "y" } },
      edits: [
        edit("body", "Munday", "Monday"),
        edit("rows[1].body", "Second", "2nd"),
      ],
    });
    const at = (path: string) =>
      placesGiven([{ path, code: "X", message: "m", needs: "n" }])[0];
    expect(at("title")).toEqual({
      path: "fields.title",
      code: "X",
      message: "m",
      needs: "n",
    });
    expect(at("seo.intro").path).toBe("fields.seo.intro");
    expect(at("body").path).toBe("text_edits[0].field");
    expect(at("rows[1].body").path).toBe("text_edits[1].field");
    expect(at("rows").path).toBe("text_edits[1].field");
    expect(at("removeRows[0]").path).toBe("remove_rows[0]");
  });
});
