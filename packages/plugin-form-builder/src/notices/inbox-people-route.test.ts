/**
 * The people a form's Inbox choice offers: who may ask, what a search and a
 * list of chosen ids read, and that each answer is bounded and carries only a
 * person's id, name and email.
 *
 * Run against a fake route context whose user reads are recorded, so the
 * arguments each read was given are checked rather than assumed. Who may see
 * users is the users service's own question; the integration test asks the
 * real one.
 */
import {
  NextlyError,
  type PluginRouteContext,
  type PluginRoutePermissionScope,
} from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import type { ResolvedFormBuilderConfig } from "../types";
import { INBOX_RECIPIENTS_MAX } from "../utils/form-settings";

import {
  INBOX_PEOPLE_PAGE,
  type InboxPerson,
  inboxPeopleRoute,
} from "./inbox-people-route";

/** A resolved configuration with the forms collection named `forms`. */
function config(forms = "forms"): ResolvedFormBuilderConfig {
  return {
    formOverrides: {
      slug: forms,
      labels: { singular: "Form", plural: "Forms" },
    },
    formSubmissionOverrides: {
      slug: "form-submissions",
      labels: { singular: "Submission", plural: "Submissions" },
    },
  } as unknown as ResolvedFormBuilderConfig;
}

type Account = Record<string, unknown>;

/** A user account as the user service answers it, with fields never shown. */
function account(id: string | number, extra: Account = {}): Account {
  return {
    id,
    name: `Person ${id}`,
    email: `person${id}@example.com`,
    isActive: true,
    passwordHash: "$2b$10$hash",
    roles: ["editor"],
    image: "https://example.com/a.png",
    ...extra,
  };
}

/** The signed-in person asking, as the route's context carries them. */
const ASKER = { id: "editor-1", email: "editor@example.com" };

/**
 * A route context for `ASKER`. The user reads answer `listed` and `named`,
 * or, with `refused`, reject as the users service refuses someone who may not
 * see users.
 */
function routeContext(
  options: { listed?: Account[]; named?: Account[]; refused?: boolean } = {}
) {
  const refuse = () =>
    NextlyError.forbidden({ logContext: { reason: "no-read-users" } });
  // Pages through `listed` as the users service pages, saying whether more
  // follow.
  const listUsers = vi.fn(async (params: unknown, _opts: unknown) => {
    if (options.refused) throw refuse();
    const all = options.listed ?? [];
    const { page = 1, limit = 10 } =
      (params as { pagination?: { page?: number; limit?: number } })
        .pagination ?? {};
    const offset = (page - 1) * limit;
    return {
      data: all.slice(offset, offset + limit),
      pagination: {
        total: all.length,
        limit,
        offset,
        hasMore: offset + limit < all.length,
      },
    };
  });
  const listUsersByIds = vi.fn(async (_ids: string[], _opts: unknown) => {
    if (options.refused) throw refuse();
    return [...(options.named ?? [])];
  });
  const ctx = {
    user: ASKER,
    services: { users: { listUsers, listUsersByIds } },
    self: { collections: {} },
  } as unknown as PluginRouteContext;
  return { ctx, listUsers, listUsersByIds };
}

/** The options a read is made with: as the person asking. */
const AS_ASKER = { as: "user", user: ASKER };

/** Ask the route with `query`, and read the list it answers. */
async function ask(ctx: PluginRouteContext, query: string) {
  const response = await inboxPeopleRoute(config()).handler(
    new Request(`http://x/admin/api/plugins/x/inbox-people?${query}`),
    ctx
  );
  return (await response.json()) as { items: InboxPerson[]; meta: unknown };
}

/** The error a refused request rejects with. */
async function refusal(ctx: PluginRouteContext, query: string) {
  const outcome = await ask(ctx, query).then(
    () => undefined,
    (error: unknown) => error
  );
  expect(NextlyError.is(outcome)).toBe(true);
  return outcome as NextlyError;
}

/** The scope core hands a permission resolver, composing as core does. */
const scope: PluginRoutePermissionScope = {
  plugin: "@nextlyhq/plugin-form-builder",
  collection: (slug, action) => `${action}-${slug}`,
  single: (slug, action) => `${action}-${slug}`,
};

describe("who may ask for people", () => {
  it("requires updating the forms collection, as configured", () => {
    const gate = inboxPeopleRoute(config()).requiredPermission;
    if (typeof gate !== "function") {
      throw new Error("the route's permission is not resolved per install");
    }
    expect(gate(scope)).toBe("update-forms");

    const renamed = inboxPeopleRoute(config("intake")).requiredPermission;
    if (typeof renamed !== "function") {
      throw new Error("the route's permission is not resolved per install");
    }
    expect(renamed(scope)).toBe("update-intake");
  });

  it("reads as the person asking, so the users service decides", async () => {
    const { ctx, listUsers, listUsersByIds } = routeContext({
      listed: [account("u1")],
      named: [account("u1")],
    });
    await ask(ctx, "q=an");
    await ask(ctx, "ids=u1");
    expect(listUsers.mock.calls[0]?.[1]).toStrictEqual(AS_ASKER);
    expect(listUsersByIds.mock.calls[0]?.[1]).toStrictEqual(AS_ASKER);
  });

  it("answers the users service's refusal as its own", async () => {
    const { ctx } = routeContext({ refused: true, listed: [account("u1")] });
    expect((await refusal(ctx, "q=an")).code).toBe("FORBIDDEN");
    expect((await refusal(ctx, "ids=u1")).code).toBe("FORBIDDEN");
  });
});

