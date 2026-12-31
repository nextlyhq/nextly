/**
 * The libraries' admin lists: which columns each shows until the reader
 * chooses in Columns, and what the Sections list says under its title.
 *
 * Slug is a developer's word and every row's own id, so no library list shows
 * it by default; it stays in Columns. A list's default columns are the
 * collection's `admin.defaultColumns`, which the admin follows, Slug
 * included.
 */
import { describe, expect, it } from "vitest";

import { componentsCollection } from "./components";
import { patternsCollection } from "./patterns";
import { templatesCollection } from "./templates";

const defaultsOf = (collection: { admin?: unknown }): readonly string[] => {
  const admin = collection.admin as { defaultColumns?: string[] } | undefined;
  return admin?.defaultColumns ?? [];
};

describe("the libraries' lists by default", () => {
  it("name their default columns, with the title, and without Slug", () => {
    for (const collection of [
      componentsCollection(),
      patternsCollection(),
      templatesCollection(),
    ]) {
      const defaults = defaultsOf(collection);
      expect(defaults, collection.slug).toContain("title");
      expect(defaults, collection.slug).not.toContain("slug");
    }
  });

  it("keep the Components and Sections lists' other columns", () => {
    expect(defaultsOf(componentsCollection())).toEqual([
      "title",
      "description",
      "category",
    ]);
    expect(defaultsOf(patternsCollection())).toEqual([
      "title",
      "description",
      "category",
    ]);
  });
});

describe("the Sections list", () => {
  it("says a section is copied into pages, so editing it changes none already using it", () => {
    expect(patternsCollection().description).toBe(
      "Sections are copied into pages; editing one here doesn't change pages that already use it."
    );
  });
});
