import { afterEach, describe, expect, it } from "vitest";

import { resolveRoute } from "@admin/lib/routing";

import {
  clearPluginPages,
  isPluginPageAddress,
  matchPluginPage,
  pluginPagePath,
  registerPluginPage,
  registerPluginPages,
} from "./plugin-route-registry";

afterEach(() => clearPluginPages());

describe("plugin route registry", () => {
  it("namespaces a page under /admin/plugins/<slug>/<path> and strips leading slash", () => {
    expect(pluginPagePath("acme-p", "reports")).toBe(
      "/admin/plugins/acme-p/reports"
    );
    expect(pluginPagePath("acme-p", "/reports")).toBe(
      "/admin/plugins/acme-p/reports"
    );
  });

  it("tells a plugin page's address from a plugin's own and from others", () => {
    expect(isPluginPageAddress("/admin/plugins/acme-p/reports")).toBe(true);
    expect(isPluginPageAddress("/admin/plugins/acme-p/reports/q3")).toBe(true);
    // A plugin's detail address is a core route, never a plugin page.
    expect(isPluginPageAddress("/admin/plugins/acme-p")).toBe(false);
    expect(isPluginPageAddress("/admin/plugins/acme-p/")).toBe(false);
    expect(isPluginPageAddress("/admin/plugins")).toBe(false);
    expect(isPluginPageAddress("/admin/collections/posts")).toBe(false);
  });

  it("matches a registered plugin page exactly", () => {
    registerPluginPage({
      slug: "acme-p",
      path: "reports",
      component: "@acme/p/admin#Reports",
      requiredPermission: "read-reports",
    });
    expect(matchPluginPage("/admin/plugins/acme-p/reports")).toMatchObject({
      component: "@acme/p/admin#Reports",
      requiredPermission: "read-reports",
    });
    expect(matchPluginPage("/admin/plugins/acme-p/other")).toBeUndefined();
  });

  it("hands a page's list of permissions to its route whole", () => {
    registerPluginPages("acme-p", [
      {
        path: "settings",
        component: "@acme/p/admin#Settings",
        requiredPermission: ["manage-site", "update-style"],
      },
    ]);
    // Whatever its address asks of the page: the query never loosens it.
    for (const search of ["", "?tab=fonts"]) {
      expect(
        resolveRoute("/admin/plugins/acme-p/settings", search)
          .requiredPermission
      ).toEqual(["manage-site", "update-style"]);
    }
  });

  it("resolveRoute returns the plugin page with RBAC + pluginComponentPath", () => {
    registerPluginPages("acme-p", [
      {
        path: "reports",
        component: "@acme/p/admin#Reports",
        requiredPermission: "read-reports",
      },
    ]);
    const r = resolveRoute("/admin/plugins/acme-p/reports", "");
    expect(r.routeType).toBe("private");
    expect(r.requiredPermission).toBe("read-reports");
    expect(r.pluginComponentPath).toBe("@acme/p/admin#Reports");
  });

  it("resolveRoute does not treat an unregistered plugin path as a plugin page", () => {
    const r = resolveRoute("/admin/plugins/acme-p/missing", "");
    expect(r.pluginComponentPath).toBeUndefined();
  });
});
