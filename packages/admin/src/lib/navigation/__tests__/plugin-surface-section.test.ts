import { describe, expect, it } from "vitest";

import { NO_RAIL_SECTION } from "@admin/constants/nav-sections";

import { pluginSurfaceSection } from "../section-resolvers";

/**
 * The deferral chain a plugin's page or menu item follows to find its rail
 * entry, if it has one. Each case names which of the three inputs decides, because the value
 * alone does not say which rule produced it.
 */
describe("pluginSurfaceSection", () => {
  it("uses what the surface itself declared", () => {
    expect(pluginSurfaceSection("settings", undefined, "acme")).toBe(
      "settings"
    );
  });

  it("lets the surface OVERRIDE its plugin's placement", () => {
    // The case that makes this a chain rather than a lookup: a plugin under
    // Settings can still put one page under Collections.
    expect(pluginSurfaceSection("collections", "settings", "acme")).toBe(
      "collections"
    );
  });

  it("defers to the plugin's placement when the surface says nothing", () => {
    expect(pluginSurfaceSection(undefined, "settings", "acme")).toBe(
      "settings"
    );
  });

  it("lights no rail entry when neither declares anything", () => {
    expect(pluginSurfaceSection(undefined, undefined, "acme")).toBe(
      NO_RAIL_SECTION
    );
  });

  it("lights no rail entry for a page placed nowhere", () => {
    expect(pluginSurfaceSection("none", undefined, "acme")).toBe(
      NO_RAIL_SECTION
    );
    // Named on the page, it is not overridden by its plugin's place.
    expect(pluginSurfaceSection("none", "settings", "acme")).toBe(
      NO_RAIL_SECTION
    );
    expect(pluginSurfaceSection(undefined, "none", "acme")).toBe(
      NO_RAIL_SECTION
    );
  });

  it.each([
    ["declared on the surface", "standalone", undefined],
    ["inherited from the plugin", undefined, "standalone"],
  ])("resolves standalone to the plugin's own entry (%s)", (_why, a, b) => {
    expect(pluginSurfaceSection(a, b, "acme-helpdesk")).toBe(
      "standalone-acme-helpdesk"
    );
  });

  it("maps 'users' to Settings, where user management is rendered", () => {
    expect(pluginSurfaceSection("users", undefined, "acme")).toBe("settings");
  });

  it.each(["plugins", "media", "dashboard", "nonsense"])(
    "lights no rail entry for %s, which names no place there is",
    value => {
      // Older servers, or a plugin built against a newer vocabulary, can send
      // a place this admin does not have: there is no Plugins place to fall
      // back to, and lighting a panel that does not list the page would point
      // at the wrong menu.
      expect(pluginSurfaceSection(value, undefined, "acme")).toBe(
        NO_RAIL_SECTION
      );
      expect(pluginSurfaceSection(undefined, value, "acme")).toBe(
        NO_RAIL_SECTION
      );
    }
  );
});
