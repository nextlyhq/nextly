/**
 * `create-template`, judged with the instance stubbed: a new template is
 * always a draft; it starts from "article" or "blank", Article where the
 * collection has a title field unless the request says; and an address in
 * the request is the routing permission's to give, asked before anything is
 * read, then judged by the stored-address rules before any write. A dry run
 * answers what the create would do and writes nothing.
 *
 * The write against a real instance, on every dialect, is proved by
 * `__tests__/template-create-start-address.integration.test.ts`.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import type { TemplateActionResult } from "./template-actions-contract";
import {
  runTemplateAction,
  templateActionRequestOf,
  type TemplateActionsContext,
  type TemplateActionsSetup,
} from "./template-actions-route";
import type { TemplateGuardSetup } from "./template-guard";
import { noPickServices } from "../__tests__/template-pick-services";

/** What visitors may read of a collection, as core's field shapes answer. */
const visitorShapes = vi.hoisted(() => ({
  of: async (_ref: { collection: string }): Promise<unknown> => undefined,
}));
vi.mock("nextly/runtime", () => ({
  bindingFieldShapes: (ref: { collection: string }) => visitorShapes.of(ref),
}));

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: async () => ({ findByID: async () => null }),
}));

const POSTS = {
  slug: "posts",
  labels: { singular: "Post", plural: "Posts" },
  fields: [
    { name: "title", type: "text" },
    { name: "slug", type: "text" },
  ],
};

const NOTES = {
  slug: "notes",
  labels: { singular: "Note", plural: "Notes" },
  fields: [
    { name: "body", type: "textarea" },
    { name: "slug", type: "text" },
  ],
};

/** Stories, written in rich text or with blocks, chosen per story. */
const STORIES = {
  slug: "stories",
  labels: { singular: "Story", plural: "Stories" },
  fields: [
    { name: "title", type: "text" },
    { name: "slug", type: "text" },
    { name: "mode", type: "select", options: ["rich", "blocks"] },
    {
      name: "body",
      type: "richText",
      admin: { condition: { field: "mode", equals: "rich" } },
    },
    {
      name: "layout",
      type: "blocks",
      admin: { condition: { field: "mode", equals: "blocks" } },
    },
  ],
};

const TEMPLATE_RIGHTS = ["create-templates"];
const ROUTING = "manage-template-routing";

/** A caller holding exactly `granted`, each as `<action>-<resource>`. */
function contextFor(granted: readonly string[]) {
  const asked: string[] = [];
  const records: Record<string, unknown> = {
    posts: POSTS,
    notes: NOTES,
    stories: STORIES,
  };
  const createEntry = vi.fn(
    async (_collection: string, data: Record<string, unknown>) => ({
      item: { id: "t9", status: "draft", ...data },
    })
  );
  const createEntryInTransaction = vi.fn(
    async (
      _tx: unknown,
      _collection: string,
      data: Record<string, unknown>
    ) => ({
      item: { status: "draft", ...data },
    })
  );
  // The transaction a dry run judges in: its write is thrown back out, as
  // a rolled-back transaction ends.
  const withTransaction = vi.fn(async (run: (tx: unknown) => Promise<never>) =>
    run({})
  );
  const ctx = {
    user: { id: "u1" },
    caller: {
      authMethod: "session" as const,
      can: async (action: string, resource: string) => {
        asked.push(`${action}-${resource}`);
        return granted.includes(`${action}-${resource}`);
      },
      identity: async () => ({ user: { id: "u1" } }),
    },
    self: { collections: {}, singles: {} },
    services: {
      collections: {
        createEntry,
        createEntryInTransaction,
        withTransaction,
        getCollection: vi.fn(async (slug: string) => records[slug] ?? null),
      },
    },
  } as unknown as TemplateActionsContext;
  return { ctx, asked, createEntry, createEntryInTransaction };
}

function setupWith(guard: Partial<TemplateGuardSetup> = {}) {
  const addressHolderOf = vi.fn(async () => null);
  const readCollection = vi.fn(
    async (slug: string) =>
      (
        ({
          posts: POSTS,
          notes: NOTES,
          stories: STORIES,
          events: { ...NOTES, slug },
        }) as Record<string, unknown>
      )[slug] ?? null
  );
  const setup: TemplateActionsSetup = {
    guard: () => ({
      templatesCollection: "templates",
      ownCollections: () => new Set(["templates"]),
      readCollection,
      holderOf: async () => null,
      templatesOf: async () => [],
      workingDraftTitleOf: async () => null,
      picks: noPickServices(),
      declaredAddresses: new Map([["posts", "/blog"]]),
      holdEntry: async () => true,
      entryExists: async () => false,
      addressHolderOf,
      ...guard,
    }),
    waitingEntries: async () => 0,
    servedEntries: async () => [],
    followingEntries: async () => [],
  };
  return { setup, addressHolderOf, readCollection };
}

