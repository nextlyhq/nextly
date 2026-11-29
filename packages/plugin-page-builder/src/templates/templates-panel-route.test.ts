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
      { slug: "posts", label: "Blog posts" },
      { slug: "events", label: "Events" },
    ]),
    templates: vi.fn(async () => [
      {
        id: "t1",
        title: "Blog post",
        collection: "posts",
        status: "published",
        address: "/blog",
      },
      {
        id: "t2",
        title: "Event",
        collection: "events",
        status: "draft",
        address: null,
      },
    ]),
    publishedDocuments: vi.fn(async () => new Map([["t1", doc("n1")]])),
    entryCount: vi.fn(async (slug: string) => (slug === "posts" ? 12 : 3)),
    ownDesignCount: vi.fn(async (slug: string) => (slug === "posts" ? 2 : 0)),
    definitions: vi.fn(async () => ({ logo: doc("l") })),
    mayCreateTemplates: vi.fn(async () => true),
    siteDeclaresAddress: vi.fn(async () => false),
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
        published: true,
        document: doc("n1"),
        use: { entries: 10 },
        address: "/blog",
      },
      {
        id: "t2",
        title: "Event",
        collection: "events",
        collectionLabel: "Events",
        published: false,
        document: null,
        use: { entries: 3 },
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

  it("names the collections that have pages: an address in code, the site's own route, or a template", async () => {
    const given = reads({
      declaredAddresses: new Map([["articles", "/articles"]]),
      collections: vi.fn(async () => [
        { slug: "posts", label: "Blog post" },
        { slug: "articles", label: "Article" },
        { slug: "seo-pages", label: "SEO page" },
        { slug: "categories", label: "Category" },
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
      siteDeclaresAddress: vi.fn(async (slug: string) => slug === "seo-pages"),
    });
    const answer = await readTemplatesPanel(given);
    expect(answer.meta.withPages).toEqual([
      { collection: "articles", label: "Article", address: "/articles" },
      { collection: "posts", label: "Blog post", address: null },
      { collection: "seo-pages", label: "SEO page", address: null },
    ]);
    // The site's declaration is asked only where code and templates leave
    // it open.
    expect(given.siteDeclaresAddress).toHaveBeenCalledTimes(2);
    expect(given.siteDeclaresAddress).toHaveBeenCalledWith("seo-pages");
    expect(given.siteDeclaresAddress).toHaveBeenCalledWith("categories");
  });

  it("never counts fewer than no entries", async () => {
    const answer = await readTemplatesPanel(
      reads({ ownDesignCount: vi.fn(async () => 50) })
    );
    expect(answer.items.map(item => item.use.entries)).toEqual([0, 0]);
  });
});
