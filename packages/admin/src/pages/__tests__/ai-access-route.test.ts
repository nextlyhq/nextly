/**
 * Settings › AI › Access resolves to its page for every signed-in reader, as
 * its link is offered to every one, while the other addresses under
 * `/admin/settings/ai/` stay the AI plugins': one nothing answers still says
 * which plugin it needs.
 *
 * @module pages/__tests__/ai-access-route.test
 */
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { resolveActiveSection } from "@admin/components/layout/sidebar/lib/resolve-section";
import { SETTINGS_NAV } from "@admin/components/layout/sidebar/lib/settings-nav";
import { ROUTES } from "@admin/constants/routes";
import { usePluginPageRegistration } from "@admin/hooks/usePluginPageRegistration";
import { resolveScreenName } from "@admin/lib/navigation/screen-names";
import {
  clearPluginPages,
  setPluginPagesKnown,
} from "@admin/lib/plugins/plugin-route-registry";
import { resolveRoute } from "@admin/lib/routing";
import type { PluginMetadata } from "@admin/types/branding";

import { routeConfig } from "../registry";

const ACCESS = ROUTES.SETTINGS_AI_ACCESS;

/** A plugin hosting `path` in the AI group, by the component it names. */
const hosting = (path: string): PluginMetadata => ({
  name: "@acme/ai",
  collections: [],
  settingsGroups: [{ id: "ai", label: "AI" }],
  settingsPages: [
    { group: "ai", path, label: path, component: `@acme/ai/admin#${path}` },
  ],
});

const screenAt = (pathname: string) =>
  resolveScreenName(resolveRoute(pathname, "").screenName, { pathname });

afterEach(() => {
  clearPluginPages();
  setPluginPagesKnown(false);
});

describe("the AI access route", () => {
  it("resolves to its page, in Settings, for any signed-in reader, named as its heading is", () => {
    const resolved = resolveRoute(ACCESS, "");
    expect(resolved).toMatchObject({
      Component: routeConfig[ACCESS].component,
      routeType: "private",
    });
    expect(
      resolveActiveSection({
        pathname: ACCESS,
        collections: undefined,
        getCollectionPlacement: () => undefined,
        standalonePlugins: [],
        showBuilder: false,
      })
    ).toBe("settings");
    expect(resolved.requiredPermission).toBeUndefined();
    expect(resolved.superAdminOnly).toBeUndefined();
    expect(screenAt(ACCESS)).toBe("AI access");
  });

  it("is what the one core link open to everyone leads to", () => {
    const open = SETTINGS_NAV.flatMap(group => group.items).filter(
      item => item.gate.kind === "signedIn"
    );
    expect(open.map(item => item.href)).toEqual([ACCESS]);
  });

  it("keeps its address from a plugin, which still hosts its other pages in the group", () => {
    renderHook(() =>
      usePluginPageRegistration([hosting("access"), hosting("models")], true)
    );
    expect(resolveRoute(ACCESS, "").pluginComponentPath).toBeUndefined();
    expect(
      resolveRoute("/admin/settings/ai/models", "").pluginComponentPath
    ).toBe("@acme/ai/admin#models");
  });

  it("leaves another address in the group to say the plugin it needs isn't installed", () => {
    renderHook(() => usePluginPageRegistration([], true));
    expect(screenAt("/admin/settings/ai/models")).toBe("Plugin Not Installed");
  });
});
