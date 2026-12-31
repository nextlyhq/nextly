/**
 * The check a word an author saves passes: it keeps every placeholder its
 * default uses, names no other, and is short enough to draw.
 */
import { describe, expect, it } from "vitest";

import { WORD_LENGTH_LIMIT, wordProblem } from "./word-check";

describe("a word an author saves", () => {
  it("passes with every placeholder its default uses, in any order or language", () => {
    expect(wordProblem("hintRange", "Faites {min} à {max} choix.")).toBe(
      undefined
    );
    expect(wordProblem("picksRange", "{max} at most, {min} at least")).toBe(
      undefined
    );
    expect(wordProblem("choose", "Faites votre choix…")).toBe(undefined);
  });

  it("is refused when it drops a placeholder, naming the one and what it shows", () => {
    expect(wordProblem("hintRange", "Choose {min} to some.")).toBe(
      "Keep {max}: it shows the most picks."
    );
    expect(wordProblem("picksAtLeast", "Pick more.")).toBe(
      "Keep {min}: it shows the fewest picks."
    );
    expect(wordProblem("hintExactly", "Choose some.")).toBe(
      "Keep {min}: it shows the number of picks."
    );
    expect(wordProblem("fileTooLarge", "This file is too large.")).toBe(
      "Keep {size}: it shows the largest file the field takes."
    );
  });

  it("is refused when it names a placeholder its word has no value for", () => {
    expect(wordProblem("hintAtMost", "Up to {max} of {count}.")).toBe(
      "{count} can't be used here. This word can use {max}."
    );
    expect(wordProblem("choose", "Pick {min}…")).toBe(
      "{min} can't be used here. This word takes no placeholders."
    );
  });

  it("is refused past the length a form can draw", () => {
    expect(wordProblem("other", "x".repeat(WORD_LENGTH_LIMIT))).toBe(undefined);
    expect(wordProblem("other", "x".repeat(WORD_LENGTH_LIMIT + 1))).toBe(
      `Use ${WORD_LENGTH_LIMIT} characters or fewer.`
    );
  });

  it("is never refused when blank, which means the default", () => {
    expect(wordProblem("hintRange", "")).toBe(undefined);
    expect(wordProblem("hintRange", "   ")).toBe(undefined);
  });
});