describe("searching for people", () => {
  it("searches the users as the person asking, one bounded page", async () => {
    const { ctx, listUsers } = routeContext({ listed: [account("u1")] });
    await ask(ctx, "q=an");
    expect(listUsers).toHaveBeenCalledTimes(1);
    const [params, opts] = listUsers.mock.calls[0] ?? [];
    expect(opts).toStrictEqual(AS_ASKER);
    expect(params).toMatchObject({
      search: "an",
      pagination: { page: 1, limit: expect.any(Number) },
    });
    const { limit } = (params as { pagination: { limit: number } }).pagination;
    expect(limit).toBeGreaterThanOrEqual(INBOX_PEOPLE_PAGE);
  });

  it("answers active people only, at most one page of them", async () => {
    const active = Array.from({ length: 30 }, (_, n) => account(`u${n}`));
    // Inactive accounts among the first page's worth, so dropping them
    // changes which twenty people are answered.
    const { ctx } = routeContext({
      listed: [
        account("off1", { isActive: false }),
        ...active.slice(0, 5),
        account("off2", { isActive: false }),
        ...active.slice(5),
      ],
    });
    const body = await ask(ctx, "q=an");
    expect(body.items).toHaveLength(INBOX_PEOPLE_PAGE);
    expect(body.items.map(person => person.id)).toEqual(
      active.slice(0, INBOX_PEOPLE_PAGE).map(row => row.id)
    );
    expect(body).toHaveProperty("meta");
  });

  it("reads on past a page of inactive accounts until it has active people", async () => {
    // More inactive accounts than one read holds come first, as a search
    // sorted by email can put them.
    const inactive = Array.from({ length: 120 }, (_, n) =>
      account(`off${n}`, { isActive: false })
    );
    const { ctx, listUsers } = routeContext({
      listed: [...inactive, account("u1"), account("u2")],
    });
    const body = await ask(ctx, "q=an");
    expect(body.items.map(person => person.id)).toEqual(["u1", "u2"]);
    expect(listUsers.mock.calls.length).toBeGreaterThan(1);
    // Each read the next page of the same search.
    const pages = listUsers.mock.calls.map(
      ([params]) => (params as { pagination: { page: number } }).pagination.page
    );
    expect(pages).toEqual(pages.map((_, index) => index + 1));
  });

  it("stops after a bounded number of reads, answering who it found", async () => {
    const inactive = Array.from({ length: 2000 }, (_, n) =>
      account(`off${n}`, { isActive: false })
    );
    const { ctx, listUsers } = routeContext({
      listed: [...inactive, account("late")],
    });
    expect((await ask(ctx, "q=an")).items).toEqual([]);
    expect(listUsers.mock.calls.length).toBeLessThanOrEqual(5);
  });

  it("keeps an account that says nothing of being active", async () => {
    const { ctx } = routeContext({
      listed: [account("u1", { isActive: undefined })],
    });
    expect((await ask(ctx, "q=an")).items.map(person => person.id)).toEqual([
      "u1",
    ]);
  });

  it("answers each person's id, name and email and nothing else", async () => {
    const { ctx } = routeContext({ listed: [account(7), account("u2")] });
    const body = await ask(ctx, "q=an");
    expect(body.items).toStrictEqual([
      { id: "7", name: "Person 7", email: "person7@example.com" },
      { id: "u2", name: "Person u2", email: "personu2@example.com" },
    ]);
    for (const person of body.items) {
      expect(Object.keys(person).sort()).toEqual(["email", "id", "name"]);
    }
    expect(JSON.stringify(body)).not.toContain("$2b$10$hash");
  });

  it("lists without a search when the query is empty", async () => {
    for (const query of ["q=", "q=%20%20", ""]) {
      const { ctx, listUsers } = routeContext({ listed: [account("u1")] });
      await ask(ctx, query);
      expect(listUsers).toHaveBeenCalledTimes(1);
      const [params] = listUsers.mock.calls[0] ?? [];
      expect(params).not.toHaveProperty("search");
    }
  });

  it("searches for up to 200 characters and refuses more, unread", async () => {
    const longest = routeContext({ listed: [account("u1")] });
    await ask(longest.ctx, `q=${"a".repeat(200)}`);
    const [params] = longest.listUsers.mock.calls[0] ?? [];
    expect(params).toMatchObject({ search: "a".repeat(200) });

    const tooLong = routeContext({ listed: [account("u1")] });
    expect((await refusal(tooLong.ctx, `q=${"a".repeat(201)}`)).code).toBe(
      "VALIDATION_ERROR"
    );
    expect(tooLong.listUsers).not.toHaveBeenCalled();
    expect(tooLong.listUsersByIds).not.toHaveBeenCalled();
  });
});

describe("naming the people already chosen", () => {
  it("reads each id once, as the person asking, without emails", async () => {
    const { ctx, listUsers, listUsersByIds } = routeContext({
      named: [account("a"), account("b"), account("c")],
    });
    const body = await ask(ctx, "ids=a,b,a, ,c");
    expect(listUsersByIds).toHaveBeenCalledTimes(1);
    expect(listUsersByIds).toHaveBeenCalledWith(["a", "b", "c"], AS_ASKER);
    expect(listUsers).not.toHaveBeenCalled();
    expect(body.items).toStrictEqual([
      { id: "a", name: "Person a", email: null },
      { id: "b", name: "Person b", email: null },
      { id: "c", name: "Person c", email: null },
    ]);
  });

  it("asks for no more ids than a form may name", async () => {
    const ids = Array.from({ length: INBOX_RECIPIENTS_MAX + 5 }, (_, n) =>
      String(n)
    );
    const { ctx, listUsersByIds } = routeContext();
    await ask(ctx, `ids=${ids.join(",")}`);
    expect(INBOX_RECIPIENTS_MAX).toBe(25);
    expect(listUsersByIds).toHaveBeenCalledWith(
      ids.slice(0, INBOX_RECIPIENTS_MAX),
      AS_ASKER
    );
  });
});
