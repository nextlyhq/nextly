/**
 * `publish-template`'s dry run, judged with the instance stubbed: what the
 * publish reaches is read inside the dry run's own transaction, after the
 * publish's write, so the number the author is asked about is the one the
 * write made happen; a first publish counts the entries holding an address,
 * a later one every entry the template draws; and only entries the caller may
 * read are counted or named.
 *
 * That the count equals what the publish then serves, against a real
 * instance with its address claims, is proved by
 * `__tests__/template-publish-reach.integration.test.ts`.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TemplateActionResult } from "./template-actions-contract";
import {
  runTemplateAction,
  type TemplateActionsContext,
  type TemplateActionsSetup,
} from "./template-actions-route";
import type { TemplateGuardSetup } from "./template-guard";

/** The instance's reads, as the test sets them up. */
const site = vi.hoisted(() => ({
  template: null as Record<string, unknown> | null,
  /** Whether the template has a published version. */
  published: false,
  /** The posts, by id, and which of them the caller may read. */
  posts: {} as Record<string, Record<string, unknown>>,
  readable: new Set<string>(),
  /** The title the template's working draft holds, or null where none waits. */
  draftTitle: null as string | null,
}));

vi.mock("@nextlyhq/plugin-sdk", async importOriginal => ({
  ...(await importOriginal<typeof import("@nextlyhq/plugin-sdk")>()),
  getCachedNextly: async () => ({
    findByID: async (args: Record<string, unknown>) => {
      if (args.collection === "templates") {
        if (args.status === "published") {
          if (!site.published) throw NextlyError.notFound({});
          return site.template;
        }
        return site.template;
      }
      const id = String(args.id);
      if (!site.readable.has(id)) throw NextlyError.notFound({});
      return site.posts[id] ?? null;
    },
    find: async (args: { where: { id: { in: string[] } } }) => ({
      items: args.where.id.in
        .filter(id => site.readable.has(id))
        .map(id => ({ id })),
    }),
  }),
}));

const POSTS = {
  slug: "posts",
  labels: { singular: "Post", plural: "Posts" },
  admin: { useAsTitle: "title" },
  fields: [
    { name: "title", type: "text" },
    { name: "slug", type: "text" },
  ],
};

beforeEach(() => {
  site.template = {
    id: "t1",
    title: "Post template",
    collection: "posts",
    status: "draft",
    updatedAt: "2026-11-30T00:00:00.000Z",
  };
  site.published = false;
  site.posts = {
    p1: { id: "p1", title: "Hello world", slug: "hello-world" },
    p2: { id: "p2", title: "Second post", slug: "second-post" },
    p3: { id: "p3", title: "Private notes", slug: "private-notes" },
  };
  site.readable = new Set(["p1", "p2"]);
  site.draftTitle = null;
});

/**
 * A caller holding exactly `granted`, each as `<action>-<resource>`, with an
 * update whose dry run makes `write` on its transaction, then runs `within`
 * on the same one.
 */
function contextFor(granted: readonly string[]) {
  const tx = { name: "the publish's transaction" };
  const written: unknown[] = [];
  const write = vi.fn(
    async (_collection: string, _id: string, data: Record<string, unknown>) => {
      written.push(tx);
      return { item: { ...site.template, ...data } };
    }
  );
  const updateEntry = vi.fn(
    async (
      collection: string,
      id: string,
      data: Record<string, unknown>,
      opts?: {
        dryRun?: true | { within?: (inTx: unknown) => Promise<unknown> };
      }
    ) => {
      if (opts?.dryRun === undefined) return { item: site.template };
      const answered = await write(collection, id, data);
      const within = opts.dryRun === true ? undefined : opts.dryRun.within;
      if (within === undefined) return { ...answered, dryRun: true };
      return { ...answered, dryRun: true, judged: await within(tx) };
    }
  );
  const ctx = {
    user: { id: "u1" },
    caller: {
      authMethod: "session" as const,
      can: async (action: string, resource: string) =>
        granted.includes(`${action}-${resource}`),
      identity: async () => ({ user: { id: "u1" } }),
    },
    self: { collections: {}, singles: {} },
    services: {
      collections: {
        updateEntry,
        getCollection: vi.fn(async (slug: string) =>
          slug === "posts" ? POSTS : null
        ),
      },
    },
  } as unknown as TemplateActionsContext;
  return { ctx, tx, written, write };
}

function setupWith(
  declared: ReadonlyMap<string, string> = new Map([["posts", "/blog"]])
) {
  const servedEntries = vi.fn(async () => ["p1", "p2", "p3"]);
  const followingEntries = vi.fn(async () => ["p1", "p2", "p3", "p4"]);
  const setup: TemplateActionsSetup = {
    guard: () =>
      ({
        templatesCollection: "templates",
        declaredAddresses: declared,
        templatesOf: async () => [
          { id: "t1", title: "Post template", isDefault: true },
          { id: "a1", title: "Post · Featured", isDefault: false },
        ],
        workingDraftTitleOf: async () => site.draftTitle,
      }) as unknown as TemplateGuardSetup,
    waitingEntries: async () => 0,
    servedEntries,
    followingEntries,
  };
  return { setup, servedEntries, followingEntries };
}

