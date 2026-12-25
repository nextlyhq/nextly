/**
 * What a restore as draft says: the fields it left are named as the editor shows them, with the
 * labelled containers around them, up to five by name; one hidden from the person never is.
 */
import { describe, expect, it } from "vitest";

import { restoredNotice } from "../restored-notice";

const group = (name: string, more: object = {}) => ({
  name,
  type: "group",
  fields: [],
  ...more,
});
const left = (fields: { name?: string }[], withheld: string[] = []) =>
  /couldn't bring back (.*?) completely, so (?:it stays|they stay) as/.exec(
    restoredNotice(
      "today",
      ["one", "two", "three", "four", "five", "six", "seven", "two.words"],
      fields,
      withheld
    )
  )?.[1];

describe("what a restore as draft says it left", () => {
  it("names nothing where nothing was left", () => {
    expect(left([group("other")])).toBeUndefined();
  });

  it("names a field by its label, else by its key made readable", () => {
    expect(left([group("one", { label: "Hero" }), group("two")])).toBe(
      "Hero and Two"
    );
  });

  it("names a field inside an unnamed group, and by the group's label where it has one", () => {
    expect(
      left([
        { type: "group", fields: [group("one")] } as never,
        { type: "group", label: "Offer", fields: [group("two")] } as never,
      ])
    ).toBe("One and Offer › Two");
  });

  it("names five and counts the rest", () => {
    const all = ["one", "two", "three", "four", "five", "six", "seven"];
    expect(left(all.map(name => group(name)))).toBe(
      "One, Two, Three, Four, Five, and 2 more"
    );
  });

  it.each([
    {
      fields: [group("one", { label: "Hero" })],
      says: "so it stays as it is now, with everything in it.",
    },
    {
      fields: [group("one"), group("two")],
      says: "so they stay as they are now, with everything in them.",
    },
  ])("says that what it left stays: $says", ({ fields, says }) => {
    expect(restoredNotice("today", ["one", "two"], fields)).toContain(says);
  });

  it("never names a field the form hides, alone or inside a hidden group", () => {
    const hidden = { admin: { hidden: true } };
    expect(
      left([
        group("one"),
        group("two", { label: "Kept aside", ...hidden }),
        { type: "group", fields: [group("three")], ...hidden } as never,
      ])
    ).toBe("One");
  });

  it("never names a field hidden from the person", () => {
    expect(left([group("one"), group("two")], ["one", "two.words"])).toBe(
      "Two"
    );
  });
});
