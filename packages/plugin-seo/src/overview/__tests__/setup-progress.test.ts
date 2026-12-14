/**
 * How far along SEO's setup is, as the Plugins screen reads it: the plugin
 * names its Overview as the page that holds its setup and a route of its own
 * that reports `{ done, total }`, counted from the same checklist items the
 * Overview lists.
 */
import { pluginSetupProgress } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { seoPlugin } from "../../plugin";
import { MANAGE_SEO_PERMISSION } from "../../permissions";
import { checklistItems, type ChecklistFacts } from "../checklist";
import { OVERVIEW_PAGE_HREF, SETUP_PROGRESS_ROUTE_PATH } from "../contract";

/** A site with its name, addresses and title patterns set, and nothing else. */
const HALF_DONE: ChecklistFacts = {
  rules: {
    siteName: "Acme",
    productionAddresses: ["https://acme.example"],
    patterns: { posts: { title: "{Title}" } },
  },
  productionAddresses: ["https://acme.example"],
  brand: {},
  types: ["posts"],
  searchConsole: false,
  proxy: false,
  imports: "none",
};

describe("SEO's setup progress", () => {
  it("counts the checklist items that apply and those done", () => {
    // site and patterns done; share image, brand, Search Console and the
    // Proxy not yet; no import, since nothing waits to be brought in.
    expect(pluginSetupProgress(checklistItems(HALF_DONE))).toEqual({
      done: 2,
      total: 6,
    });
  });

  it("names the Overview as its setup page, and a GET route of its own that needs Manage SEO", () => {
    const plugin = seoPlugin({});
    expect(plugin.admin?.setup).toEqual({
      page: OVERVIEW_PAGE_HREF,
      progress: SETUP_PROGRESS_ROUTE_PATH,
    });
    const route = plugin.contributes?.routes?.find(
      declared =>
        declared.method === "GET" && declared.path === SETUP_PROGRESS_ROUTE_PATH
    );
    expect(route?.requiredPermission).toBe(MANAGE_SEO_PERMISSION);
  });
});
