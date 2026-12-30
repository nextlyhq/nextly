/**
 * Which stored texts a change takes away, told from what is stored and what is to be saved.
 *
 * What separates a correct comparison from a plausible broken one: a field kept from the person,
 * which what is to be saved leaves out, is not one that goes; a row that is only moved keeps its
 * text; and what goes with a row or a group is told at that place, never by the name of a field the
 * person may not know of.
 */
import { describe, expect, it } from "vitest";

import { goneTexts, LONG_TEXT } from "../gone-texts";

/** A stored rich text that says `text`. */
const says = (text: string) => ({
  root: {
    type: "root",
    children: [{ type: "paragraph", children: [{ type: "text", text }] }],
  },
});
const [one, two] = [says("One"), says("Two")];
const long = "a".repeat(LONG_TEXT);

const placesOf = (
  stored: Record<string, unknown>,
  data: Record<string, unknown>,
  removeRows: string[] = []
) =>
  goneTexts(stored, data, removeRows).map(({ path, isNamed }) => [
    path,
    isNamed,
  ]);

describe("the texts a change takes away", () => {
  it.each<[string, unknown, unknown, unknown[]]>([
    ["one cleared", one, null, [["it", true]]],
    ["one given as it is stored in place of another", one, two, [["it", true]]],
    ["a long plain text", long, "short", [["it", true]]],
    ["one in a group", { t: one }, { t: null }, [["it.t", true]]],
    ["one in a group that is emptied", { t: one }, null, [["it", false]]],
    [
      "one in an item kept as a list of one",
      [{ _componentType: "card", t: one }],
      { _componentType: "card", t: null },
      [["it.t", true]],
    ],
    [
      "one in a row, at its place among the rows given",
      [{ id: "a" }, { id: "b", t: one }],
      [{ id: "b", t: null }, { id: "a" }],
      [["it[0].t", true]],
    ],
  ])("are %s", (_, was, now, gone) => {
    expect(placesOf({ it: was }, { it: now })).toEqual(gone);
  });

  it.each<[string, unknown, unknown]>([
    ["one that is the same", one, structuredClone(one)],
    ["one of a field that isn't given", { t: one }, { other: 1 }],
    ["a short plain text", "a".repeat(LONG_TEXT - 1), "b"],
    [
      "one in a row that is moved",
      [{ id: "a", t: one }, { id: "b" }],
      [{ id: "b" }, { id: "a", t: one }],
    ],
    ["none where there was none", null, one],
  ])("are not %s", (_, was, now) => {
    expect(placesOf({ it: was }, { it: now })).toEqual([]);
  });

  it("are told by the row's removal, and by the list where a row is only left out", () => {
    const stored = { rows: [{ id: "a", t: one }, { id: "b", hidden: two }] };
    expect(placesOf(stored, { rows: [] }, ["x", "b"])).toEqual([
      ["rows", false],
      ["removeRows[1]", false],
    ]);
    // A field that isn't in the change at all is none of its business.
    expect(placesOf(stored, { title: "x" })).toEqual([]);
  });
});
