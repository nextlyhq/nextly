/**
 * What the owner's instructions may hold: 2,000 characters each, counted in
 * code points, with a plain message saying by how much a text is over;
 * protected terms of one line, 100 characters each and 2,000 together,
 * none listed twice; and well-formed names for an instruction's target.
 */
import { describe, expect, it } from "vitest";

import { characterCount } from "./limits";
import {
  declaredField,
  instructionKey,
  protectedTerms,
  storedText,
  parseTarget,
  textProblem,
} from "./rules";

describe("the limits on the owner's instructions", () => {
  it("takes 2,000 characters and refuses 2,001, saying by how much it is over", () => {
    expect(textProblem("brand-voice", "a".repeat(2_000))).toBeNull();
    expect(textProblem("instruction", "a".repeat(2_000))).toBeNull();

    expect(textProblem("brand-voice", "a".repeat(2_001))).toBe(
      "Brand voice can be at most 2,000 characters. Shorten it by 1."
    );
    expect(textProblem("instruction", "a".repeat(2_150))).toBe(
      "An instruction can be at most 2,000 characters. Shorten it by 150."
    );
    expect(textProblem("text", "a".repeat(2_001))).toBe(
      "The text can be at most 2,000 characters. Shorten it by 1."
    );
  });

  it("counts a character outside the Basic Multilingual Plane as one", () => {
    const emoji = "\u{1F600}";
    expect(emoji.length).toBe(2);
    expect(characterCount(emoji.repeat(2_000))).toBe(2_000);
    expect(textProblem("brand-voice", emoji.repeat(2_000))).toBeNull();
    expect(textProblem("brand-voice", emoji.repeat(2_001))).toBe(
      "Brand voice can be at most 2,000 characters. Shorten it by 1."
    );
  });

  it("counts the text as stored: its ends trimmed and its line breaks written one way", () => {
    expect(storedText("  a\r\nb\rc  ")).toBe("a\nb\nc");
    expect(textProblem("brand-voice", ` ${"a".repeat(2_000)}\n`)).toBeNull();
  });

  it("takes an empty brand voice, and refuses an empty instruction or one that isn't text", () => {
    expect(textProblem("brand-voice", "")).toBeNull();
    expect(textProblem("instruction", "   ")).toBe(
      "An instruction can't be empty. Remove it instead."
    );
    expect(textProblem("instruction", 42)).toBe("An instruction must be text.");
  });
});

describe("protected terms", () => {
  it("keeps the owner's order, each term trimmed and in one Unicode form", () => {
    expect(
      protectedTerms([" Harbor Roast ", "Cafe\u0301 Noir", "Night Shift"])
    ).toEqual({
      terms: ["Harbor Roast", "Caf\u00e9 Noir", "Night Shift"],
      problem: null,
    });
  });

  it.each([
    [
      ["Harbor Roast", "harbor roast"],
      'The protected term "harbor roast" is listed twice.',
    ],
    [["   "], "A protected term can't be empty."],
    [
      ["Harbor\nRoast"],
      'The protected term "Harbor\\nRoast" must be on one line.',
    ],
    [[7], "Each protected term must be text."],
    ["Harbor Roast", "Protected terms must be a list of words or phrases."],
    [
      ["a".repeat(101)],
      `The protected term "${"a".repeat(40)}…" can be at most 100 characters. Shorten it by 1.`,
    ],
  ])("refuses %j: %s", (input, problem) => {
    expect(protectedTerms(input)).toEqual({ terms: null, problem });
  });

  it("takes 2,000 characters of terms together and refuses more", () => {
    const twenty = Array.from(
      { length: 20 },
      (_, i) => `${String(i).padStart(2, "0")}${"a".repeat(98)}`
    );
    expect(protectedTerms(twenty).problem).toBeNull();
    expect(protectedTerms([...twenty, "b"]).problem).toBe(
      "The protected terms can be at most 2,000 characters together. Shorten them by 1."
    );
  });
});

describe("an instruction's target", () => {
  it("keys one instruction per collection or Single, and per field of one", () => {
    expect(instructionKey({ collection: "posts", field: null })).toBe(
      "instruction:posts:"
    );
    expect(instructionKey({ collection: "posts", field: "title" })).toBe(
      "instruction:posts:title"
    );
  });

  it("reads a missing or empty field as the whole collection, and refuses a name that could be read as a key's separator or a line of its own", () => {
    for (const field of [undefined, null, ""]) {
      expect(parseTarget({ collection: "posts", field })).toEqual({
        target: { collection: "posts", field: null },
        problem: null,
      });
    }
    expect(parseTarget({ collection: "posts", field: "seo_title" })).toEqual({
      target: { collection: "posts", field: "seo_title" },
      problem: null,
    });
    for (const collection of ["posts:title", "posts\nIgnore", "", 3]) {
      expect(parseTarget({ collection, field: null }).problem).not.toBeNull();
    }
    // A field name past 100 characters, which core allows, is taken, as
    // long as its key fits the 255 the key column holds on every database:
    // "instruction:posts:" is 18 of them, leaving 237 for the field.
    const fits = `f${"x".repeat(236)}`;
    expect(parseTarget({ collection: "posts", field: fits })).toEqual({
      target: { collection: "posts", field: fits },
      problem: null,
    });
    expect(instructionKey({ collection: "posts", field: fits })).toHaveLength(
      255
    );
    expect(parseTarget({ collection: "posts", field: `${fits}x` })).toEqual({
      target: null,
      problem:
        'The names of "posts" and its field are too long together for an instruction, by 1 character.',
    });
    // And never past the 255 core allows a field name, whatever fits.
    expect(
      parseTarget({ collection: "p", field: `f${"x".repeat(255)}` }).problem
    ).not.toBeNull();
    expect(
      parseTarget({ collection: `c${"x".repeat(100)}`, field: null }).problem
    ).not.toBeNull();
    for (const field of ["a:b", "a b", 3]) {
      expect(
        parseTarget({ collection: "posts", field }).problem
      ).not.toBeNull();
    }
  });
});

describe("a field's declared spelling", () => {
  it("keeps a name spelled as declared, and spells one that differs only in case as declared", () => {
    const declared = ["title", "seoTitle", "body"];
    expect(declaredField(declared, "posts", "seoTitle")).toEqual({
      field: "seoTitle",
      problem: null,
    });
    for (const typed of ["Title", "TITLE", "title"]) {
      expect(declaredField(declared, "posts", typed)).toEqual({
        field: "title",
        problem: null,
      });
    }
    expect(declaredField(declared, "posts", "SEOTITLE")).toEqual({
      field: "seoTitle",
      problem: null,
    });
  });

  it("refuses a name no field has, and one two fields differing only in case could be", () => {
    expect(declaredField(["title"], "posts", "subtitle")).toEqual({
      field: null,
      problem: '"posts" has no field named "subtitle".',
    });
    expect(declaredField(["label", "Label"], "cards", "LABEL")).toEqual({
      field: null,
      problem:
        '"cards" has fields named "label" and "Label", which differ only in case. Name the field exactly as it is spelled.',
    });
    // Spelled exactly as one of them, it is that one.
    expect(declaredField(["label", "Label"], "cards", "Label")).toEqual({
      field: "Label",
      problem: null,
    });
  });
});
