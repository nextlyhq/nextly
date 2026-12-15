/**
 * How many entries each collection template draws, for the Collection
 * templates list's "Used on" column: the same counts the builder's Pages
 * panel says ("Used by N entries"), from the same reads, and nothing heavier:
 * no template's document, no definitions, no collections with pages.
 */
import { describe, expect, it, vi } from "vitest";

import {
  readTemplateUses,
  type TemplatesPanelReads,
} from "./templates-panel-route";

function reads(over: Partial<TemplatesPanelReads> = {}): TemplatesPanelReads {
  return {
    templatesCollection: "templates",
    declaredAddresses: new Map(),
    collections: vi.fn(async () => [
      {
        slug: "posts",
        label: "Blog posts",
        mayHaveTemplate: true,
        siteType: true,
      },
    ]),
    templates: vi.fn(async () => [
      {
        id: "t1",
        title: "Blog post",
        collection: "posts",
        status: "published",
        address: "/blog",
        alternate: false,
      },
      {
        id: "t2",
        title: "Feature post",
        collection: "posts",
        status: "published",
        address: null,
        alternate: true,
      },
      // A template of a collection the caller may not read is not answered.
      {
        id: "t9",
        title: "Secret",
        collection: "secrets",
        status: "published",
        address: null,
        alternate: false,
      },
    ]),
    publishedDocuments: vi.fn(async () => new Map()),
    entryCount: vi.fn(async () => 12),
    ownDesignCount: vi.fn(async () => 2),
    pickCounts: vi.fn(async () => new Map([["t2", 3]])),
    definitions: vi.fn(async () => ({})),
    mayCreateTemplates: vi.fn(async () => true),
    typesWithoutAddress: vi.fn(async () => []),
    ...over,
  };
}

describe("readTemplateUses", () => {
  it("answers each template with the entries it draws, as the Pages panel counts them", async () => {
    expect(await readTemplateUses(reads())).toEqual({
      // 12 entries, less 2 with their own design, less 3 that picked t2.
      t1: { entries: 7 },
      t2: { entries: 3 },
    });
  });

  it("reads no template's document, definitions or collections with pages", async () => {
    const given = reads();
    await readTemplateUses(given);
    expect(given.publishedDocuments).not.toHaveBeenCalled();
    expect(given.definitions).not.toHaveBeenCalled();
    expect(given.typesWithoutAddress).not.toHaveBeenCalled();
    expect(given.mayCreateTemplates).not.toHaveBeenCalled();
  });

  it("answers nothing where the caller may read no collection", async () => {
    const given = reads({ collections: vi.fn(async () => []) });
    expect(await readTemplateUses(given)).toEqual({});
    expect(given.templates).not.toHaveBeenCalled();
  });
});
