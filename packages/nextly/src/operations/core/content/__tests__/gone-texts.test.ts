/**
 * Which stored texts a change takes away, told from what is stored and what is to be saved.
 *
 * What separates a correct comparison from a plausible broken one: a field kept from the person,
 * which what is to be saved leaves out, is not one that goes; a row that is only moved keeps its
 * text; and what goes with a row or a group is told at that place, never by the name of a field the
 * person may not know of.
 */
import { describe, expect, it } from "vitest";

import {
  goneTexts,
  LONG_TEXT,
  losesLooks,
  saysAnything,
  shareLeft,
} from "../gone-texts";

/** A stored rich text that says `text`. */
const says = (text: string) => ({
  root: {
    type: "root",
    children: [{ type: "paragraph", children: [{ type: "text", text }] }],
  },
});
const [one, two] = [says("One"), says("Two")];
const long = "a".repeat(LONG_TEXT);

/** What each kind of value stands in: one alone, a group's, a list's and a field group's. */
const TEXT = { name: "it", type: "richText" };
const inside = [{ name: "t", type: "richText" }];
const GROUP = { name: "it", type: "group", fields: inside };
const LIST = {
  name: "it",
  type: "repeater",
  fields: [...inside, { name: "hidden", type: "richText" }],
};
const ZONE = {
  name: "it",
  type: "component",
  fields: [{ name: "#card", type: "group", fields: inside }],
};
const JSON_FIELD = { name: "it", type: "json" };

const placesOf = (
  stored: Record<string, unknown>,
  data: Record<string, unknown>,
  field: object = TEXT,
  removeRows: string[] = []
) =>
  goneTexts(stored, data, [field], removeRows).map(({ path, isNamed }) => [
    path,
    isNamed,
  ]);

describe("the texts a change takes away", () => {
  it.each<[string, object, unknown, unknown, unknown[]]>([
    ["one cleared", TEXT, one, null, [["it", true]]],
    ["one with another in its place", TEXT, one, two, [["it", true]]],
    ["a long plain text", TEXT, long, "short", [["it", true]]],
    ["one in a group", GROUP, { t: one }, { t: null }, [["it.t", true]]],
    [
      "one in a group that is emptied",
      GROUP,
      { t: one },
      null,
      [["it", false]],
    ],
    [
      "one in an item kept as a list of one",
      ZONE,
      [{ _componentType: "card", t: one }],
      { _componentType: "card", t: null },
      [["it.t", true]],
    ],
    [
      "one in a row, at its place among the rows given",
      LIST,
      [{ id: "a" }, { id: "b", t: one }],
      [{ id: "b", t: null }, { id: "a" }],
      [["it[0].t", true]],
    ],
    [
      "one in a value of JSON, by a name that isn't in the new one",
      JSON_FIELD,
      { deep: [{ said: long }] },
      { other: 1 },
      [["it", true]],
    ],
    [
      "one in a list of JSON whose items have no IDs",
      JSON_FIELD,
      [{ said: long }, "x"],
      ["x"],
      [["it", true]],
    ],
  ])("are %s", (_, field, was, now, gone) => {
    expect(placesOf({ it: was }, { it: now }, field)).toEqual(gone);
  });

  it.each<[string, object, unknown, unknown]>([
    ["one that is the same", TEXT, one, structuredClone(one)],
    ["one of a field that isn't given", GROUP, { t: one }, { other: 1 }],
    ["a short plain text", TEXT, "a".repeat(LONG_TEXT - 1), "b"],
    [
      "one in a row that is moved",
      LIST,
      [{ id: "a", t: one }, { id: "b" }],
      [{ id: "b" }, { id: "a", t: one }],
    ],
    [
      "one that JSON holds in another place",
      JSON_FIELD,
      { first: long },
      { second: [long] },
    ],
    ["none where there was none", TEXT, null, one],
  ])("are not %s", (_, field, was, now) => {
    expect(placesOf({ it: was }, { it: now }, field)).toEqual([]);
  });

  it.each<[string, unknown, unknown, unknown]>([
    [
      "none for one that is deleted, whatever is left beside it",
      { text: long, label: "Keep" },
      { label: "Keep" },
      null,
    ],
    [
      "none for one deleted from a list, whose next item moves up",
      [long, "Keep"],
      ["Keep"],
      null,
    ],
    [
      "none for an item that is gone, by its ID",
      [
        { id: "a", said: long },
        { id: "b", said: "Keep" },
      ],
      [{ id: "b", said: "Changed" }],
      null,
    ],
    [
      "the text that is given in its place",
      { deep: [{ said: long, label: "Keep" }] },
      { deep: [{ said: "Another", label: "Keep" }] },
      "Another",
    ],
    [
      "the text of the same item, wherever it stands",
      [{ id: "a" }, { id: "b", said: long }],
      [{ id: "b", said: "Another" }, { id: "a" }],
      "Another",
    ],
  ])("in JSON have in their place %s", (_, was, now, inPlace) => {
    const gone = goneTexts({ it: was }, { it: now }, [JSON_FIELD], []);
    expect(gone.map(each => each.now ?? null)).toEqual([inPlace]);
  });

  it("are told by the row's removal, and by the list where a row is only left out", () => {
    const stored = {
      it: [
        { id: "a", t: one },
        { id: "b", hidden: two },
      ],
    };
    expect(placesOf(stored, { it: [] }, LIST, ["x", "b"])).toEqual([
      ["it", false],
      ["removeRows[1]", false],
    ]);
    // A field that isn't in the change at all is none of its business.
    expect(placesOf(stored, { title: "x" }, LIST)).toEqual([]);
  });
});

