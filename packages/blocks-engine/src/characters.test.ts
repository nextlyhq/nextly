import { afterEach, describe, expect, it, vi } from "vitest";

// Through the package's root entry, where callers import it from.
import {
  charactersOf,
  countCharacters,
  firstCharacters,
  isInvisibleText,
} from "./index";

/** Urdu "kitab" (book) with a zer under its first letter: four letters, five code points. */
const URDU_WORD = "کِتاب";
/** The first of those letters with its mark. */
const URDU_LETTER_WITH_MARK = "کِ";
/** A family: four people joined by three zero-width joiners. */
const FAMILY = "\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}";
/** Pakistan's flag: two regional indicators. */
const FLAG = "\u{1F1F5}\u{1F1F0}";
/** "e" followed by a combining acute accent, not the precomposed "é". */
const DECOMPOSED_E = "é";

describe("countCharacters", () => {
  it("counts a letter with its marks, an emoji family, a flag and a decomposed accent as one each", () => {
    expect(countCharacters(URDU_LETTER_WITH_MARK)).toBe(1);
    expect(countCharacters(FAMILY)).toBe(1);
    expect(countCharacters(FLAG)).toBe(1);
    expect(countCharacters(DECOMPOSED_E)).toBe(1);
  });

  it("counts an Urdu word by its letters, its marks riding on them", () => {
    // Five code points and five UTF-16 units, four letters as read.
    expect(URDU_WORD.length).toBe(5);
    expect(countCharacters(URDU_WORD)).toBe(4);
  });

  it("counts plain text, markup-looking text and nothing as they read", () => {
    expect(countCharacters("")).toBe(0);
    expect(countCharacters("Why <h1> matters")).toBe(16);
    expect(countCharacters("########")).toBe(8);
  });

  it("counts 200 emoji as 200, where string length says 400", () => {
    const emoji = "\u{1F680}".repeat(200);
    expect(emoji.length).toBe(400);
    expect(countCharacters(emoji)).toBe(200);
  });
});

describe("charactersOf", () => {
  it("splits text where a reader sees one character end and the next begin", () => {
    expect(charactersOf(`a${FAMILY}${FLAG}${DECOMPOSED_E}`)).toEqual([
      "a",
      FAMILY,
      FLAG,
      DECOMPOSED_E,
    ]);
  });
});

describe("firstCharacters", () => {
  it("keeps the first characters as people see them, never half of one", () => {
    expect(firstCharacters(`ab${FAMILY}cd`, 3)).toBe(`ab${FAMILY}`);
    expect(firstCharacters(`${FLAG}${FLAG}`, 1)).toBe(FLAG);
  });

  it("returns short text as it is", () => {
    expect(firstCharacters("Home", 10)).toBe("Home");
    expect(firstCharacters("Home", 0)).toBe("");
  });
});

describe("isInvisibleText", () => {
  it("holds for nothing, spaces, zero-width characters and both together", () => {
    expect(isInvisibleText("")).toBe(true);
    expect(isInvisibleText("   ")).toBe(true);
    expect(isInvisibleText("\t\n 　")).toBe(true);
    expect(isInvisibleText("​")).toBe(true);
    expect(isInvisibleText("⁠")).toBe(true);
    expect(isInvisibleText("﻿")).toBe(true);
    expect(isInvisibleText(" ​ ⁠﻿ ")).toBe(true);
  });

  it("holds for the other characters that draw nothing: joiners, direction marks, Hangul fillers", () => {
    expect(isInvisibleText("‌‍‎‏­")).toBe(true);
    expect(isInvisibleText("ㅤ")).toBe(true);
  });

  it("is false once one visible character is there", () => {
    expect(isInvisibleText(" a ")).toBe(false);
    expect(isInvisibleText("​#")).toBe(false);
    expect(isInvisibleText(URDU_WORD)).toBe(false);
    expect(isInvisibleText(FAMILY)).toBe(false);
    expect(isInvisibleText(".")).toBe(false);
  });
});

describe("without a grapheme segmenter", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("counts by code point, which never splits a character in two", async () => {
    vi.stubGlobal("Intl", { ...Intl, Segmenter: undefined });
    vi.resetModules();
    const fresh = await import("./characters");
    // Seven code points: four people and three joiners, each counted.
    expect(fresh.countCharacters(FAMILY)).toBe(7);
    expect(fresh.charactersOf(FLAG)).toHaveLength(2);
    expect(fresh.firstCharacters("\u{1F680}\u{1F680}", 1)).toBe("\u{1F680}");
  });
});
