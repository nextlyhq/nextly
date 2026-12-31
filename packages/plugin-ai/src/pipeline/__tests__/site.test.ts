/**
 * The site's one read of content: through the reader core hands the run,
 * judged as the run's caller (their key's scope and their claims included),
 * never through the plugin's own services. An entry is read with its
 * relationships as ids (depth 0); a Single through the reader's own read of
 * Singles. A run with no reader reads nothing.
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";
import type { AIRunContentReader, AIRunDocument } from "nextly/ai-contract";
import { describe, expect, it } from "vitest";

import { siteOf } from "../site";
import type { PipelineRun } from "../types";

import { altTextTask, rejection, requestFor } from "./fixtures";

/** A plugin context whose own content services fail the case if used. */
function contextOf(): PluginContext {
  const forbidden = () =>
    Promise.reject(new Error("read through the plugin's own services"));
  return {
    db: { table: () => ({}) },
    services: {
      collections: { listEntries: forbidden, findEntryById: forbidden },
      users: { findById: forbidden },
    },
  } as unknown as PluginContext;
}

/** A reader that keeps each read it is asked for and answers `answer`. */
function readerAnswering(answer: AIRunDocument) {
  const asked: unknown[][] = [];
  const reader: AIRunContentReader = {
    listEntries: (...args) => {
      asked.push(["listEntries", ...args]);
      return Promise.resolve({
        data: [answer],
        meta: { total: 1, limit: 1, offset: 0, hasMore: false },
      } as unknown as Awaited<ReturnType<AIRunContentReader["listEntries"]>>);
    },
    findEntryById: (...args) => {
      asked.push(["findEntryById", ...args]);
      return Promise.resolve(answer);
    },
    count: (...args) => {
      asked.push(["count", ...args]);
      return Promise.resolve(1);
    },
    findSingle: (...args) => {
      asked.push(["findSingle", ...args]);
      return Promise.resolve(answer);
    },
  };
  return { reader, asked };
}

describe("the site's read of a run's target", () => {
  it("reads an entry through the run's reader, its relationships as ids", async () => {
    const { reader, asked } = readerAnswering({ id: "p1", title: "Spring" });
    const entry = await siteOf(contextOf()).readTarget(
      { ...requestFor(altTextTask()), content: reader },
      "posts",
      "p1"
    );
    expect(entry).toEqual({ id: "p1", title: "Spring" });
    expect(asked).toEqual([
      [
        "listEntries",
        "posts",
        {
          where: { id: { equals: "p1" } },
          depth: 0,
          pagination: { limit: 1 },
        },
      ],
    ]);
  });

  it("reads a Single through the reader's own read of Singles, its relationships as ids", async () => {
    const { reader, asked } = readerAnswering({ id: "s1", motto: "Ride on" });
    const single = await siteOf(contextOf()).readTarget(
      { ...requestFor(altTextTask()), content: reader },
      "site-settings",
      undefined
    );
    expect(single).toEqual({ id: "s1", motto: "Ride on" });
    // Depth 0: its relationships go as ids, as an entry's do.
    expect(asked).toEqual([["findSingle", "site-settings", { depth: 0 }]]);
  });

  it("reads nothing for a run with no reader", async () => {
    const { content: _reader, ...unread } = requestFor(altTextTask());
    expect(
      await rejection(siteOf(contextOf()).readTarget(unread, "posts", "p1"))
    ).toMatchObject({ code: "AI_RUN_HAS_NO_READER" });
  });
});

describe("the activity line of a run's draft", () => {
  it.each([
    ["AI (alt-text, small)", null],
    ["Docs Agent, using the site's AI", { id: "agent-1", name: "Docs Agent" }],
  ])("is the person's, and says it was made by %s", async (madeBy, agent) => {
    const written: unknown[] = [];
    const ctx = {
      ...contextOf(),
      audit: {
        write: (line: unknown) => {
          written.push(line);
          return Promise.resolve();
        },
      },
    } as unknown as PluginContext;
    const task = altTextTask({ resultGoesTo: "draft" });
    const run = {
      task,
      request: {
        ...requestFor(task),
        agent,
        target: { collection: "posts", id: "p1", field: "title" },
        draft: { entry: { id: "p1", title: "A private title" } },
      },
    } as unknown as PipelineRun;
    await siteOf(ctx).draftSaved(run, { provider: "stub", model: "small" });
    expect(written).toEqual([
      {
        kind: "nextlyhq-plugin-ai.draft-saved",
        actorUserId: "person-1",
        metadata: {
          madeBy,
          task: "@test/media/alt-text",
          collection: "posts",
          entryId: "p1",
          field: "title",
        },
      },
    ]);
  });
});

