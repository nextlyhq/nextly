/**
 * The dashboard keeps off the collections and Singles the configuration declares internal, as it
 * keeps off hidden ones, so a card that picks its page of content types on the server never spends
 * a row on one the admin then leaves out.
 *
 * A plugin's internal collection is a plain object with no `admin` block stored for it, so its
 * registry record alone cannot say it is internal: the configuration does.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const services = vi.hoisted(() => ({
  registered: true,
  config: {
    collections: [{ slug: "posts" }, { slug: "audit-log", internal: true }],
    singles: [{ slug: "home" }, { slug: "plugin-state", internal: true }],
    plugins: [
      {
        contributes: {
          collections: [
            { slug: "forms" },
            { slug: "form-submission-sends", internal: true },
          ],
        },
      },
    ],
  },
}));
vi.mock("../../../di", () => ({
  isServicesRegistered: () => services.registered,
  getService: (name: string) => {
    if (name === "config") return services.config;
    throw new Error(`unexpected getService("${name}") in this test`);
  },
}));

import { keptOffDashboard } from "../kept-off-dashboard";

afterEach(() => {
  services.registered = true;
});

describe("the dashboard keeps off internal content types", () => {
  it.each([
    ["collection", "audit-log"],
    ["collection", "form-submission-sends"],
    ["single", "plugin-state"],
  ] as const)("keeps off the %s %s, declared internal", (kind, slug) => {
    expect(keptOffDashboard(kind, { slug, admin: null })).toBe(true);
  });

  it.each([
    ["collection", "posts"],
    ["collection", "forms"],
    ["single", "home"],
  ] as const)("keeps the %s %s, not declared internal", (kind, slug) => {
    expect(keptOffDashboard(kind, { slug, admin: null })).toBe(false);
  });

  it("judges a Single's slug among the Singles only", () => {
    // `audit-log` is an internal collection; a Single of that slug is not.
    expect(keptOffDashboard("single", { slug: "audit-log" })).toBe(false);
  });

  it("leaves nothing out by it before the services are registered", () => {
    services.registered = false;
    expect(keptOffDashboard("collection", { slug: "audit-log" })).toBe(false);
  });
});
