/**
 * The one rule for a stored interface language the admin has no catalog
 * for, which the user menu and Account settings both read.
 */
import { describe, expect, it } from "vitest";

import { unavailableInterfaceLanguage } from "./useInterfaceLanguage";

describe("unavailableInterfaceLanguage", () => {
  it("names a stored language the admin has no catalog for", () => {
    expect(unavailableInterfaceLanguage(["en", "fr"], "de")).toBe("de");
  });

  it("names none for a stored language the admin has", () => {
    expect(unavailableInterfaceLanguage(["en", "fr"], "fr")).toBeNull();
  });

  it("names none while the person follows the browser, or is not yet known", () => {
    expect(unavailableInterfaceLanguage(["en"], null)).toBeNull();
    expect(unavailableInterfaceLanguage(["en"], undefined)).toBeNull();
  });
});
