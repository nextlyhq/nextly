/**
 * Placement decides which sidebar section may list a plugin collection, and it
 * is a property of the plugin that OWNS the collection. These cover the inputs
 * where ownership and display grouping come apart: a collection with no
 * `admin.group` heading is still owned, so its placement is still knowable.
 */
import { describe, expect, it } from "vitest";

import { resolveCollectionPlacement } from "../collection-placement";

import type { PluginMetadata } from "@admin/types/branding";

const META = [
  {
    name: "@acme/settings-plugin",
    placement: "settings",
    collections: ["gadgets"],
  },
  { name: "@acme/plain", collections: ["widgets"] },
  { name: "@acme/grouped", group: "settings", collections: ["cogs"] },
] as unknown as PluginMetadata[];

describe("resolveCollectionPlacement", () => {
  /**
   * The separating case. `gadgets` carries no `admin.group`, so a lookup keyed
   * on the display group could not find its plugin; read from its owner, it is
   * placed all the same.
   */
  it("reads the placement from the plugin that owns the collection", () => {
    expect(resolveCollectionPlacement("gadgets", META)).toBe("settings");
  });

  it("falls back to the plugin's group when no placement is declared", () => {
    expect(resolveCollectionPlacement("cogs", META)).toBe("settings");
  });

  it("is undefined for a plugin declaring neither", () => {
    expect(resolveCollectionPlacement("widgets", META)).toBeUndefined();
  });

  it("is undefined for a collection no plugin claims", () => {
    expect(resolveCollectionPlacement("posts", META)).toBeUndefined();
  });

  it("is undefined when metadata has not loaded", () => {
    expect(resolveCollectionPlacement("gadgets", undefined)).toBeUndefined();
  });
});
