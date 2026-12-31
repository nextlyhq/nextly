/**
 * The SEO plugin's archive hook, read as core reads it.
 *
 * Every table the plugin keeps must be in exactly one place: archived
 * through the hook, or declared derived. A table in neither is listed as not
 * included wherever an archive says what it holds, and one in both is
 * refused. Every column of an archived table must carry a label: core keeps
 * an unlabelled one out of every archive, with a warning, so a column added
 * to a table and not labelled here would quietly stop travelling.
 */
import { describe, expect, it } from "vitest";

import { seoPlugin } from "../../plugin";
import { PROBLEMS_SLUG } from "../../problems/store";
import { SEO_TABLES } from "../../schema/tables";

function archive() {
  const declared = seoPlugin({ collections: ["posts"] }).contributes?.archive;
  if (declared === undefined) throw new Error("the SEO plugin has no hook");
  return declared;
}

describe("the SEO plugin's archive hook", () => {
  it("puts every table the plugin keeps in exactly one place", () => {
    const declared = archive();
    const archived = Object.keys(declared.tables ?? {});
    const derived = declared.derived?.tables ?? [];
    for (const table of SEO_TABLES) {
      const places = [
        archived.includes(table.name),
        derived.includes(table.name),
      ].filter(Boolean);
      expect(places, table.name).toHaveLength(1);
    }
    // And names no table the plugin does not keep.
    expect([...archived, ...derived].sort()).toEqual(
      SEO_TABLES.map(table => table.name).sort()
    );
  });

  it("labels every column of each table it archives, and no other", () => {
    const declared = archive();
    for (const [name, table] of Object.entries(declared.tables ?? {})) {
      const definition = SEO_TABLES.find(each => each.name === name);
      expect(Object.keys(table.labels).sort(), name).toEqual(
        (definition?.columns ?? []).map(column => column.key).sort()
      );
    }
  });

  it("carries only the content dates, keeps the site's working state home, and rebuilds the record and the problem list", () => {
    const declared = archive();
    const leaving = Object.fromEntries(
      Object.entries(declared.tables ?? {}).map(([name, table]) => [
        name,
        Object.entries(table.labels)
          .filter(([, label]) => label !== "runtime")
          .map(([column, label]) => `${column}:${label}`)
          .sort(),
      ])
    );
    expect(leaving).toEqual({
      content_dates: [
        "changedAt:content",
        "fingerprint:content",
        "holderCollection:content",
        "holderId:content",
        "locale:content",
      ],
      not_found: [],
      notes: [],
      code_addresses: [],
    });
    expect(declared.derived).toEqual({
      tables: ["addresses"],
      collections: [PROBLEMS_SLUG],
    });
    expect(typeof declared.rebuild).toBe("function");
  });

  it("labels every collection it contributes that holds more than content, and its settings", () => {
    const declared = archive();
    const contributed = (
      seoPlugin({ collections: ["posts"] }).contributes?.collections ?? []
    ).map(collection => collection.slug);
    // Each of its collections is derived, labelled, or content as a whole:
    // the redirects and pages built in code are content but for the
    // fields named.
    expect(
      Object.fromEntries(
        contributed.map(slug => [
          slug,
          declared.derived?.collections?.includes(slug)
            ? "derived"
            : (declared.collections?.[slug]?.label ?? "unlabelled"),
        ])
      )
    ).toEqual({
      nx_seo_addresses: "runtime",
      nx_seo_redirects: "content",
      nx_seo_not_found: "runtime",
      nx_seo_problems: "derived",
      nx_seo_code_pages: "content",
      nx_seo_route_values: "runtime",
    });
    expect(declared.collections?.nx_seo_redirects?.fields).toEqual({
      hits: "runtime",
      lastHit: "runtime",
      addedBy: "personal",
    });
    expect(declared.singles?.["seo-settings"]?.siteSpecific).toEqual([
      "productionAddresses",
      "verificationCodes",
    ]);
    // Only the checklist's choice travels in an export.
    expect(
      Object.entries(declared.settings ?? {})
        .filter(([, label]) => label === "settings")
        .map(([key]) => key)
    ).toEqual(["checklistHidden"]);
  });
});