const RIGHTS = ["read-templates", "publish-templates"];

const publish = (
  ctx: TemplateActionsContext,
  setup: TemplateActionsSetup,
  dryRun = true
) =>
  runTemplateAction(
    ctx,
    { action: { kind: "publish-template", id: "t1" }, dryRun },
    setup
  );

describe("publish-template's dry run", () => {
  it("on a first publish, counts the posts holding an address after its write, on its own transaction", async () => {
    const { ctx, tx, written } = contextFor(RIGHTS);
    const { setup, servedEntries, followingEntries } = setupWith();
    servedEntries.mockImplementation(async () => {
      // Read after the write, on the same transaction.
      expect(written).toEqual([tx]);
      return ["p1", "p2", "p3"];
    });

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(servedEntries).toHaveBeenCalledWith("posts", tx);
    expect(followingEntries).not.toHaveBeenCalled();
    expect(item.publishing).toEqual({
      first: true,
      // p3 holds an address, but the caller may not read it.
      entries: 2,
      address: "/blog",
      storedAddress: null,
      mayManageRouting: false,
      singular: "Post",
      plural: "Posts",
      example: { title: "Hello world", path: "/blog/hello-world" },
    });
  });

  it("on a later publish, counts every post the template draws, drafts included", async () => {
    site.published = true;
    site.readable = new Set(["p1", "p2", "p3", "p4"]);
    const { ctx, tx } = contextFor(RIGHTS);
    const { setup, servedEntries, followingEntries } = setupWith();

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(followingEntries).toHaveBeenCalledWith("posts", tx);
    expect(servedEntries).not.toHaveBeenCalled();
    expect(item.publishing).toMatchObject({ first: false, entries: 4 });
    expect(item.publishing?.example).toBeUndefined();
  });

  it("says where no address is set yet, and whether the caller may set it", async () => {
    const { ctx } = contextFor([...RIGHTS, "manage-template-routing"]);
    const { setup } = setupWith(new Map());

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(item.publishing).toMatchObject({
      address: null,
      mayManageRouting: true,
    });
    expect(item.publishing?.example).toBeUndefined();
  });

  it("reads the address the template stores where the code declares none", async () => {
    site.template = { ...site.template, address: "/journal" };
    const { ctx } = contextFor(RIGHTS);
    const { setup } = setupWith(new Map());

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(item.publishing).toMatchObject({
      address: "/journal",
      example: { title: "Hello world", path: "/journal/hello-world" },
    });
  });

  it("reads the address the published draft carries, as the write left the template", async () => {
    // Live, the template stores none; its working draft, which the publish
    // promotes, sets one.
    const { ctx, write } = contextFor(RIGHTS);
    write.mockImplementationOnce(async (_collection, _id, data) => ({
      item: { ...site.template, ...data, address: "/journal" },
    }));
    const { setup } = setupWith(new Map());

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(item.publishing).toMatchObject({ address: "/journal" });
  });

  it("spells the example's address as the address store does, each segment encoded", async () => {
    site.posts.p1 = { id: "p1", title: "Hello", slug: "hello#world" };
    const { ctx } = contextFor(RIGHTS);
    const { setup } = setupWith();

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(item.publishing?.example).toEqual({
      title: "Hello",
      path: "/blog/hello%23world",
    });
  });

  it("answers nothing of a reach for an entry's own design", async () => {
    site.template = { ...site.template, collection: "" };
    const { ctx } = contextFor(RIGHTS);
    const { setup, servedEntries, followingEntries } = setupWith();

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(item.publishing).toBeUndefined();
    expect(servedEntries).not.toHaveBeenCalled();
    expect(followingEntries).not.toHaveBeenCalled();
  });

  it("answers the refusal, and no reach, where the write is refused", async () => {
    const { ctx, write } = contextFor(RIGHTS);
    write.mockRejectedValueOnce(
      NextlyError.validation({
        errors: [{ path: "content", code: "X", message: "Not today." }],
      })
    );
    const { setup } = setupWith();

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(item.refusals).not.toEqual([]);
    expect(item.publishing).toBeUndefined();
  });

  it("answers a working draft's name another template took since as a refusal, before any write", async () => {
    site.published = true;
    site.draftTitle = "post · featured";
    const { ctx, write } = contextFor(RIGHTS);
    const { setup } = setupWith();

    const item = (await publish(ctx, setup)).item as TemplateActionResult;

    expect(item.refusals).toEqual([
      'The collection "posts" already has a template named "Post · Featured". Give this one another name.',
    ]);
    expect(write).not.toHaveBeenCalled();
  });

  it("reads no reach on the publish itself", async () => {
    const { ctx } = contextFor(RIGHTS);
    const { setup, servedEntries, followingEntries } = setupWith();

    const item = (await publish(ctx, setup, false))
      .item as TemplateActionResult;

    expect(item.dryRun).toBe(false);
    expect(item.publishing).toBeUndefined();
    expect(servedEntries).not.toHaveBeenCalled();
    expect(followingEntries).not.toHaveBeenCalled();
  });
});