/** A plugin context whose registries answer as given. */
function registryOf(registry: {
  collections?: Record<string, unknown>;
  collectionError?: Error;
  singles?: { slug: string; fields: unknown[] }[];
  fieldGroups?: unknown[];
}): PluginContext {
  return {
    db: { table: () => ({}) },
    config: { fieldGroups: registry.fieldGroups ?? [] },
    services: {
      collections: {
        getCollection: (slug: string) => {
          if (registry.collectionError !== undefined) {
            return Promise.reject(registry.collectionError);
          }
          const found = registry.collections?.[slug];
          return found === undefined
            ? Promise.reject(NextlyError.notFound())
            : Promise.resolve(found);
        },
      },
      singles: {
        list: (options?: { slugAllowlist?: string[] }) => {
          const data = (registry.singles ?? []).filter(single =>
            (options?.slugAllowlist ?? []).includes(single.slug)
          );
          return Promise.resolve({ data, total: data.length });
        },
      },
    },
  } as unknown as PluginContext;
}

describe("what the site's registries say of a slug", () => {
  it("holds back a collection's password and email fields by type, at any depth, and judges a component by its declared fields", async () => {
    const facts = await siteOf(
      registryOf({
        collections: {
          posts: {
            source: "code",
            fields: [
              { name: "title", type: "text" },
              { name: "pin", type: "password" },
              { name: "replyTo", type: "email" },
              {
                name: "contact",
                type: "group",
                fields: [{ name: "backup", type: "email" }],
              },
              {
                name: "links",
                type: "repeater",
                fields: [{ name: "doorCode", type: "password" }],
              },
              { name: "hero", type: "component", component: "hero" },
              {
                name: "gallery",
                type: "component",
                components: ["made-in-the-admin"],
              },
            ],
          },
        },
        fieldGroups: [
          {
            slug: "hero",
            fields: [
              { name: "heading", type: "text" },
              { name: "unlock", type: "password" },
            ],
          },
        ],
      })
    ).collectionFacts("posts");
    expect(facts.kind).toBe("collection");
    expect([...facts.heldBackPaths].sort()).toEqual(
      [
        "pin",
        "replyTo",
        "contact.backup",
        "links.doorCode",
        "hero.unlock",
        // A component whose fields can't be read here is held back whole.
        "gallery",
      ].sort()
    );
  });

  it("reads a component field's references under every key storage has used, as core resolves them", async () => {
    const facts = await siteOf(
      registryOf({
        collections: {
          posts: {
            source: "code",
            fields: [
              // The migrated spellings, and the retired one old rows carry.
              { name: "hero", type: "fieldGroup", fieldGroup: "hero" },
              { name: "cards", type: "fieldGroup", fieldGroups: ["card"] },
              { name: "legacy", type: "component", componentSlug: "hero" },
            ],
          },
        },
        fieldGroups: [
          {
            slug: "hero",
            fields: [
              { name: "heading", type: "text" },
              { name: "unlock", type: "password" },
            ],
          },
          {
            slug: "card",
            fields: [
              { name: "caption", type: "text" },
              { name: "owner", type: "email" },
            ],
          },
        ],
      })
    ).collectionFacts("posts");
    // Only the held-back fields inside each, never the whole field.
    expect([...facts.heldBackPaths].sort()).toEqual(
      ["hero.unlock", "cards.owner", "legacy.unlock"].sort()
    );
  });

  it("reads the fields of an unnamed layout group as its parent's, as core stores them", async () => {
    const facts = await siteOf(
      registryOf({
        collections: {
          posts: {
            source: "code",
            fields: [
              { name: "title", type: "text" },
              {
                // Presentational only: no name, so its fields sit beside
                // `title` in the stored entry.
                type: "row",
                fields: [
                  { name: "doorCode", type: "password" },
                  { name: "subtitle", type: "text" },
                ],
              },
            ],
          },
        },
      })
    ).collectionFacts("posts");
    expect([...facts.heldBackPaths]).toEqual(["doorCode"]);
    expect([...(facts.fieldNames ?? [])].sort()).toEqual(
      // Names are kept lowercased, as the never-send list matches them.
      ["doorcode", "subtitle", "title"].sort()
    );
  });

  it("answers a Single from the Singles registry, its password fields held back by type", async () => {
    const facts = await siteOf(
      registryOf({
        singles: [
          {
            slug: "site-settings",
            fields: [
              { name: "motto", type: "text" },
              { name: "doorCode", type: "password" },
            ],
          },
        ],
      })
    ).collectionFacts("site-settings");
    expect(facts.kind).toBe("single");
    expect([...(facts.fieldNames ?? [])].sort()).toEqual(["doorcode", "motto"]);
    expect([...facts.heldBackPaths]).toEqual(["doorCode"]);
  });

  it("answers a slug neither registry has as nothing the site has", async () => {
    const facts = await siteOf(registryOf({})).collectionFacts("nowhere");
    expect(facts.kind).toBe("none");
  });

  it("refuses when a registry fails some other way", async () => {
    const failed = new Error("the registry can't be read");
    expect(
      await rejection(
        siteOf(registryOf({ collectionError: failed })).collectionFacts("posts")
      )
    ).toBe(failed);
  });
});