/** The messages a refusal carries, as an API client reads them. */
function messagesOf(refused: unknown): string[] {
  if (!(refused instanceof NextlyError)) return ["no refusal"];
  const listed = (refused.publicData as { errors?: { message: string }[] })
    ?.errors;
  return listed?.map(item => item.message) ?? [refused.publicMessage];
}

const caught = (pending: Promise<unknown>): Promise<unknown> =>
  pending.then(
    () => null,
    (error: unknown) => error
  );

describe("create-template's request", () => {
  it("takes a start and an address, and no longer a publish", () => {
    expect(
      templateActionRequestOf({
        action: {
          kind: "create-template",
          collection: "events",
          start: "blank",
          address: "/events",
        },
      }).action
    ).toEqual({
      kind: "create-template",
      collection: "events",
      start: "blank",
      address: "/events",
    });
    const refusedOf = (action: Record<string, unknown>) => {
      try {
        templateActionRequestOf({ action });
        return null;
      } catch (error) {
        return error;
      }
    };
    expect(
      refusedOf({ kind: "create-template", collection: "posts", publish: true })
    ).toBeInstanceOf(NextlyError);
    expect(
      refusedOf({ kind: "create-template", collection: "posts", start: "x" })
    ).toBeInstanceOf(NextlyError);
  });
});

