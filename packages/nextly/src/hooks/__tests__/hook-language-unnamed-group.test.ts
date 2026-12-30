/**
 * A write of a translated field inside a group with no name moves no shared part, exactly as a
 * write of a top-level translated field moves none.
 *
 * Classified at the top level alone, the group's translated child counts as a shared field,
 * and a save of it would run the shared-part hooks — before-read/before-change over values
 * that live per language.
 *
 * @module hooks/__tests__/hook-language-unnamed-group.test
 */
import { describe, expect, it } from "vitest";

import { writeMovesSharedPart, type SharedPartOf } from "../hook-language";

// The unnamed group's shape is only legal in stored fields, which the classifier reads loosely.
const entity = {
  fields: [
    {
      type: "group",
      fields: [{ name: "notice", type: "text", localized: true }],
    },
    { name: "slug", type: "text", localized: false },
  ],
  localized: true,
  hasLifecycle: true,
  publishesPerLanguage: true,
  defaultLocale: "en",
} as unknown as SharedPartOf;

describe("writeMovesSharedPart over a group with no name", () => {
  it("a write of the translated child moves no shared part", () => {
    expect(writeMovesSharedPart(entity, { notice: "Opened" }, "en")).toBe(
      false
    );
  });

  it("a write of a shared field moves the shared part", () => {
    expect(writeMovesSharedPart(entity, { slug: "x" }, "en")).toBe(true);
  });

  // On an entity that publishes each language on its own, a status write for one language is a
  // per-language move, not a shared one — beside a translated child's write it stays
  // per-language too.
  it("a status write beside the child's write stays per-language", () => {
    expect(
      writeMovesSharedPart(
        entity,
        { notice: "Opened", status: "published" },
        "es"
      )
    ).toBe(false);
    expect(
      writeMovesSharedPart(
        entity,
        { notice: "Opened", status: "published" },
        "en"
      )
    ).toBe(true);
  });
});
