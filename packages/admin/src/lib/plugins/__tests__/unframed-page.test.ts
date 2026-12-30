/**
 * A plugin's page nobody may frame opens at the address kept for such pages,
 * the one the headers against framing are sent for, and at no other: not at
 * its plugin's usual address, which carries no such headers. Nothing else is
 * served under that address: no page of the admin's own, and no other page of
 * a plugin's.
 */
import { renderHook } from "@testing-library/react";
import { UNFRAMED_PAGES_PREFIX } from "nextly/config";
import { afterEach, describe, expect, it } from "vitest";

import { ROUTES } from "@admin/constants/routes";
import { usePluginPageRegistration } from "@admin/hooks/usePluginPageRegistration";
import { resolveRoute } from "@admin/lib/routing";
import { routeConfig } from "@admin/pages/registry";
import type { PluginMetadata } from "@admin/types/branding";

import { pluginPageAt } from "../plugin-page-access";
import {
  clearPluginPages,
  getRegisteredPluginPages,
  isPluginPageAddress,
  setPluginPagesKnown,
} from "../plugin-route-registry";

const ALLOW = "/admin/alone/acme-connect/allow";

const connect: PluginMetadata = {
  name: "@acme/connect",
  collections: [],
  pages: [
    {
      path: "allow",
      component: "@acme/connect/admin#Allow",
      requiredPermission: "use-connect",
      forbidsFraming: true,
    },
    { path: "apps", component: "@acme/connect/admin#Apps" },
  ],
};

afterEach(() => {
  clearPluginPages();
  setPluginPagesKnown(false);
});

describe("a page nobody may frame", () => {
  it("opens at the kept address, private and guarded, and not at the usual one", () => {
    renderHook(() => usePluginPageRegistration([connect], true));
    expect(resolveRoute(ALLOW, "")).toMatchObject({
      pluginComponentPath: "@acme/connect/admin#Allow",
      requiredPermission: "use-connect",
      routeType: "private",
    });
    expect(
      resolveRoute("/admin/plugins/acme-connect/allow", "").pluginComponentPath
    ).toBeUndefined();
  });

  it("leaves its plugin's other pages where they were, and out of the kept address", () => {
    renderHook(() => usePluginPageRegistration([connect], true));
    expect(getRegisteredPluginPages().map(page => page.fullPath)).toEqual([
      ALLOW,
      "/admin/plugins/acme-connect/apps",
    ]);
    expect(
      resolveRoute("/admin/alone/acme-connect/apps", "").pluginComponentPath
    ).toBeUndefined();
  });

  it("is found by its address, as links and the tab's name look it up", () => {
    expect(pluginPageAt(connect, `${ALLOW}?request=1`)?.path).toBe("allow");
    expect(
      pluginPageAt(connect, "/admin/plugins/acme-connect/allow")
    ).toBeUndefined();
  });

  it("is drawn on its own at that address where it declares that as well", () => {
    const page = { ...connect.pages![0]!, frame: "solo" as const };
    renderHook(() =>
      usePluginPageRegistration([{ ...connect, pages: [page] }], true)
    );
    expect(resolveRoute(ALLOW, "")).toMatchObject({
      pluginComponentPath: "@acme/connect/admin#Allow",
      requiredPermission: "use-connect",
      frame: "solo",
    });
  });

  it("is held, not called missing, while the plugins aren't known yet", () => {
    expect(isPluginPageAddress(ALLOW)).toBe(true);
    expect(isPluginPageAddress("/admin/alone")).toBe(false);
    expect(resolveRoute(ALLOW, "").routeType).toBe("private");
  });
});

describe("the kept address", () => {
  it("holds none of the admin's own pages", () => {
    const own = [...Object.values(ROUTES), ...Object.keys(routeConfig)];
    expect(own.length).toBeGreaterThan(50);
    expect(
      own.filter(route => `${route}/`.startsWith(UNFRAMED_PAGES_PREFIX))
    ).toEqual([]);
  });
});
