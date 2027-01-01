/**
 * The source text recorded for a translated field inside a group with no name is kept when
 * migrate's post-cleanup runs, exactly as the source text of a top-level translated field is.
 *
 * Classified at the top level alone, the child counts as a field that keeps no translations,
 * and the cleanup would delete the recorded source text of a field that still translates.
 *
 * @module domains/i18n/provenance/__tests__/removed-field-sources-unnamed-group.test
 */
import { describe, expect, it } from "vitest";

import { translatedFieldNames } from "../removed-field-sources";

describe("translatedFieldNames over a group with no name", () => {
  it("keeps the source text of a translated child", () => {
    const fields = [
      {
        type: "group",
        fields: [{ name: "notice", type: "text", localized: true }],
      },
      { name: "gone", type: "text", localized: true },
    ] as never;

    const names = translatedFieldNames(fields, true);

    expect(names.has("notice")).toBe(true);
    expect(names.has("gone")).toBe(true);
  });

  it("keeps nothing for a shared child", () => {
    const fields = [
      {
        type: "group",
        fields: [{ name: "note", type: "text", localized: false }],
      },
    ] as never;

    expect(translatedFieldNames(fields, true).has("note")).toBe(false);
  });
});
