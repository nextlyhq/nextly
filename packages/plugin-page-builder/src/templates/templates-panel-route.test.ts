/**
 * The Pages panel's templates read: each collection template the caller may
 * see, of a collection they may read, with its collection's name, its
 * published document for its picture, and the entries it draws: the
 * collection's entries less those with a design of their own.
 */
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import { describe, expect, it, vi } from "vitest";

import {
  readTemplatesPanel,
  type TemplatesPanelReads,
} from "./templates-panel-route";

const doc = (id: string): BlockDocument =>
  ({
    formatVersion: 1,
    kind: "template",
    nodes: [{ id, type: "core/heading", version: 1, props: {} }],
  }) as unknown as BlockDocument;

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
      {
        slug: "events",
        label: "Events",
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
        title: "Event",
        collection: "events",
        status: "draft",
        address: null,
        alternate: false,
      },
    ]),
    publishedDocuments: vi.fn(async () => new Map([["t1", doc("n1")]])),
    entryCount: vi.fn(async (slug: string) => (slug === "posts" ? 12 : 3)),
    ownDesignCount: vi.fn(async (slug: string) => (slug === "posts" ? 2 : 0)),
    pickCounts: vi.fn(async () => new Map<string, number>()),
    definitions: vi.fn(async () => ({ logo: doc("l") })),
    mayCreateTemplates: vi.fn(async () => true),
    typesWithoutAddress: vi.fn(async () => []),
    ...over,
  };
}

