/**
 * The "has pages" rule: an address declared in code (the page builder's, or
 * the collection's own public one), an existing template, or neither.
 */
import { describe, expect, it } from "vitest";

import { collectionHasPages } from "./collection-pages";

const declared = new Map([["posts", "/blog"]]);
const none = { declared, servedBySite: false, templated: false };

describe("collectionHasPages", () => {
  it("is true where the page builder's address is declared in code", () => {
    expect(collectionHasPages("posts", none)).toBe(true);
  });

  it("is true where the collection already has a template", () => {
    expect(collectionHasPages("events", { ...none, templated: true })).toBe(
      true
    );
  });

  it("is true where the site's own route serves the collection", () => {
    expect(
      collectionHasPages("seo-pages", { ...none, servedBySite: true })
    ).toBe(true);
  });

  it("is false with no address in code and no template", () => {
    expect(collectionHasPages("categories", none)).toBe(false);
  });
});
