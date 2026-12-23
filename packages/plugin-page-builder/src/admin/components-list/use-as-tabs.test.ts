/**
 * The Components list's tabs: All, Headers, Footers and Other, each a filter
 * on the component's "Use as", kept in the list's own `where` so the list and
 * the count beside each tab ask the same question.
 */
import { describe, expect, it } from "vitest";

import {
  COMPONENT_TABS,
  componentTabHref,
  componentTabLabel,
  componentTabOf,
  componentTabWhere,
} from "./use-as-tabs";

describe("the Components list's tabs", () => {
  it("are All, Headers, Footers and Other, in that order", () => {
    expect(COMPONENT_TABS.map(componentTabLabel)).toEqual([
      "All",
      "Headers",
      "Footers",
      "Other",
    ]);
  });

  it("filter by Use as: All by nothing, Headers and Footers by their value", () => {
    expect(componentTabWhere("all")).toBeUndefined();
    expect(componentTabWhere("headers")).toEqual({
      area: { equals: "header" },
    });
    expect(componentTabWhere("footers")).toEqual({
      area: { equals: "footer" },
    });
  });

  it("put every component used anywhere in Other: empty, never set, or any other value", () => {
    expect(componentTabWhere("other")).toEqual({
      or: [
        { area: { exists: false } },
        { area: { not_in: ["header", "footer"] } },
      ],
    });
  });

  it("read the open tab from the list's where", () => {
    expect(componentTabOf(null)).toBe("all");
    expect(componentTabOf("")).toBe("all");
    for (const tab of COMPONENT_TABS) {
      const where = componentTabWhere(tab);
      if (where === undefined) continue;
      expect(componentTabOf(JSON.stringify(where))).toBe(tab);
    }
  });

  it("open no tab for a where of anyone else's, or one that is not JSON", () => {
    expect(componentTabOf(JSON.stringify({ title: { equals: "Hero" } }))).toBe(
      undefined
    );
    expect(componentTabOf("{not json")).toBe(undefined);
  });

  it("lead to the same list with the tab's where, keeping its other parameters", () => {
    const here = "/admin/collections/components?sort=-updatedAt";
    expect(componentTabHref(here, "all")).toBe(
      "/admin/collections/components?sort=-updatedAt"
    );
    const headers = new URL(
      componentTabHref(here, "headers"),
      "http://localhost"
    );
    expect(headers.pathname).toBe("/admin/collections/components");
    expect(headers.searchParams.get("sort")).toBe("-updatedAt");
    expect(JSON.parse(headers.searchParams.get("where") ?? "null")).toEqual({
      area: { equals: "header" },
    });
  });

  it("leave All with no where at all", () => {
    const headers = componentTabHref(
      "/admin/collections/components",
      "headers"
    );
    expect(componentTabHref(headers, "all")).toBe(
      "/admin/collections/components"
    );
  });
});