describe("the Pages panel's templates read", () => {
  it("lists each template with its collection's name, its published document and the entries it draws", async () => {
    const answer = await readTemplatesPanel(reads());
    expect(answer.items).toEqual([
      {
        id: "t1",
        title: "Blog post",
        collection: "posts",
        collectionLabel: "Blog posts",
        alternate: false,
        published: true,
        document: doc("n1"),
        use: { entries: 10, total: 12, own: 2, picked: 0 },
        address: "/blog",
      },
      {
        id: "t2",
        title: "Event",
        collection: "events",
        collectionLabel: "Events",
        alternate: false,
        published: false,
        document: null,
        use: { entries: 3, total: 3, own: 0, picked: 0 },
        address: null,
      },
    ]);
    expect(answer.meta).toEqual({
      templatesCollection: "templates",
      canCreateTemplates: true,
      definitions: { logo: doc("l") },
      withPages: [
        { collection: "posts", label: "Blog posts", address: "/blog" },
        { collection: "events", label: "Events", address: null },
      ],
    });
  });

  it("lists a collection's alternates after its default by name, each used by the entries that picked it, and the default by the rest", async () => {
    const pickCounts = vi.fn(
      async (_ids: readonly string[]) =>
        new Map([
          ["a1", 3],
          ["a2", 1],
        ])
    );
    const given = reads({
      templates: vi.fn(async () => [
        {
          id: "a2",
          title: "Jobs · Internship",
          collection: "posts",
          status: "draft",
          address: null,
          alternate: true,
        },
        {
          id: "a1",
          title: "Jobs · Featured",
          collection: "posts",
          status: "published",
          address: null,
          alternate: true,
        },
        {
          id: "t1",
          title: "Jobs",
          collection: "posts",
          status: "published",
          address: "/jobs",
          alternate: false,
        },
      ]),
      pickCounts,
    });
    const answer = await readTemplatesPanel(given);
    expect(
      answer.items.map(item => [item.id, item.alternate, item.use])
    ).toEqual([
      // 12 entries, 2 with their own design, 3 that picked the published
      // alternate; the draft alternate's pick still draws the default.
      ["t1", false, { entries: 7, total: 12, own: 2, picked: 3 }],
      ["a1", true, { entries: 3, total: 12, own: 0, picked: 0 }],
      ["a2", true, { entries: 1, total: 12, own: 0, picked: 0 }],
    ]);
    // Every alternate's picks in one read, not a read per alternate.
    expect(pickCounts).toHaveBeenCalledTimes(1);
    expect([...(pickCounts.mock.calls[0]?.[0] ?? [])].sort()).toEqual([
      "a1",
      "a2",
    ]);
    // The collection-wide counts are read once per collection, however many
    // templates it has.
    expect(given.entryCount).toHaveBeenCalledTimes(1);
    expect(given.ownDesignCount).toHaveBeenCalledTimes(1);
    // The address is the default's: an alternate stores none.
    expect(answer.meta.withPages).toContainEqual({
      collection: "posts",
      label: "Blog posts",
      address: "/jobs",
    });
  });

  it("serves an alternate at the address its collection's default stores", async () => {
    const answer = await readTemplatesPanel(
      reads({
        templates: vi.fn(async () => [
          {
            id: "a1",
            title: "Jobs · Featured",
            collection: "posts",
            status: "published",
            address: null,
            alternate: true,
          },
          {
            id: "t1",
            title: "Jobs",
            collection: "posts",
            status: "published",
            address: "/jobs",
            alternate: false,
          },
        ]),
      })
    );
    expect(answer.items.map(item => [item.id, item.address])).toEqual([
      ["t1", "/jobs"],
      ["a1", "/jobs"],
    ]);
  });

  it("asks only for templates of the collections the caller may read, and only published documents", async () => {
    const given = reads();
    await readTemplatesPanel(given);
    expect(given.templates).toHaveBeenCalledWith(["posts", "events"]);
    expect(given.publishedDocuments).toHaveBeenCalledWith(["t1"]);
    expect(given.definitions).toHaveBeenCalledWith([doc("n1")]);
  });

  it("reads nothing more when no collection may have a template the caller can see", async () => {
    const given = reads({ collections: vi.fn(async () => []) });
    const answer = await readTemplatesPanel(given);
    expect(answer.items).toEqual([]);
    expect(given.templates).not.toHaveBeenCalled();
  });

  it("answers each template's address from the one templates read: code first, then the stored one", async () => {
    const given = reads({
      declaredAddresses: new Map([["events", "/events"]]),
    });
    const answer = await readTemplatesPanel(given);
    expect(answer.items.map(item => [item.collection, item.address])).toEqual([
      ["posts", "/blog"],
      ["events", "/events"],
    ]);
    // No read beyond the templates read the panel already makes.
    expect(given.templates).toHaveBeenCalledTimes(1);
  });

  it("names the collections a template could draw that have pages: an address in code, the site's own route, or a template", async () => {
    const given = reads({
      declaredAddresses: new Map([["articles", "/articles"]]),
      collections: vi.fn(async () => [
        {
          slug: "posts",
          label: "Blog post",
          mayHaveTemplate: true,
          siteType: true,
        },
        {
          slug: "articles",
          label: "Article",
          mayHaveTemplate: true,
          siteType: true,
        },
        {
          slug: "seo-pages",
          label: "SEO page",
          mayHaveTemplate: true,
          siteType: true,
        },
        {
          slug: "categories",
          label: "Category",
          mayHaveTemplate: true,
          siteType: true,
        },
        // A plugin's collection: core's list never names it, which says
        // nothing about an address of its own.
        {
          slug: "forms",
          label: "Form",
          mayHaveTemplate: true,
          siteType: false,
        },
        // Shown by the site's own route, but no template could draw it.
        {
          slug: "authors",
          label: "Author",
          mayHaveTemplate: false,
          siteType: true,
        },
      ]),
      templates: vi.fn(async () => [
        {
          id: "t1",
          title: "Blog post",
          collection: "posts",
          status: "draft",
          address: null,
        },
      ]),
      typesWithoutAddress: vi.fn(async () =>
        ["posts", "articles", "categories"].map(slug => ({
          kind: "collection",
          slug,
        }))
      ),
    });
    const answer = await readTemplatesPanel(given);
    expect(answer.meta.withPages).toEqual([
      { collection: "articles", label: "Article", address: "/articles" },
      { collection: "posts", label: "Blog post", address: null },
      { collection: "seo-pages", label: "SEO page", address: null },
    ]);
    // One read of the site's declarations, never one per collection.
    expect(given.typesWithoutAddress).toHaveBeenCalledTimes(1);
  });

  it("reads no site declarations where code and templates decide every collection", async () => {
    const given = reads({
      declaredAddresses: new Map([["events", "/events"]]),
    });
    const answer = await readTemplatesPanel(given);
    expect(answer.meta.withPages.map(entry => entry.collection)).toEqual([
      "posts",
      "events",
    ]);
    expect(given.typesWithoutAddress).not.toHaveBeenCalled();
  });

  it("never counts fewer than no entries", async () => {
    const answer = await readTemplatesPanel(
      reads({ ownDesignCount: vi.fn(async () => 50) })
    );
    expect(answer.items.map(item => item.use.entries)).toEqual([0, 0]);
  });
});
