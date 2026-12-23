/**
 * The saved section sizes say the builder glossary's words, and offer what
 * the Add panel can offer back, plus a row's own stored size.
 */
import { SAVED_SECTION_SIZE_WORDS } from "@nextlyhq/builder";
import { describe, expect, it } from "vitest";

import {
  OFFERED_SIZES,
  SAVED_SECTION_SIZES,
  sizesShownFor,
} from "./saved-section-sizes";

describe("the saved section sizes", () => {
  it("are named in the glossary's words, the band with its hint", () => {
    expect(SAVED_SECTION_SIZES.element.label).toBe(
      SAVED_SECTION_SIZE_WORDS.oneBlock
    );
    expect(SAVED_SECTION_SIZES.group.label).toBe(
      SAVED_SECTION_SIZE_WORDS.aFewBlocks
    );
    expect(SAVED_SECTION_SIZES.section).toEqual({
      label: SAVED_SECTION_SIZE_WORDS.fullWidthBand,
      hint: SAVED_SECTION_SIZE_WORDS.fullWidthBandHint,
    });
    expect(SAVED_SECTION_SIZES.page.label).toBe(
      SAVED_SECTION_SIZE_WORDS.wholePage
    );
  });

  it("offer the three the Add panel can offer back, and a stored page only to its row", () => {
    expect(OFFERED_SIZES).toEqual(["element", "group", "section"]);
    expect(sizesShownFor("")).toEqual(OFFERED_SIZES);
    expect(sizesShownFor("group")).toEqual(OFFERED_SIZES);
    expect(sizesShownFor("page")).toEqual([...OFFERED_SIZES, "page"]);
  });
});