describe("create-template", () => {
  it("makes a draft from the Article start where the collection has a title field", async () => {
    const { ctx, asked, createEntry } = contextFor(TEMPLATE_RIGHTS);
    const { setup } = setupWith();

    const answered = await runTemplateAction(
      ctx,
      { action: { kind: "create-template", collection: "posts" } },
      setup
    );

    const item = answered.item as TemplateActionResult;
    expect(item.start).toBe("article");
    expect(item.template).toMatchObject({
      id: "t9",
      title: "Post template",
      status: "draft",
    });
    expect(asked).not.toContain(ROUTING);
    expect(asked).not.toContain("publish-templates");
    const [, data] = createEntry.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(data.status).toBeUndefined();
    expect(data.address).toBeUndefined();
    // Filled with the Article start: Posts here has a title to connect.
    expect(data.content).toMatchObject({ kind: "template" });
    expect(JSON.stringify(data.content)).toContain('"$bind":"title"');
  });

  it("starts Blank where the collection has no title field, and as the request says", async () => {
    const { ctx } = contextFor(TEMPLATE_RIGHTS);
    const { setup } = setupWith();

    const notes = await runTemplateAction(
      ctx,
      { action: { kind: "create-template", collection: "notes" } },
      setup
    );
    expect((notes.item as TemplateActionResult).start).toBe("blank");

    const asked = await runTemplateAction(
      ctx,
      {
        action: {
          kind: "create-template",
          collection: "posts",
          start: "blank",
        },
        dryRun: true,
      },
      setup
    );
    expect((asked.item as TemplateActionResult).start).toBe("blank");
  });

  it("asks for the routing permission before anything else when an address is sent", async () => {
    const { ctx, asked, createEntry } = contextFor(TEMPLATE_RIGHTS);
    const { setup, addressHolderOf, readCollection } = setupWith();

    const refused = await caught(
      runTemplateAction(
        ctx,
        {
          action: {
            kind: "create-template",
            collection: "events",
            address: "/events",
          },
        },
        setup
      )
    );

    expect(NextlyError.isForbidden(refused)).toBe(true);
    expect(asked).toEqual([ROUTING]);
    expect(readCollection).not.toHaveBeenCalled();
    expect(addressHolderOf).not.toHaveBeenCalled();
    expect(createEntry).not.toHaveBeenCalled();
  });

  it("refuses an address from someone without the routing permission on a dry run too", async () => {
    const { ctx, createEntry } = contextFor(TEMPLATE_RIGHTS);
    const { setup } = setupWith();

    const refused = await caught(
      runTemplateAction(
        ctx,
        {
          action: {
            kind: "create-template",
            collection: "events",
            address: "/events",
          },
          dryRun: true,
        },
        setup
      )
    );

    expect(NextlyError.isForbidden(refused)).toBe(true);
    expect(createEntry).not.toHaveBeenCalled();
  });

  it("reads an empty address as none, asking no routing permission", async () => {
    const { ctx, asked, createEntry } = contextFor(TEMPLATE_RIGHTS);
    const { setup } = setupWith();

    await runTemplateAction(
      ctx,
      {
        action: { kind: "create-template", collection: "events", address: "" },
      },
      setup
    );

    expect(asked).not.toContain(ROUTING);
    const [, data] = createEntry.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(data.address).toBeUndefined();
  });

  it("refuses an address not in its one spelling, in the guard's words, writing nothing", async () => {
    const { ctx, createEntry } = contextFor([...TEMPLATE_RIGHTS, ROUTING]);
    const { setup } = setupWith();

    const refused = await caught(
      runTemplateAction(
        ctx,
        {
          action: {
            kind: "create-template",
            collection: "events",
            address: "/Events/",
          },
        },
        setup
      )
    );

    expect(messagesOf(refused)).toEqual([
      '"/Events/" ends with "/": write it without one.',
    ]);
    expect(createEntry).not.toHaveBeenCalled();
  });

  it("answers a dry run's address refusals: one held in code, one another template stores", async () => {
    const { ctx, createEntry, createEntryInTransaction } = contextFor([
      ...TEMPLATE_RIGHTS,
      ROUTING,
    ]);
    const { setup } = setupWith({
      addressHolderOf: async address =>
        address === "/news" ? { id: "t2", collection: "news" } : null,
    });
    const refusalsFor = async (address: string) =>
      (
        (
          await runTemplateAction(
            ctx,
            {
              action: {
                kind: "create-template",
                collection: "events",
                address,
              },
              dryRun: true,
            },
            setup
          )
        ).item as TemplateActionResult
      ).refusals;

    expect(await refusalsFor("/blog")).toEqual([
      '"/blog" is the address the collection "posts" is given in code. Each collection needs an address of its own.',
    ]);
    expect(await refusalsFor("/news")).toEqual([
      '"/news" is already the address of the collection "news". Each collection needs an address of its own.',
    ]);
    expect(createEntry).not.toHaveBeenCalled();
    expect(createEntryInTransaction).not.toHaveBeenCalled();
  });

  it("stores the address a person with the routing permission sets, as a draft", async () => {
    const { ctx, createEntry } = contextFor([...TEMPLATE_RIGHTS, ROUTING]);
    const { setup } = setupWith();

    const answered = await runTemplateAction(
      ctx,
      {
        action: {
          kind: "create-template",
          collection: "events",
          address: "/events",
          start: "blank",
        },
      },
      setup
    );

    const [, data] = createEntry.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(data).toMatchObject({ collection: "events", address: "/events" });
    expect(data.status).toBeUndefined();
    const item = answered.item as TemplateActionResult;
    expect(item.template).toMatchObject({
      status: "draft",
      address: "/events",
    });
    expect(item.start).toBe("blank");
  });

  it("judges a dry run with an address in a transaction it rolls back, creating nothing", async () => {
    const { ctx, createEntry, createEntryInTransaction } = contextFor([
      ...TEMPLATE_RIGHTS,
      ROUTING,
    ]);
    const { setup } = setupWith();

    const answered = await runTemplateAction(
      ctx,
      {
        action: {
          kind: "create-template",
          collection: "events",
          address: "/events",
        },
        dryRun: true,
      },
      setup
    );

    const item = answered.item as TemplateActionResult;
    expect(item.dryRun).toBe(true);
    expect(item.refusals).toEqual([]);
    expect(item.template).toMatchObject({
      status: "draft",
      address: "/events",
    });
    expect(createEntryInTransaction).toHaveBeenCalledOnce();
    expect(createEntry).not.toHaveBeenCalled();
  });
});

