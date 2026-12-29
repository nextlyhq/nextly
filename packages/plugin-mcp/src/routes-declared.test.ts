/**
 * Every route this plugin contributes declares what reaching it takes: a
 * permission, `public`, a `principal`, `checksAccess: true` or `siteWide: false`.
 * An undeclared route is refused for every caller, so one added without a
 * declaration fails here rather than on every request.
 */
import { undeclaredPluginRoutes } from "@nextlyhq/plugin-sdk/testing";
import { describe, expect, it } from "vitest";

import { EVERY_PART } from "./__tests__/oauth/every-part";
import { buildMcpPlugin, mcpPlugin } from "./plugin";

describe("the plugin's routes", () => {
  it("each declare what reaching them takes, with its endpoint on", () => {
    expect(undeclaredPluginRoutes(mcpPlugin({ enabled: true }))).toEqual([]);
    expect(
      undeclaredPluginRoutes(buildMcpPlugin({ enabled: true }, EVERY_PART))
    ).toEqual([]);
  });
});
