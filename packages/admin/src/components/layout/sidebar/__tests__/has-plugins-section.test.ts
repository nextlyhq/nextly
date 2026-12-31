import { describe, expect, it } from "vitest";

import { hasPluginsSection } from "../lib/has-plugins-section";

const NO_SETTINGS_LINK = { hasReachablePluginSettings: false };

describe("hasPluginsSection", () => {
  /**
   * A fresh project has no plugins, so no plugin settings link either, and
   * only `canManageSettings` keeps the entry. It has to: `/admin/plugins`
   * lists installed plugins and explains in its empty state that plugins are
   * added through the Nextly config, and the sidebar entry is the only route
   * to it.
   */
  it("shows the entry to a settings manager on a fresh project", () => {
    expect(
      hasPluginsSection({ canManageSettings: true }, NO_SETTINGS_LINK)
    ).toBe(true);
  });

  /**
   * A role holding only a plugin's own settings permission. It manages no
   * settings, but the plugin's settings page lets it in, and the panel is the
   * one route to that page.
   */
  it("shows it for a role that can open a plugin's settings page and nothing else", () => {
    expect(
      hasPluginsSection(
        { canManageSettings: false },
        { hasReachablePluginSettings: true }
      )
    ).toBe(true);
  });

  /**
   * The separating case. A reader who may read a plugin's collections, or
   * open its menu items, finds them where the plugin puts them, never in this
   * panel; the entry would open an empty one.
   */
  it("hides it from anyone the panel lists nothing for", () => {
    expect(
      hasPluginsSection({ canManageSettings: false }, NO_SETTINGS_LINK)
    ).toBe(false);
  });
});