describe("the Article start a create writes", () => {
  /** Every block of a stored document, depth first. */
  type Stored = {
    id: string;
    type: string;
    bindings?: Record<string, { $bind: string }>;
    slots?: Record<string, Stored[]>;
  };
  const blocksIn = (nodes: readonly Stored[]): Stored[] =>
    nodes.flatMap(node => [
      node,
      ...blocksIn(Object.values(node.slots ?? {}).flat()),
    ]);
  const contentOf = (call: unknown): { nodes: Stored[] } => {
    const [, data] = call as [string, Record<string, unknown>];
    return data.content as { nodes: Stored[] };
  };

  it("fills an Article template with the layout its collection's fields give, and a Blank one with nothing", async () => {
    const { ctx, createEntry } = contextFor(TEMPLATE_RIGHTS);
    const { setup } = setupWith();

    const article = await runTemplateAction(
      ctx,
      { action: { kind: "create-template", collection: "posts" } },
      setup
    );
    const heading = blocksIn(contentOf(createEntry.mock.calls[0]).nodes).find(
      node => node.type === "core/heading"
    );
    expect(heading?.bindings).toEqual({ text: { $bind: "title" } });
    expect((article.item as TemplateActionResult).connects).toEqual(["title"]);

    const blank = await runTemplateAction(
      ctx,
      {
        action: {
          kind: "create-template",
          collection: "posts",
          start: "blank",
        },
      },
      setup
    );
    expect(contentOf(createEntry.mock.calls[1]).nodes).toEqual([]);
    // What Article would connect is said whichever start is made.
    expect((blank.item as TemplateActionResult).connects).toEqual(["title"]);
  });

  it("answers what Article connects on a dry run, judging the same layout the apply writes", async () => {
    const { ctx, createEntry, createEntryInTransaction } =
      contextFor(TEMPLATE_RIGHTS);
    const { setup } = setupWith();

    const judged = await runTemplateAction(
      ctx,
      {
        action: { kind: "create-template", collection: "posts" },
        dryRun: true,
      },
      setup
    );
    expect(createEntry).not.toHaveBeenCalled();
    expect((judged.item as TemplateActionResult).connects).toEqual(["title"]);
    // The whole layout, its ids aside, which are new on every create.
    const types = (call: unknown) =>
      JSON.parse(
        JSON.stringify(contentOf(call), (key, value: unknown) =>
          key === "id" ? undefined : value
        )
      ) as unknown;
    await runTemplateAction(
      ctx,
      { action: { kind: "create-template", collection: "posts" } },
      setup
    );
    // The dry run's write: (transaction, collection, data).
    const [, ...judgedWrite] = createEntryInTransaction.mock
      .calls[0] as unknown[];
    expect(types(judgedWrite)).toEqual(types(createEntry.mock.calls[0]));
    expect(JSON.stringify(types(createEntry.mock.calls[0]))).toContain(
      '"$bind":"title"'
    );
  });

  it("stores nothing that names the start: the template is its own copy", async () => {
    const { ctx, createEntry } = contextFor(TEMPLATE_RIGHTS);
    const { setup } = setupWith();
    const create = () =>
      runTemplateAction(
        ctx,
        { action: { kind: "create-template", collection: "posts" } },
        setup
      );
    await create();
    await create();

    const [, data] = createEntry.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(Object.keys(data).sort()).toEqual([
      "collection",
      "content",
      "title",
    ]);
    expect(Object.keys(data.content as object).sort()).toEqual([
      "formatVersion",
      "kind",
      "nodes",
    ]);
    // Two templates made from the same start share no block.
    const ids = (call: unknown) =>
      blocksIn(contentOf(call).nodes).map(node => node.id);
    const first = ids(createEntry.mock.calls[0]);
    const second = ids(createEntry.mock.calls[1]);
    expect(first.length).toBeGreaterThan(0);
    expect(first.filter(id => second.includes(id))).toEqual([]);
  });
});

describe("the bodies of a collection that has both kinds", () => {
  /** The conditions the created Stories template's blocks carry. */
  async function conditionsOfStories(): Promise<unknown[]> {
    const { ctx, createEntry } = contextFor(TEMPLATE_RIGHTS);
    const { setup } = setupWith();
    await runTemplateAction(
      ctx,
      { action: { kind: "create-template", collection: "stories" } },
      setup
    );
    const [, data] = createEntry.mock.calls[0] as unknown as [
      string,
      { content: unknown },
    ];
    const found: unknown[] = [];
    JSON.stringify(data.content, (key, value: unknown) => {
      if (key === "conditions") found.push(value);
      return value;
    });
    return found;
  }

  it("shows each on the choice visitors may read, judged against what they read", async () => {
    visitorShapes.of = async () => [
      { name: "title", type: "text" },
      { name: "mode", type: "select", options: ["rich", "blocks"] },
      { name: "body", type: "richText" },
      { name: "layout", type: "blocks" },
    ];
    expect(await conditionsOfStories()).toEqual([
      [[{ field: "mode", op: "equals", value: "blocks" }]],
      [[{ field: "mode", op: "equals", value: "rich" }]],
    ]);
  });

  it("shows both to everyone where visitors may read none of it, rather than bring a condition the save refuses", async () => {
    visitorShapes.of = async () => undefined;
    expect(await conditionsOfStories()).toEqual([]);
    // And where what they read cannot be known.
    visitorShapes.of = () => Promise.reject(new Error("registry down"));
    expect(await conditionsOfStories()).toEqual([]);
  });
});
