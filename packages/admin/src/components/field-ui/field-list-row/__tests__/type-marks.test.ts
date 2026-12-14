/**
 * The marks a field list row draws for the types only a form offers: each
 * its own, as plain as a core type's, never the first-three-letters fallback
 * a plugin's type gets.
 *
 * @module components/field-ui/field-list-row/__tests__/type-marks.test
 */
import { describe, expect, it } from "vitest";

import { fieldTypeMark } from "../type-marks";

describe("fieldTypeMark for a form's types", () => {
  it("gives each type only a form offers its own mark", () => {
    expect(fieldTypeMark("file")).toBe("FILE");
    expect(fieldTypeMark("phone")).toBe("TEL");
    expect(fieldTypeMark("url")).toBe("URL");
    expect(fieldTypeMark("time")).toBe("TIME");
    expect(fieldTypeMark("hidden")).toBe("HID");
    expect(fieldTypeMark("consent")).toBe("OK");
  });

  it("still marks a plugin's type by its first letters", () => {
    expect(fieldTypeMark("rating")).toBe("RAT");
  });
});
