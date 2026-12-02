/**
 * The Users › Fields list names each field's type as the user-field picker
 * does: the name is the catalog's, not one kept beside it, so a type added as
 * "Yes or no" is not listed as "Checkbox".
 */
import { USER_FIELD_TYPE_CATALOG } from "nextly/field-catalog";
import { describe, expect, it } from "vitest";

import { fieldTypeConfig } from "../index";

describe("a user field's type badge", () => {
  it.each([
    ["checkbox", "Yes or no"],
    ["select", "Dropdown"],
    ["radio", "Radio buttons"],
    ["textarea", "Long text"],
    ["text", "Text"],
  ])("names %s %s, as the picker does", (type, name) => {
    expect(fieldTypeConfig(type).label).toBe(name);
  });

  it("names every built-in user field type as the catalog does", () => {
    for (const entry of USER_FIELD_TYPE_CATALOG) {
      expect(fieldTypeConfig(entry.type).label).toBe(entry.label);
    }
  });

  it("keeps the generic badge for a type a plugin adds", () => {
    expect(fieldTypeConfig("star-rating").label).toBe("Custom");
  });
});
