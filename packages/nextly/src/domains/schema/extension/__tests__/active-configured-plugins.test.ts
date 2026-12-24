/**
 * The plugins the running configuration lists, as a change's check of what it removes reads them
 * when its caller names none: not known until a configuration is published, so no plugin reads as
 * gone from it, and an index a plugin still configured added is never taken with a column as a
 * departed plugin's would be. Once published, an empty list is a configuration with no plugins.
 *
 * Runs on a process of its own (`KEEPS_MODULE_STATE` in `vitest.config.ts`), so it starts from
 * what a process starts with, before any boot published a configuration.
 */
import { describe, expect, it } from "vitest";

import { databaseRemovedElementsSources } from "../../ownership/removed-elements";
import {
  getActiveConfiguredPlugins,
  setActiveConfiguredPlugins,
} from "../active-schema";

describe("the configured plugins a process has published", () => {
  // Never read: the check asks the sources for the configured plugins only.
  const sources = () => databaseRemovedElementsSources({} as never, "sqlite");

  it("are not known before a configuration is published, so a change's check reads no plugin as gone", async () => {
    expect(getActiveConfiguredPlugins()).toBeUndefined();
    await expect(sources().configuredPlugins()).resolves.toBeUndefined();
  });

  it("are the configuration's once one is published, an empty list included, and unknown again once taken back", async () => {
    setActiveConfiguredPlugins(new Set(["@t/indexer"]));
    await expect(sources().configuredPlugins()).resolves.toEqual(
      new Set(["@t/indexer"])
    );
    setActiveConfiguredPlugins(new Set());
    await expect(sources().configuredPlugins()).resolves.toEqual(new Set());
    // A reload that does not land puts back what was there before the first publish.
    setActiveConfiguredPlugins(undefined);
    expect(getActiveConfiguredPlugins()).toBeUndefined();
  });
});
