/**
 * The plugin a new author scaffolds names a place for everything it shows, so
 * its first development start warns about nothing and its collection and menu
 * item are drawn in a menu. Nextly's own plugins always name a place, and the
 * scaffold is the first one an author copies.
 *
 * The template is loaded as it ships: its SDK and `nextly/config` imports
 * resolve to this package's source (`template-imports`), the SDK's
 * `definePlugin` being this package's own.
 */
import { describe, expect, it } from "vitest";

import { myPlugin } from "../../../../templates/plugin/src/plugin";

import { pluginPlaceWarnings } from "./plugin-landing";

describe("the plugin template", () => {
  it("names a place, so a development start warns about nothing of it", () => {
    const plugin = myPlugin();
    expect(pluginPlaceWarnings([plugin], undefined, "development")).toEqual([]);
  });
});
