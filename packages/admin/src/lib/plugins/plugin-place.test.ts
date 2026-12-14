import { describe, expect, it } from "vitest";

import { hasMainMenuPlace, pluginPlace } from "./plugin-place";

describe("pluginPlace", () => {
  it("takes the item's own place, then its plugin's", () => {
    expect(pluginPlace("settings", "standalone")).toBe("settings");
    expect(pluginPlace(undefined, "users")).toBe("users");
  });

  it("reads a retired or unknown place, or none at all, as no place", () => {
    for (const value of [
      "plugins",
      "media",
      "dashboard",
      "nowhere",
      undefined,
    ]) {
      expect(pluginPlace(value, undefined)).toBe("none");
    }
  });
});

describe("hasMainMenuPlace", () => {
  it("is true for a plugin placed in the main menu", () => {
    expect(hasMainMenuPlace({ placement: "standalone" })).toBe(true);
  });

  it("is true for a plugin placed elsewhere that puts one item there on its own", () => {
    expect(
      hasMainMenuPlace({
        placement: "settings",
        menu: [{ section: "settings" }, { section: "standalone" }],
      })
    ).toBe(true);
    expect(
      hasMainMenuPlace({
        placement: "users",
        pages: [{ section: "standalone" }],
      })
    ).toBe(true);
  });

  it("is false when nothing of it is placed in the main menu", () => {
    expect(
      hasMainMenuPlace({
        placement: "settings",
        menu: [{ section: "settings" }, { section: "none" }],
        pages: [{ section: "settings" }],
      })
    ).toBe(false);
    expect(hasMainMenuPlace({ placement: "none" })).toBe(false);
  });
});
