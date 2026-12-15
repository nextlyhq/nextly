/**
 * The "has pages" rule: an address declared in code (the page builder's, or
 * the collection's own public one), an existing template, or neither; and
 * that the entry's Design card and the Pages panel answer it alike, from the
 * one reading of the site's own addresses.
 */
import { describe, expect, it, vi } from "vitest";

import { collectionHasPages, isSiteType } from "./collection-pages";
import {
  readEntryDesigns,
  type EntryDesignsReads,
} from "./entry-designs-route";
import type { TemplateGuardSetup } from "./template-guard";
import { readTemplatesPanel } from "./templates-panel-route";
import { noPickServices } from "../__tests__/template-pick-services";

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

describe("the Design card and the Pages panel", () => {
  // A collection the site's own route shows, one whose template address is
  // declared in code, and a plugin's collection.
  const records: Record<string, Record<string, unknown>> = {
    stories: { slug: "stories", source: "code", labels: { singular: "Story" } },
    posts: { slug: "posts", source: "code", labels: { singular: "Post" } },
    forms: {
      slug: "forms",
      source: "plugin:@nextlyhq/plugin-form-builder",
      labels: { singular: "Form" },
    },
  };
  for (const record of Object.values(records)) {
    record.fields = [{ name: "slug", type: "text" }];
  }
  const declaredAddresses = new Map([["posts", "/blog"]]);
  // Core lists Posts (its page builder address is not a public one) as a
  // type with no public address; the plugin's Forms is never in its list.
  const typesWithoutAddress = vi.fn(async () => [
    { kind: "collection", slug: "posts" },
  ]);

  async function cardSays(collection: string): Promise<boolean> {
    const guard: TemplateGuardSetup = {
      templatesCollection: "templates",
      ownCollections: () => new Set(["templates", "pages"]),
      readCollection: async slug => records[slug] ?? null,
      holderOf: async () => null,
      templatesOf: async () => [],
      workingDraftTitleOf: async () => null,
      picks: noPickServices(),
      entryExists: async () => true,
      holdEntry: async () => true,
      declaredAddresses,
      addressHolderOf: async () => null,
    };
    const reads: EntryDesignsReads = {
      can: async () => true,
      template: async () => null,
      templates: async () => ({ rows: [], hasNext: false }),
      readableEntries: async () => new Set(),
      picks: async () => new Map(),
      mayPick: async () => false,
      typesWithoutAddress,
      entryAddress: async () => null,
    };
    return (await readEntryDesigns({ collection }, guard, reads)).meta.hasPages;
  }

  it("agree on which collections have pages, from the one reading", async () => {
    const panel = await readTemplatesPanel({
      templatesCollection: "templates",
      declaredAddresses,
      collections: async () =>
        Object.values(records).map(record => ({
          slug: String(record.slug),
          label: String((record.labels as { singular: string }).singular),
          mayHaveTemplate: true,
          siteType: isSiteType(record),
        })),
      templates: async () => [],
      publishedDocuments: async () => new Map(),
      entryCount: async () => 0,
      ownDesignCount: async () => 0,
      mayCreateTemplates: async () => true,
      typesWithoutAddress,
      definitions: async () => ({}),
    });
    const inPanel = new Set(panel.meta.withPages.map(item => item.collection));
    for (const collection of Object.keys(records)) {
      expect([collection, inPanel.has(collection)]).toEqual([
        collection,
        await cardSays(collection),
      ]);
    }
    expect([...inPanel].sort()).toEqual(["posts", "stories"]);
  });
});
