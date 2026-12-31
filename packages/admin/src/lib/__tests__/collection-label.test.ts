/**
 * A collection's singular label as it reads inside a sentence ("New page",
 * "This page is treated as Drafting"): an ordinary word is lowered, a name
 * or an acronym keeps its capitals.
 */
import { describe, expect, it } from "vitest";

import { labelInSentence } from "../collection-label";

describe("labelInSentence", () => {
  it.each([
    ["Page", "page"],
    ["Reviewed note", "reviewed note"],
    ["Blog post", "blog post"],
    ["É", "é"],
  ])("lowers an ordinary word: %s", (label, expected) => {
    expect(labelInSentence(label)).toBe(expected);
  });

  it.each(["FAQ", "iPhone guide", "SEO page", "page", "", "3D model"])(
    "keeps a name, an acronym, or a label that starts lower or with no letter: %s",
    label => {
      expect(labelInSentence(label)).toBe(label);
    }
  );
});
