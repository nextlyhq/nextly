/**
 * Settings › Plugin emails resolves to its page, owners only, and every
 * destination the Settings panel offers to owners alone leads to a route
 * that opens for owners alone: the link and the page cannot disagree about
 * who may reach it.
 *
 * @module pages/__tests__/plugin-emails-route.test
 */
import { describe, expect, it } from "vitest";

import { SETTINGS_NAV } from "@admin/components/layout/sidebar/lib/settings-nav";
import { ROUTES } from "@admin/constants/routes";
import { resolveRoute } from "@admin/lib/routing";

import { routeConfig } from "../registry";

describe("the plugin emails route", () => {
  it("resolves to its page, for owners alone, and names no grant that would let another reader in", () => {
    const resolved = resolveRoute(ROUTES.SETTINGS_PLUGIN_EMAILS, "");
    expect(resolved.Component).toBe(
      routeConfig[ROUTES.SETTINGS_PLUGIN_EMAILS].component
    );
    expect(resolved.routeType).toBe("private");
    expect(resolved.superAdminOnly).toBe(true);
    // No grant beside it: an owner holds every grant, and a grant named here
    // would read as one that lets another reader in.
    expect(resolved.requiredPermission).toBeUndefined();
  });

  it("is what every owners-only Settings destination leads to, and only those", () => {
    const items = SETTINGS_NAV.flatMap(group => group.items);
    const ownersOnly = items.filter(item => item.gate.kind === "superAdmin");
    // Population first: an empty list would satisfy the agreement below.
    expect(ownersOnly.map(item => item.href)).toEqual([
      ROUTES.SETTINGS_PLUGIN_EMAILS,
    ]);
    for (const item of items) {
      expect(
        resolveRoute(item.href, "").superAdminOnly === true,
        `${item.id}: its link and its route disagree about owners`
      ).toBe(item.gate.kind === "superAdmin");
    }
  });
});