/** A stored rich text of these blocks, each its words or an image. */
const blocks = (...each: (string | { src: string })[]) => ({
  root: {
    type: "root",
    children: each.map(block =>
      typeof block === "string"
        ? { type: "paragraph", children: [{ type: "text", text: block }] }
        : { type: "image", ...block }
    ),
  },
});

describe("how much of a text is left", () => {
  it.each<[string, unknown, unknown, number]>([
    ["nothing, where it is cleared", blocks("one two"), null, 0],
    ["nothing, where other words are there", blocks("one two"), blocks("x"), 0],
    [
      "all of it, in another order and case",
      blocks("One two"),
      blocks("two", "one"),
      1,
    ],
    ["half, by its words", blocks("one two"), blocks("one more"), 0.5],
    ["a word as often as it is there", blocks("a a a a"), blocks("a"), 0.25],
    [
      "an image, as a word is",
      blocks("one", { src: "/a.png" }),
      blocks({ src: "/a.png" }),
      0.5,
    ],
    [
      "each sign of a script without spaces",
      "\u8336\u6e6f",
      "\u8336\u8336",
      0.5,
    ],
  ])("is %s", (_, was, now, share) => {
    expect(shareLeft(was, now)).toBe(share);
  });

  it("is nothing for a text that says nothing, whatever it is made of", () => {
    for (const empty of [null, "", " \n", blocks(), blocks("", " ")]) {
      expect(saysAnything(empty)).toBe(false);
    }
    for (const said of ["a", blocks("a"), blocks({ src: "/a.png" })]) {
      expect(saysAnything(said)).toBe(true);
    }
  });

  it("loses looks where the new one has less of a look or of an image, not of its words", () => {
    const styled = (text: string, style: string) => ({
      root: {
        type: "root",
        children: [
          { type: "paragraph", children: [{ type: "text", text, style }] },
        ],
      },
    });
    const red = styled("one", "color: red");
    expect(losesLooks(red, blocks("one"))).toBe(true);
    expect(losesLooks(red, styled("two", "color: red"))).toBe(false);
    expect(losesLooks(blocks("one"), blocks("two"))).toBe(false);
    expect(losesLooks(blocks("one", { src: "/a.png" }), blocks("one"))).toBe(
      true
    );
  });
});
