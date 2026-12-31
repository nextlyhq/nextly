/**
 * The options a site's pages are drawn under, stated once in `pageBuilder({
 * remotePatterns, limits, siteStyle })`: the instance offers them to the
 * site's page routes, which draw under them where they state none of their
 * own, and to `loadSiteStyle`, which layers the stored site style over the
 * code's.
 *
 * @module plugin-render-options.test
 */
import { SITE_RENDER_OPTIONS_SERVICE } from "@nextlyhq/blocks-react";
import { describe, expect, it } from "vitest";

import { pageBuilder } from "./plugin";
import { SITE_STYLE_CODE_SERVICE } from "./site-style-load";

/** What the instance offers under `service`, as a route reads it. */
function offeredBy(
  plugin: ReturnType<typeof pageBuilder>,
  service: string
): unknown {
  const make = plugin.contributes?.services?.[service] as
    | ((ctx: never) => unknown)
    | undefined;
  return make?.({} as never);
}

const patterns = [{ protocol: "https" as const, hostname: "cdn.example.com" }];
const limits = { maxDepth: 6, maxNodes: 900, maxBytes: 300_000 };

describe("the options a site's pages are drawn under", () => {
  it("are offered to the routes as the site set them", () => {
    const plugin = pageBuilder({ remotePatterns: patterns, limits });
    expect(offeredBy(plugin, SITE_RENDER_OPTIONS_SERVICE.service)).toEqual({
      remotePatterns: patterns,
      limits,
    });
  });

  it("are offered without the ones the site left unset, so routes keep their own defaults", () => {
    expect(
      offeredBy(pageBuilder(), SITE_RENDER_OPTIONS_SERVICE.service)
    ).toEqual({});
    expect(
      offeredBy(pageBuilder({ limits }), SITE_RENDER_OPTIONS_SERVICE.service)
    ).toEqual({ limits });
  });

  it("include an empty host list, which allows no remote host, rather than dropping it", () => {
    const plugin = pageBuilder({ remotePatterns: [] });
    expect(offeredBy(plugin, SITE_RENDER_OPTIONS_SERVICE.service)).toEqual({
      remotePatterns: [],
    });
  });
});

describe("the site style the site's code states", () => {
  it("is offered as the site wrote it, locks included", () => {
    const siteStyle = {
      tokens: { tokens: [], prefix: { value: "--brand-", locked: true } },
    };
    expect(
      offeredBy(pageBuilder({ siteStyle }), SITE_STYLE_CODE_SERVICE)
    ).toEqual({ siteStyle });
  });

  it("is offered as none where the site states none", () => {
    expect(offeredBy(pageBuilder(), SITE_STYLE_CODE_SERVICE)).toEqual({
      siteStyle: undefined,
    });
  });
});
