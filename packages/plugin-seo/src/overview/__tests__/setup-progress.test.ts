/**
 * How far along SEO's setup is, as the Plugins screen reads it: the plugin
 * names its Overview as the page that holds its setup and a route of its own
 * that reports `{ done, total }`. The route is driven here as a request would
 * reach it, beside the checklist route, so its count is shown to be the
 * checklist's own items, hidden or not.
 */
import type { PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({
  connections: {} as Record<string, unknown>,
}));

// What the checklist reads from storage, replaced; everything else as it is.
vi.mock("../../connections/store", async importOriginal => ({
  ...(await importOriginal<object>()),
  readConnections: async () => stored.connections,
}));

vi.mock("../../redirects/proxy-seen", async importOriginal => ({
  ...(await importOriginal<object>()),
  readProxyStatus: async () => ({ state: "not-wired", lastSeen: null }),
}));

import { MANAGE_SEO_PERMISSION } from "../../permissions";
import { seoPlugin } from "../../plugin";
import { checklistRoutes, type ChecklistSetup } from "../checklist";
import {
  CHECKLIST_ROUTE_PATH,
  OVERVIEW_PAGE_HREF,
  SETUP_PROGRESS_ROUTE_PATH,
  type ChecklistBody,
} from "../contract";

/**
 * A site with its name, addresses and title patterns set, an import applied,
 * and nothing else: site, patterns and import done; share image, brand,
 * Search Console and the Proxy not yet.
 */
const SETUP: ChecklistSetup = {
  types: ["posts"],
  readRules: async () => ({
    siteName: "Acme",
    productionAddresses: ["https://acme.example"],
    patterns: { posts: { title: "{Title}" } },
  }),
  readBrand: async () => ({}),
  readSetupWaiting: async () => false,
  importSetup: {} as ChecklistSetup["importSetup"],
};

/** A signed-in caller who holds site-wide SEO, or one who does not. */
function context(manages = true): PluginRouteContext {
  return {
    user: { id: "u1" },
    caller: { can: async () => manages },
  } as unknown as PluginRouteContext;
}

/** What one of the checklist's routes answers, as a request reaches it. */
async function answer<T>(path: string, ctx = context()): Promise<T> {
  const route = checklistRoutes(SETUP).find(
    declared => declared.method === "GET" && declared.path === path
  );
  if (route === undefined) throw new Error(`no GET ${path}`);
  const response = await route.handler(new Request(`http://x${path}`), ctx);
  return (await response.json()) as T;
}

beforeEach(() => {
  stored.connections = { importedAt: "2026-12-01T00:00:00.000Z" };
});

describe("SEO's setup progress route", () => {
  it("counts the items the checklist route lists, and those done", async () => {
    const checklist = await answer<ChecklistBody>(CHECKLIST_ROUTE_PATH);
    expect(
      await answer<{ done: number; total: number }>(SETUP_PROGRESS_ROUTE_PATH)
    ).toEqual({
      done: checklist.items.filter(item => item.done).length,
      total: checklist.items.length,
    });
    // The fixture's own numbers, so the agreement above is not two empty lists.
    expect(checklist.items.length).toBe(7);
    expect(checklist.items.filter(item => item.done).length).toBe(3);
  });

  it("still counts the items when someone hid the checklist", async () => {
    stored.connections = { ...stored.connections, checklistHidden: true };
    expect(await answer(SETUP_PROGRESS_ROUTE_PATH)).toEqual({
      done: 3,
      total: 7,
    });
  });

  it("answers only a caller who holds site-wide SEO", async () => {
    await expect(
      answer(SETUP_PROGRESS_ROUTE_PATH, context(false))
    ).rejects.toThrow();
  });

  it("is the route the plugin names, with its Overview as the setup page", () => {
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
